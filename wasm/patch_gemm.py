# SPDX-License-Identifier: Apache-2.0
"""Writes a browser-ready copy of breakbone-cli's src/gemm.h.

Two changes: a packed WebAssembly SIMD matrix multiply that uses every core, and a thread pool that stays alive. In a browser every thread is a
Web Worker, and a finished one only returns to Emscripten's pool when the main thread is idle, so starting threads
for each layer would run out of workers during a long synchronous call.
"""
import sys

src, dst = sys.argv[1:]
text = open(src).read()


def replace_once(old, new):
    global text
    if text.count(old) != 1:
        sys.exit(f"gemm.h changed upstream, expected exactly one match for:\n{old}")
    text = text.replace(old, new)


replace_once(
    "#elif defined(__aarch64__)\n#include <arm_neon.h>\n#endif",
    "#elif defined(__aarch64__)\n#include <arm_neon.h>\n#elif defined(__wasm_simd128__)\n#include <wasm_simd128.h>\n#endif\n"
    "\n#include <atomic>\n#include <condition_variable>\n#include <functional>\n#include <memory>\n#include <mutex>",
)

# The pool moves to the top of the namespace so that sgemm can use it.
start = text.index("inline int workerCount() noexcept {")
end = text.index("} // namespace bb::ml", start)
text = text[:start] + text[end:]

