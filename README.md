# Breakbone browser demo

[breakbone-cli](https://github.com/human-being-audio/breakbone-cli) compiled to WebAssembly, with a small page around it. `web/` is the whole site and needs no server code.

- **Run it:** `python3 serve.py`, then open http://127.0.0.1:8765. Add `--no-isolation` to test the slower single-threaded fallback on port 8766.
- **Rebuild the engine:** `wasm/build.sh ../breakbone-cli`, with [Emscripten](https://emscripten.org) on your `PATH`. It copies the engine source and swaps in a WebAssembly matrix multiply and thread pool (`wasm/patch_gemm.py`).
- **Publish:** `hf upload <owner>/<space> web . --repo-type space`

Threads need the cross-origin headers set in `web/README.md` and `serve.py`. Without them the page uses the single-threaded engine and accepts up to 15 seconds.

The code is Apache 2.0. The compiled engine includes pocketfft, which is [BSD-3-Clause](web/engine/LICENSE-pocketfft.md).
