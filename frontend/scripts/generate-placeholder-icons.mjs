// One-off script that generates solid-colour placeholder PWA icons so the
// manifest resolves to real, correctly-sized PNGs during Phase 0.
// Replace these with real branded artwork before any public release -
// see docs/architecture/pwa-foundation.md.
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const outDir = join(__dirname, '..', 'public', 'icons');

const BRAND_RGB = [30, 27, 75]; // #1e1b4b - deep indigo accent

function crc32(buf) {
  let c;
  const table =
    crc32.table ??
    (crc32.table = (() => {
      const t = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        c = n;
        for (let k = 0; k < 8; k++) {
          c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        t[n] = c >>> 0;
      }
      return t;
    })());
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function makeSolidPng(size, [r, g, b], { roundedMask = false } = {}) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdrData = Buffer.alloc(13);
  ihdrData.writeUInt32BE(size, 0);
  ihdrData.writeUInt32BE(size, 4);
  ihdrData.writeUInt8(8, 8); // bit depth
  ihdrData.writeUInt8(6, 9); // color type: RGBA
  ihdrData.writeUInt8(0, 10);
  ihdrData.writeUInt8(0, 11);
  ihdrData.writeUInt8(0, 12);

  const center = size / 2;
  const radius = size * 0.42;
  const rows = [];
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 4);
    row[0] = 0; // filter type: none
    for (let x = 0; x < size; x++) {
      const offset = 1 + x * 4;
      let alpha = 255;
      if (roundedMask) {
        const dx = x - center;
        const dy = y - center;
        alpha = Math.sqrt(dx * dx + dy * dy) <= radius ? 255 : 0;
      }
      row[offset] = r;
      row[offset + 1] = g;
      row[offset + 2] = b;
      row[offset + 3] = alpha;
    }
    rows.push(row);
  }

  const idatData = deflateSync(Buffer.concat(rows));

  return Buffer.concat([
    signature,
    chunk('IHDR', ihdrData),
    chunk('IDAT', idatData),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const targets = [
  { file: 'icon-192.png', size: 192, roundedMask: false },
  { file: 'icon-512.png', size: 512, roundedMask: false },
  { file: 'icon-maskable-512.png', size: 512, roundedMask: false },
];

for (const target of targets) {
  const png = makeSolidPng(target.size, BRAND_RGB, { roundedMask: target.roundedMask });
  writeFileSync(join(outDir, target.file), png);
  console.log(`Generated ${target.file}`);
}
