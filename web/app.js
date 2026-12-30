// SPDX-License-Identifier: Apache-2.0
import { wav, zip } from './files.js';

const $ = (id) => document.getElementById(id);
const RATE = 48000;
const MAX_SECONDS = self.crossOriginIsolated ? 60 : 15; // Without threads the engine is several times slower.
const STEMS = [
  ['Kick', '01_Kick', 45, 0.74, 0.16], ['Main snare', '02_Main_Snare', 78, 0.81, 0.14],
  ['Ghost snare', '03_Ghost_Snare', 56, 0.75, 0.10], ['Hats', '04_Hats', 212, 0.78, 0.12],
  ['Ride / crash', '05_Ride_Crash', 162, 0.76, 0.12], ['Toms', '06_Toms', 122, 0.74, 0.13],
  ['Clap / perc', '07_Clap_Perc', 328, 0.74, 0.14], ['Room', '08_Room', 268, 0.70, 0.10],
].map(([name, file, h, l, c]) => ({ name, file, colour: `oklch(${l} ${c} ${h})` }));

let context, worker, job = 0, song = null, player = null;
$('limit').textContent = MAX_SECONDS;

// ---- Loading and separating

function show({ working = false, error = '' }) {
  $('working').hidden = !working;
  $('error').hidden = !error;
  $('error').textContent = error;
}

function stage(title, detail, value) {
  $('stage').textContent = title;
  $('detail').textContent = detail;
  if (value === undefined) $('bar').removeAttribute('value');
  else $('bar').value = value;
}

function stopWork() {
  job++;
  worker?.terminate();
  worker = null;
}

async function open(load, name) {
  if (!$('working').hidden) stopWork();
  const id = ++job;
  player?.stop();
  $('result').hidden = true;
  show({ working: true });
  stage('Reading the audio', name);

  let left, right, cut = false;
  try {
    context ??= new AudioContext({ sampleRate: RATE });
    const audio = await context.decodeAudioData(await load());
    if (id !== job) return;
    const length = Math.min(audio.length, MAX_SECONDS * RATE);
    cut = audio.length > length;
    left = audio.getChannelData(0).slice(0, length);
    right = audio.getChannelData(audio.numberOfChannels > 1 ? 1 : 0).slice(0, length);
  } catch {
    if (id === job) show({ error: "Your browser couldn't read that file. Try a WAV, MP3 or FLAC." });
    return;
  }
  if (left.length < RATE / 4) return show({ error: 'That recording is too short. Use at least a quarter of a second.' });
  if (!left.some((v) => Math.abs(v) > 1e-4) && !right.some((v) => Math.abs(v) > 1e-4))
    return show({ error: 'That recording is silent.' });

  const seconds = left.length / RATE;
  const note = cut ? `Using the first ${MAX_SECONDS} seconds of ${name}` : name;
  const fail = (message) => { stopWork(); show({ error: message }); };
  stage('Loading Breakbone', note);
  worker ??= new Worker('worker.js', { type: 'module' });
  worker.onerror = () => fail("Breakbone couldn't start in this browser. Try an up-to-date Chrome, Edge, Firefox or Safari on a computer.");
  worker.onmessage = ({ data }) => {
    if (id !== job) return;
    if (data.type === 'download') {
      stage('Downloading the model', '24 MB, only needed the first time', data.value);
    } else if (data.type === 'progress') {
      const part = data.total > 1 ? data.done / data.total : undefined;
      // After the last window of hits, the engine studies the kit before it reports on separation.
      if (data.stage === 't' && data.done < data.total) stage('Finding the hits', note, part);
      else stage('Separating the drums', note, data.stage === 't' ? undefined : part);
    } else if (data.type === 'error') {
      console.error(data.detail);
      fail(data.code === 'model-download'
        ? "The model didn't download. Check your connection and try again."
        : 'Breakbone ran into a problem, possibly not enough memory. Try a shorter recording.');
    } else {
      show({});
      song = { ...data, original: [left, right], name, seconds };
      render();
    }
  };
  worker.postMessage({ left, right, sampleRate: RATE });
}