POOL = """namespace bb::ml {

inline int workerCount() noexcept {
#if defined(__EMSCRIPTEN_PTHREADS__)
    const unsigned hw = std::thread::hardware_concurrency();
    return static_cast<int>(std::clamp(hw == 0 ? 4u : hw, 1u, 8u));
#else
    return 1;
#endif
}

// True on a thread that is already running a slice of parallel work. Nested loops then run serially.
inline thread_local bool insideParallel = false;

// Workers live for the lifetime of the page. The demo processes audio windows one after another
// (DecompileOptions::threads = 1), so only one thread ever starts parallel work.
class Pool {
  public:
    static Pool& get() {
        static Pool* pool = new Pool(workerCount() - 1);
        return *pool;
    }

    void run(int parts, const std::function<void(int)>& job) {
        {
            const std::lock_guard<std::mutex> lock(mu_);
            job_ = &job;
            parts_ = parts;
            pending_ = static_cast<int>(threads_.size());
            ++generation_;
        }
        wake_.notify_all();
        insideParallel = true;
        job(0);
        insideParallel = false;
        std::unique_lock<std::mutex> lock(mu_);
        done_.wait(lock, [&] { return pending_ == 0; });
    }

  private:
    explicit Pool(int n) {
        for (int i = 0; i < n; ++i)
            threads_.emplace_back([this, i] { loop(i + 1); });
    }

    void loop(int tid) {
        insideParallel = true;
        unsigned long long seen = 0;
        std::unique_lock<std::mutex> lock(mu_);
        while (true) {
            wake_.wait(lock, [&] { return generation_ != seen; });
            seen = generation_;
            const auto* job = job_;
            const bool active = tid < parts_;
            lock.unlock();
            if (active)
                (*job)(tid);
            lock.lock();
            if (--pending_ == 0)
                done_.notify_one();
        }
    }

    std::mutex mu_;
    std::condition_variable wake_, done_;
    const std::function<void(int)>* job_ = nullptr;
    int parts_ = 0;
    int pending_ = 0;
    unsigned long long generation_ = 0;
    std::vector<std::thread> threads_;
};

template <typename Fn> inline void parallelFor(int count, Fn&& fn) {
    const int nThreads = insideParallel ? 1 : std::min(count, workerCount());
    if (nThreads <= 1) {
        for (int i = 0; i < count; ++i)
            fn(i, 0);
        return;
    }
    Pool::get().run(nThreads, [&](int tid) {
        const int begin = (count * tid) / nThreads;
        const int end = (count * (tid + 1)) / nThreads;
        for (int i = begin; i < end; ++i)
            fn(i, tid);
    });
}

// C += alpha * op(A) * op(B) on one thread. A and B are copied into contiguous panels so that the inner loop reads
// memory in order and keeps a 4 x 8 tile of C in registers.
inline void packedGemm(bool transA, bool transB, int M, int N, int K, float alpha, const float* A, int lda,
                       const float* B, int ldb, float* C, int ldc) noexcept {
    constexpr int MR = 4, NR = 8, KC = 256, MC = 64;
    using Size = std::size_t;
    const auto at = [](const float* p, int ld, bool trans, int r, int c) {
        return trans ? p[static_cast<Size>(c) * static_cast<Size>(ld) + static_cast<Size>(r)]
                     : p[static_cast<Size>(r) * static_cast<Size>(ld) + static_cast<Size>(c)];
    };
    static thread_local std::vector<float> packA, packB;
    const int nPanels = (N + NR - 1) / NR;
    packB.resize(static_cast<Size>(nPanels * NR) * static_cast<Size>(std::min(K, KC)));
    packA.resize(static_cast<Size>(MC) * static_cast<Size>(std::min(K, KC)));

    for (int k0 = 0; k0 < K; k0 += KC) {
        const int kc = std::min(KC, K - k0);
        for (int p = 0; p < nPanels; ++p) {
            float* dst = packB.data() + static_cast<Size>(p) * static_cast<Size>(NR * kc);
            const int j0 = p * NR, cols = std::min(NR, N - j0);
            if (cols < NR)
                std::fill_n(dst, NR * kc, 0.0f);
            if (transB) {
                for (int j = 0; j < cols; ++j)
                    for (int k = 0; k < kc; ++k)
                        dst[k * NR + j] = at(B, ldb, true, k0 + k, j0 + j);
            } else {
                for (int k = 0; k < kc; ++k)
                    for (int j = 0; j < cols; ++j)
                        dst[k * NR + j] = at(B, ldb, false, k0 + k, j0 + j);
            }
        }
        for (int m0 = 0; m0 < M; m0 += MC) {
            const int mc = std::min(MC, M - m0);
            for (int i0 = 0; i0 < mc; i0 += MR) {
                float* dst = packA.data() + static_cast<Size>(i0) * static_cast<Size>(kc);
                for (int i = 0; i < MR; ++i)
                    for (int k = 0; k < kc; ++k)
                        dst[k * MR + i] = i0 + i < mc ? alpha * at(A, lda, transA, m0 + i0 + i, k0 + k) : 0.0f;
            }
            for (int p = 0; p < nPanels; ++p) {
                const int j0 = p * NR, cols = std::min(NR, N - j0);
                for (int i0 = 0; i0 < mc; i0 += MR) {
                    const float* a = packA.data() + static_cast<Size>(i0) * static_cast<Size>(kc);
                    const float* b = packB.data() + static_cast<Size>(p) * static_cast<Size>(NR * kc);
                    v128_t lo[MR], hi[MR];
                    for (int i = 0; i < MR; ++i)
                        lo[i] = hi[i] = wasm_f32x4_splat(0.0f);
                    for (int k = 0; k < kc; ++k, a += MR, b += NR) {
                        const v128_t b0 = wasm_v128_load(b), b1 = wasm_v128_load(b + 4);
                        for (int i = 0; i < MR; ++i) {
                            const v128_t ai = wasm_v128_load32_splat(a + i);
                            lo[i] = wasm_f32x4_add(lo[i], wasm_f32x4_mul(ai, b0));
                            hi[i] = wasm_f32x4_add(hi[i], wasm_f32x4_mul(ai, b1));
                        }
                    }
                    for (int i = 0; i < std::min(MR, mc - i0); ++i) {
                        float* c = C + static_cast<Size>(m0 + i0 + i) * static_cast<Size>(ldc) + j0;
                        if (cols == NR) {
                            wasm_v128_store(c, wasm_f32x4_add(wasm_v128_load(c), lo[i]));
                            wasm_v128_store(c + 4, wasm_f32x4_add(wasm_v128_load(c + 4), hi[i]));
                        } else {
                            float tile[NR];
                            wasm_v128_store(tile, lo[i]);
                            wasm_v128_store(tile + 4, hi[i]);
                            for (int j = 0; j < cols; ++j)
                                c[j] += tile[j];
                        }
                    }
                }
            }
        }
    }
}

// Splits large multiplies along the longer side of C, so threads never write to the same tile.
inline void gemm(bool transA, bool transB, int M, int N, int K, float alpha, const float* A, int lda, const float* B,
                 int ldb, float* C, int ldc) noexcept {
    const double work = static_cast<double>(M) * static_cast<double>(N) * static_cast<double>(K);
    const bool byRow = M >= N;
    const int blocks = byRow ? (M + 3) / 4 : (N + 7) / 8;
    const int parts = insideParallel || work < 200000.0 ? 1 : std::min(blocks, workerCount());
    parallelFor(parts, [&](int part, int) {
        const int step = byRow ? 4 : 8, total = byRow ? M : N;
        const int begin = std::min(total, blocks * part / parts * step);
        const int size = std::min(total, blocks * (part + 1) / parts * step) - begin;
        const std::ptrdiff_t a0 = transA ? begin : static_cast<std::ptrdiff_t>(begin) * lda;
        const std::ptrdiff_t b0 = transB ? static_cast<std::ptrdiff_t>(begin) * ldb : begin;
        if (byRow)
            packedGemm(transA, transB, size, N, K, alpha, A + a0, lda, B, ldb,
                       C + static_cast<std::ptrdiff_t>(begin) * ldc, ldc);
        else
            packedGemm(transA, transB, M, size, K, alpha, A, lda, B + b0, ldb, C + begin, ldc);
    });
}
"""
replace_once("namespace bb::ml {\n", POOL)
replace_once(
    "#endif\n\n    // Portable fallback for any transpose combination.",
    "#elif defined(__wasm_simd128__)\n    gemm(transA, transB, M, N, K, alpha, A, lda, B, ldb, C, ldc);\n    return;\n"
    "#endif\n\n    // Portable fallback for any transpose combination.",
)
open(dst, "w").write(text)
