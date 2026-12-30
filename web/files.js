// SPDX-License-Identifier: Apache-2.0
// Just enough WAV and ZIP writing for the download button.

export function wav(channels, sampleRate) {
  const n = channels[0].length;
  const bytes = n * channels.length * 4;
  const out = new DataView(new ArrayBuffer(58 + bytes));
  const text = (at, s) => { for (let i = 0; i < s.length; i++) out.setUint8(at + i, s.charCodeAt(i)); };
  text(0, 'RIFF'); out.setUint32(4, 50 + bytes, true); text(8, 'WAVEfmt ');
  out.setUint32(16, 18, true); out.setUint16(20, 3, true); out.setUint16(22, channels.length, true); // 3 = 32-bit float
  out.setUint32(24, sampleRate, true); out.setUint32(28, sampleRate * channels.length * 4, true);
  out.setUint16(32, channels.length * 4, true); out.setUint16(34, 32, true); out.setUint16(36, 0, true);
  text(38, 'fact'); out.setUint32(42, 4, true); out.setUint32(46, n, true);
  text(50, 'data'); out.setUint32(54, bytes, true);
  let at = 58;
  for (let i = 0; i < n; i++) for (const ch of channels) { out.setFloat32(at, ch[i], true); at += 4; }
  return new Uint8Array(out.buffer);
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// Stores files uncompressed. Names must be ASCII.
export function zip(files) {
  const parts = [], directory = [];
  let offset = 0, directorySize = 0;
  for (const [name, bytes] of files) {
    const nameBytes = new TextEncoder().encode(name);
    const common = new DataView(new ArrayBuffer(26));
    common.setUint16(0, 20, true); common.setUint16(8, 0x21, true); // dated 1 January 1980
    common.setUint32(10, crc32(bytes), true);
    common.setUint32(14, bytes.length, true); common.setUint32(18, bytes.length, true);
    common.setUint16(22, nameBytes.length, true);
    parts.push(new Uint8Array([0x50, 0x4b, 3, 4]), common, nameBytes, bytes);
    const tail = new DataView(new ArrayBuffer(14));
    tail.setUint32(10, offset, true);
    directory.push(new Uint8Array([0x50, 0x4b, 1, 2, 20, 0]), common, tail, nameBytes);
    offset += 30 + nameBytes.length + bytes.length;
    directorySize += 46 + nameBytes.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, directorySize, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...directory, end], { type: 'application/zip' });
}