// ---- Playback: every stem starts on the same clock, and solo and mute only change gains.

class Player {
  constructor(tracks) {
    this.buffers = tracks.map((channels) => {
      const buffer = context.createBuffer(2, channels[0].length, RATE);
      channels.forEach((data, ch) => buffer.copyToChannel(data, ch));
      return buffer;
    });
    this.gains = tracks.map(() => { const g = context.createGain(); g.connect(context.destination); return g; });
    this.duration = this.buffers[0].duration;
    this.offset = 0;
    this.sources = null;
  }
  get position() {
    return this.sources ? Math.max(0, context.currentTime - this.startedAt) % this.duration : this.offset;
  }
  async play() {
    await context.resume();
    this.halt();
    const at = context.currentTime + 0.03;
    this.sources = this.buffers.map((buffer, i) => {
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      source.connect(this.gains[i]);
      source.start(at, this.offset);
      return source;
    });
    this.startedAt = at - this.offset;
  }
  halt() { this.sources?.forEach((s) => s.stop()); this.sources = null; }
  pause() { this.offset = this.position; this.halt(); }
  seek(seconds) {
    const playing = !!this.sources;
    this.halt();
    this.offset = Math.min(Math.max(0, seconds), this.duration - 0.001);
    if (playing) this.play();
  }
  stop() { this.halt(); this.gains.forEach((g) => g.disconnect()); }
}

// ---- Results

function applyMix() {
  const soloed = song.solo.some(Boolean);
  STEMS.forEach((_, s) => {
    const on = soloed ? song.solo[s] : !song.mute[s];
    player.gains[s].gain.setTargetAtTime(on && !song.useOriginal ? 1 : 0, context.currentTime, 0.005);
    const row = $('stems').children[s];
    row.classList.toggle('silent', !on || song.useOriginal);
    row.querySelector('.solo').setAttribute('aria-pressed', song.solo[s]);
    row.querySelector('.mute').setAttribute('aria-pressed', song.mute[s]);
  });
  player.gains[8].gain.setTargetAtTime(song.useOriginal ? 1 : 0, context.currentTime, 0.005);
  $('original').setAttribute('aria-pressed', song.useOriginal);
}

function button(label, title, onclick, className = '') {
  const b = document.createElement('button');
  Object.assign(b, { type: 'button', textContent: label, title, onclick, className });
  b.setAttribute('aria-label', title);
  return b;
}

