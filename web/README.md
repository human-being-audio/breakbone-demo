---
title: Breakbone
emoji: 🥁
colorFrom: red
colorTo: yellow
sdk: static
app_file: index.html
pinned: false
license: other
license_name: hba-breakbone-1.1
license_link: https://huggingface.co/seandearnaley/breakbone/blob/main/LICENSE
short_description: Split a drum break into 8 stems and MIDI
models:
  - seandearnaley/breakbone
custom_headers:
  cross-origin-embedder-policy: require-corp
  cross-origin-opener-policy: same-origin
  cross-origin-resource-policy: cross-origin
---

# Breakbone demo

Drop in a drum recording and get 8 stems and a MIDI groove. Everything runs in your browser, so your audio never leaves your computer.

This is [breakbone-cli](https://github.com/human-being-audio/breakbone-cli) compiled to WebAssembly. The command-line app is faster and handles longer files.

- **Your stems and MIDI:** use them in anything, including music you sell.
- **Model:** [Breakbone Model License](https://huggingface.co/seandearnaley/breakbone/blob/main/LICENSE).
- **Code:** Apache 2.0. The engine includes pocketfft, which is [BSD-3-Clause](engine/LICENSE-pocketfft.md).
- **Example recordings:** CC0.
