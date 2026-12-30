// SPDX-License-Identifier: Apache-2.0
// Runs the Breakbone engine off the main thread. One worker handles one page session; cancelling terminates it.
const MODEL = {
  url: 'https://huggingface.co/seandearnaley/breakbone/resolve/178de54e9d1c532d9ca1d5d3e43f2ba2446030ae/Breakbone-v3.bbm',
  sha256: '941ac7115d2669192bbe5d01b0c274b339b74dbb897ed3c612a4cb8924b6e099',
  size: 23833780,
};
const CACHE = 'breakbone-model-v3';
let ready;

async function matchesHash(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('') === MODEL.sha256;
}

async function fetchModel() {
  // Storage can be unavailable, for example in private windows. The demo then downloads the model each visit.
  const cache = await self.caches?.open(CACHE).catch(() => null);
  const hit = await cache?.match(MODEL.url).catch(() => null);
  if (hit) {
    const bytes = new Uint8Array(await hit.arrayBuffer());
    if (await matchesHash(bytes)) return bytes;
    await cache.delete(MODEL.url);
  }

  const response = await fetch(MODEL.url);
  if (!response.ok) throw new Error('model-download');
  const reader = response.body.getReader();
  const bytes = new Uint8Array(MODEL.size);
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (received + value.length > MODEL.size) throw new Error('model-download');
    bytes.set(value, received);
    received += value.length;
    postMessage({ type: 'download', value: received / MODEL.size });
  }
  if (received !== MODEL.size || !(await matchesHash(bytes))) throw new Error('model-download');
  await cache?.put(MODEL.url, new Response(bytes)).catch(() => {});
  return bytes;
}

async function createEngine(build) {
  const { default: create } = await import(`./engine/breakbone-${build}.js`);
  return create({ onProgress: (stage, done, total) => postMessage({ type: 'progress', stage, done, total }) });
}

// Threads need shared memory, which browsers allow only on cross-origin isolated pages. Some embedded browsers also
// refuse to start the extra workers without reporting it, so give up on threads after a few seconds.
async function startEngine() {
  if (self.crossOriginIsolated) {
    const timeout = new Promise((_, reject) => setTimeout(reject, 8000, new Error('threads did not start')));
    try {
      return await Promise.race([createEngine('threads'), timeout]);
    } catch (error) {
      console.warn('Using the single-threaded engine:', error);
    }
  }
  return createEngine('single');
}

async function start() {
  const [engine, model] = await Promise.all([
    startEngine(),
    fetchModel().catch(() => { throw new Error('model-download'); }),
  ]);
  const ptr = engine._malloc(model.length);
  engine.HEAPU8.set(model, ptr);
  const ok = engine._bb_load(ptr, model.length);
  engine._free(ptr);
  if (!ok) throw new Error('model-load');
  return engine;
}

onmessage = async ({ data: { left, right, sampleRate } }) => {
  try {
    ready ??= start();
    const engine = await ready;
    postMessage({ type: 'progress', stage: 't', done: 0, total: 1 });
    const n = left.length;
    const l = engine._malloc(n * 4);
    const r = engine._malloc(n * 4);
    engine.HEAPF32.set(left, l / 4);
    engine.HEAPF32.set(right, r / 4);
    const ok = engine._bb_run(l, r, n, sampleRate);
    engine._free(l);
    engine._free(r);
    if (!ok) throw new Error('engine');

    // Memory may have grown, and shared memory cannot be transferred, so copy out through fresh views.
    const stems = Array.from({ length: 8 }, (_, s) => [0, 1].map((ch) => {
      const at = engine._bb_stem(s, ch) / 4;
      return new Float32Array(engine.HEAPF32.subarray(at, at + n));
    }));
    const midiAt = engine._bb_midi();
    const midi = new Uint8Array(engine.HEAPU8.subarray(midiAt, midiAt + engine._bb_midi_size()));
    const events = JSON.parse(engine.UTF8ToString(engine._bb_events()));
    postMessage({ type: 'done', stems, midi, events, bpm: engine._bb_bpm() },
      [...stems.flat().map((a) => a.buffer), midi.buffer]);
  } catch (error) {
    postMessage({ type: 'error', code: error?.message === 'model-download' ? 'model-download' : 'engine', detail: String(error) });
  }
};