function save(blob, name) {
  const url = URL.createObjectURL(blob);
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

const baseName = () => song.name.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'drums';

function render() {
  Object.assign(song, { solo: STEMS.map(() => false), mute: STEMS.map(() => false), useOriginal: false });
  player = new Player([...song.stems, song.original]);
  const counts = STEMS.map((_, s) => song.events.filter((e) => e[1] === s).length);
  $('stems').replaceChildren(...STEMS.map((stem, s) => {
    const row = document.createElement('div');
    row.className = 'stem';
    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = stem.name;
    const hits = document.createElement('small');
    hits.textContent = s === 7 ? 'Ambience' : counts[s] === 1 ? '1 hit' : `${counts[s]} hits`;
    name.append(hits);
    const mix = document.createElement('div');
    mix.className = 'mix';
    const toggle = (list) => () => { list[s] = !list[s]; song.useOriginal = false; applyMix(); };
    mix.append(button('Solo', `Solo ${stem.name}`, toggle(song.solo), 'solo'),
               button('Mute', `Mute ${stem.name}`, toggle(song.mute), 'mute'));
    const canvas = document.createElement('canvas');
    canvas.onclick = (e) => { player.seek((e.offsetX / canvas.clientWidth) * player.duration); tick(); };
    row.append(name, mix, canvas,
      button('WAV', `Download ${stem.name} as WAV`, () => save(new Blob([wav(song.stems[s], RATE)], { type: 'audio/wav' }), `${baseName()}_${stem.file}.wav`)));
    return row;
  }));
  const total = song.events.length;
  $('facts').textContent = `${Math.round(song.bpm)} BPM, ${total} ${total === 1 ? 'hit' : 'hits'}`;
  $('play').textContent = 'Play';
  $('seek').max = player.duration;
  $('result').hidden = false;
  applyMix();
  peaks();
  tick();
  $('play').focus();
}

let drawn = [];
function peaks() {
  if (!song || $('result').hidden) return;
  // All stems share one scale, so a quiet stem looks quiet.
  let top = 1e-6;
  drawn = [...$('stems').querySelectorAll('canvas')].map((canvas, s) => {
    const width = Math.max(1, Math.round(canvas.clientWidth));
    const [l, r] = song.stems[s];
    const values = new Float32Array(width);
    for (let x = 0; x < width; x++) {
      const end = Math.floor(((x + 1) * l.length) / width);
      for (let i = Math.floor((x * l.length) / width); i < end; i++) values[x] = Math.max(values[x], Math.abs(l[i]), Math.abs(r[i]));
      top = Math.max(top, values[x]);
    }
    return { canvas, values, width };
  });
  drawn.forEach(({ canvas, values, width }, s) => {
    const ratio = devicePixelRatio || 1, height = canvas.clientHeight;
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    const g = canvas.getContext('2d');
    g.scale(ratio, ratio);
    g.fillStyle = STEMS[s].colour;
    const lane = 9, middle = lane + (height - lane) / 2;
    values.forEach((v, x) => { const h = Math.max(1, (v / top) * (height - lane)); g.fillRect(x, middle - h / 2, 1, h); });
    for (const [time, stem, velocity] of song.events) {
      if (stem !== s) continue;
      g.globalAlpha = 0.35 + 0.65 * velocity;
      g.fillRect(Math.round((time / song.seconds) * width), 0, 2, 6);
    }
    drawn[s].image = g.getImageData(0, 0, canvas.width, canvas.height);
  });
}

function tick() {
  if (!player || $('result').hidden) return;
  const now = player.position;
  $('seek').value = now;
  $('time').textContent = `${Math.floor(now / 60)}:${(now % 60).toFixed(1).padStart(4, '0')}`;
  for (const { canvas, image } of drawn) {
    if (!image) continue;
    const g = canvas.getContext('2d');
    g.putImageData(image, 0, 0);
    g.globalAlpha = 1;
    g.fillStyle = '#fff';
    g.fillRect((now / player.duration) * canvas.clientWidth, 0, 1, canvas.clientHeight);
  }
}
(function loop() { if (player?.sources) tick(); requestAnimationFrame(loop); })();

// ---- Controls

async function togglePlay() {
  if (player.sources) player.pause();
  else await player.play();
  $('play').textContent = player.sources ? 'Pause' : 'Play';
}
$('play').onclick = togglePlay;
$('original').onclick = () => { song.useOriginal = !song.useOriginal; applyMix(); };
$('seek').oninput = (e) => { player.seek(Number(e.target.value)); tick(); };
$('cancel').onclick = () => { stopWork(); show({}); };
$('zip').onclick = () => save(zip([
  ...STEMS.map((stem, s) => [`${stem.file}.wav`, wav(song.stems[s], RATE)]),
  ['Groove.mid', song.midi],
]), `${baseName()}_stems.zip`);
$('file').onchange = ({ target }) => {
  const [file] = target.files;
  target.value = '';
  if (file) open(() => file.arrayBuffer(), file.name);
};
for (const b of document.querySelectorAll('[data-example]'))
  b.onclick = () => open(async () => (await fetch(`examples/${b.dataset.example}.flac`)).arrayBuffer(), b.dataset.name);

addEventListener('dragover', (e) => { e.preventDefault(); $('drop').classList.add('over'); });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('drop').classList.remove('over'); });
addEventListener('drop', (e) => {
  e.preventDefault();
  $('drop').classList.remove('over');
  const [file] = e.dataTransfer.files;
  if (file) open(() => file.arrayBuffer(), file.name);
});
addEventListener('keydown', (e) => {
  if (e.code !== 'Space' || $('result').hidden || e.target.closest('button, input, a, label')) return;
  e.preventDefault();
  togglePlay();
});
addEventListener('resize', () => { peaks(); tick(); });
