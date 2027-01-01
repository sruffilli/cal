#!/usr/bin/env node
// Stdlib-only PNG icon generator for Cal PWA (zero dependencies).
// Draws a crisp minimal dark rounded square with an open balanced macro ring
// and a subtle teal protein arc, anti-aliased with 2x2 supersampling.

import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(__dirname, '..', 'web', 'icons');

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter None
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

function blend(dst, r, g, b, a) {
  const inv = 1 - a;
  dst[0] = r * a + dst[0] * inv;
  dst[1] = g * a + dst[1] * inv;
  dst[2] = b * a + dst[2] * inv;
  dst[3] = a + dst[3] * inv;
}

function sampleIcon(u, v, maskable) {
  // u, v in [-1, 1]
  const px = [0, 0, 0, 0];

  if (maskable) {
    // Full-bleed solid calm dark canvas for maskable safe zone
    px[0] = 17; px[1] = 21; px[2] = 28; px[3] = 1;
  } else {
    // Rounded square (superellipse-like signed distance)
    const box = 0.88;
    const rad = 0.24;
    const ax = Math.max(Math.abs(u) - (box - rad), 0);
    const ay = Math.max(Math.abs(v) - (box - rad), 0);
    const dist = Math.hypot(ax, ay) - rad;
    const aa = 0.012;
    const alpha = Math.max(0, Math.min(1, 0.5 - dist / aa));
    if (alpha <= 0) return px;
    // Subtle vertical gradient
    const t = (v + 1) * 0.5;
    blend(px, 24 - 9 * t, 29 - 10 * t, 38 - 12 * t, alpha);
  }

  // Inner subtle ring track + arcs (smaller scale when maskable for safe zone)
  const scale = maskable ? 0.62 : 0.78;
  const x = u / scale;
  const y = v / scale;
  const r = Math.hypot(x, y);
  const ringR = 0.58;
  const halfW = 0.105;
  const ringDist = Math.abs(r - ringR) - halfW;
  const angle = Math.atan2(y, x); // -PI..PI, 0 at right, -PI/2 at top

  // Subtle full background ring
  const trackAlpha = Math.max(0, Math.min(1, 0.5 - ringDist / 0.02)) * 0.22;
  if (trackAlpha > 0) blend(px, 148, 163, 184, trackAlpha);

  // Helper for rounded-cap arc between startAngle and endAngle (in radians)
  function drawArc(a0, a1, rgb) {
    // Check angle inside [a0, a1]
    let dAng = 0;
    const span = a1 - a0;
    const mid = (a0 + a1) * 0.5;
    let rel = angle - mid;
    while (rel > Math.PI) rel -= Math.PI * 2;
    while (rel < -Math.PI) rel += Math.PI * 2;
    const halfSpan = span * 0.5;
    let d;
    if (Math.abs(rel) <= halfSpan) {
      d = ringDist;
    } else {
      const c0 = Math.hypot(x - Math.cos(a0) * ringR, y - Math.sin(a0) * ringR) - halfW;
      const c1 = Math.hypot(x - Math.cos(a1) * ringR, y - Math.sin(a1) * ringR) - halfW;
      d = Math.min(c0, c1);
    }
    const a = Math.max(0, Math.min(1, 0.5 - d / 0.022));
    if (a > 0) blend(px, rgb[0], rgb[1], rgb[2], a);
    return dAng;
  }

  // Three balanced macro arcs with clean gaps:
  // Indigo energy arc (top-left to bottom-left)
  drawArc(Math.PI * 0.62, Math.PI * 1.44, [99, 102, 241]);
  // Teal protein arc (top to right)
  drawArc(-Math.PI * 0.42, Math.PI * 0.14, [20, 184, 166]);
  // Amber carb arc (bottom-right)
  drawArc(Math.PI * 0.28, Math.PI * 0.48, [245, 158, 11]);

  // Crisp subtle center dot representing precision/balance
  const dotD = r - 0.11;
  const dotA = Math.max(0, Math.min(1, 0.5 - dotD / 0.022));
  if (dotA > 0) blend(px, 238, 241, 245, dotA * 0.92);

  return px;
}

function renderIcon(size, maskable) {
  const buf = Buffer.alloc(size * size * 4);
  const offsets = [0.25, 0.75];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (const oy of offsets) {
        for (const ox of offsets) {
          const u = ((x + ox) / size) * 2 - 1;
          const v = ((y + oy) / size) * 2 - 1;
          const s = sampleIcon(u, v, maskable);
          r += s[0];
          g += s[1];
          b += s[2];
          a += s[3];
        }
      }
      const idx = (y * size + x) * 4;
      buf[idx] = Math.round(Math.max(0, Math.min(255, r * 0.25)));
      buf[idx + 1] = Math.round(Math.max(0, Math.min(255, g * 0.25)));
      buf[idx + 2] = Math.round(Math.max(0, Math.min(255, b * 0.25)));
      buf[idx + 3] = Math.round(Math.max(0, Math.min(255, a * 63.75)));
    }
  }
  return encodePng(size, size, buf);
}

mkdirSync(OUT_DIR, { recursive: true });
const specs = [
  { name: 'icon-192.png', size: 192, maskable: false },
  { name: 'icon-512.png', size: 512, maskable: false },
  { name: 'icon-maskable-512.png', size: 512, maskable: true },
];

for (const s of specs) {
  const png = renderIcon(s.size, s.maskable);
  const outPath = join(OUT_DIR, s.name);
  writeFileSync(outPath, png);
  console.log(`wrote ${s.name} (${png.length} bytes)`);
}
