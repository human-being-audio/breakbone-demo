// SPDX-License-Identifier: Apache-2.0
// The small C interface that worker.js calls.
#include "breakbone/decompiler.h"
#include "breakbone/midi.h"

#include <cstdint>
#include <cstdio>
#include <emscripten.h>
#include <memory>
#include <string>
#include <vector>

namespace {
std::shared_ptr<const bb::Weights> weights;
bb::DecompiledBreak result;
std::string eventsJson;
std::vector<std::uint8_t> midi;
} // namespace

// The first letter of the stage is enough: 't'ranscribe or 'r'efine.
EM_JS(void, bb_report, (int stage, int done, int total), {
    if (Module.onProgress) Module.onProgress(String.fromCharCode(stage), done, total);
});

extern "C" {

EMSCRIPTEN_KEEPALIVE int bb_load(const std::uint8_t* bytes, std::size_t size) {
    try {
        weights = bb::Weights::loadFromBytes({bytes, size});
    } catch (...) {
        weights.reset();
    }
    return weights ? 1 : 0;
}

EMSCRIPTEN_KEEPALIVE int bb_run(const float* left, const float* right, int samples, int sampleRate) {
    if (!weights || samples <= 0)
        return 0;
    try {
        bb::DecompileOptions options;
        options.threads = 1; // Windows run one at a time; each one uses every core.
        options.progress = [](std::string_view stage, int done, int total) {
            bb_report(stage.empty() ? 0 : stage.front(), done, total);
        };
        const auto n = static_cast<std::size_t>(samples);
        result = bb::Decompiler(weights).decompile({left, n}, {right, n}, sampleRate, options);
        if (!result.valid())
            return 0;
    } catch (...) {
        result = {};
        return 0;
    }

    midi = bb::encodeDrumMidi(result.events, static_cast<double>(result.detectedBpm),
                              static_cast<double>(samples) / static_cast<double>(sampleRate));
    eventsJson = "[";
    for (const auto& e : result.events) {
        char line[96];
        std::snprintf(line, sizeof line, "%s[%.5f,%d,%.4f]", eventsJson.size() > 1 ? "," : "",
                      static_cast<double>(e.timeSec), static_cast<int>(bb::stemForDrumClass(e.cls)),
                      static_cast<double>(e.velocity));
        eventsJson += line;
    }
    eventsJson += "]";
    return 1;
}

EMSCRIPTEN_KEEPALIVE const float* bb_stem(int stem, int channel) {
    return result.stems[static_cast<std::size_t>(stem * 2 + channel)].data();
}
EMSCRIPTEN_KEEPALIVE const char* bb_events() { return eventsJson.c_str(); }
EMSCRIPTEN_KEEPALIVE const std::uint8_t* bb_midi() { return midi.data(); }
EMSCRIPTEN_KEEPALIVE int bb_midi_size() { return static_cast<int>(midi.size()); }
EMSCRIPTEN_KEEPALIVE double bb_bpm() { return static_cast<double>(result.detectedBpm); }
EMSCRIPTEN_KEEPALIVE double bb_null_db() { return bb::measureUnityNullDb(result); }
}
