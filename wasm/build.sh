#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
# Compiles breakbone-cli to WebAssembly. Needs em++ on PATH.
#   wasm/build.sh /path/to/breakbone-cli
set -eu
cli=$(cd "${1:?usage: wasm/build.sh /path/to/breakbone-cli}" && pwd)
here=$(cd "$(dirname "$0")" && pwd)
out="$here/../web/engine"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$out"
cp "$cli"/src/*.h "$cli"/src/decompiler.cpp "$cli"/src/midi.cpp "$cli"/src/refiner.cpp "$cli"/src/tempo.cpp \
   "$cli"/src/transcriber.cpp "$cli"/src/weights.cpp "$tmp/"
python3 "$here/patch_gemm.py" "$cli/src/gemm.h" "$tmp/gemm.h"

build() { # name, extra flags
    name=$1; shift
    em++ -std=c++20 -O3 -msimd128 -fwasm-exceptions "$@" \
        -I"$tmp" -I"$cli/include" -isystem "$cli/third_party/pocketfft" "$tmp"/*.cpp "$here/bridge.cpp" \
        -sMODULARIZE -sEXPORT_ES6 -sENVIRONMENT=worker,node -sALLOW_MEMORY_GROWTH -sINITIAL_MEMORY=256MB \
        -sMAXIMUM_MEMORY=4GB -sSTACK_SIZE=2MB -sFILESYSTEM=0 -sEXPORTED_FUNCTIONS=_malloc,_free \
        -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAPF32,UTF8ToString -o "$out/$name.js"
}
build breakbone-threads -pthread -sDEFAULT_PTHREAD_STACK_SIZE=2MB \
    "-sPTHREAD_POOL_SIZE=Math.min(globalThis.navigator?.hardwareConcurrency||4,8)" -Wno-pthreads-mem-growth &
build breakbone-single &
wait
ls -l "$out"
