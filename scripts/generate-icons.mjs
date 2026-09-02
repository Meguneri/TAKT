import { deflateSync } from 'node:zlib';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const iconDirectory = resolve(root, 'static', 'icons');
const gradientStart = [100, 103, 242];
const gradientEnd = [24, 191, 175];
const waveform = [[9.5, 20.5], [13.5, 20.5], [16.25, 14.5], [20.5, 26], [23.5, 18], [26, 22], [30.5, 22]];
const samples = 4;

const crcTable = new Uint32Array(256);
for (let index = 0; index < 256; index += 1) {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  crcTable[index] = value >>> 0;
}

const crc32 = (buffer) => {
  let value = 0xffffffff;
  for (const byte of buffer) value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
};

const chunk = (type, data = Buffer.alloc(0)) => {
  const name = Buffer.from(type);
  const result = Buffer.alloc(12 + data.length);
  result.writeUInt32BE(data.length, 0);
  name.copy(result, 4);
  data.copy(result, 8);
  result.writeUInt32BE(crc32(Buffer.concat([name, data])), 8 + data.length);
  return result;
};

const roundedRectangle = (x, y) => {
  const nearestX = Math.max(12, Math.min(28, x));
  const nearestY = Math.max(12, Math.min(23, y));
  return Math.hypot(x - nearestX, y - nearestY) <= 8;
};

const triangle = (x, y) => {
  const [a, b, c] = [[11.5, 37], [13, 31], [21, 31]];
  const sign = (p1, p2, p3) => (p1[0] - p3[0]) * (p2[1] - p3[1]) - (p2[0] - p3[0]) * (p1[1] - p3[1]);
  const point = [x, y];
  const d1 = sign(point, a, b);
  const d2 = sign(point, b, c);
  const d3 = sign(point, c, a);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
};

const distanceToSegment = (x, y, start, end) => {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const lengthSquared = dx * dx + dy * dy;
  const position = lengthSquared ? Math.max(0, Math.min(1, ((x - start[0]) * dx + (y - start[1]) * dy) / lengthSquared)) : 0;
  return Math.hypot(x - (start[0] + position * dx), y - (start[1] + position * dy));
};

const onWaveform = (x, y) => waveform.slice(1).some((end, index) => distanceToSegment(x, y, waveform[index], end) <= 1.25);

const renderIcon = (size) => {
  const pixels = Buffer.alloc(size * size * 4);
  const sampleCount = samples * samples;
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let red = 0; let green = 0; let blue = 0; let alpha = 0;
      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const x = ((px + (sx + .5) / samples) / size) * 40;
          const y = ((py + (sy + .5) / samples) / size) * 40;
          if (!roundedRectangle(x, y) && !triangle(x, y)) continue;
          const mix = Math.max(0, Math.min(1, ((x - 7) + (y - 6)) / 55));
          let localRed = gradientStart[0] + (gradientEnd[0] - gradientStart[0]) * mix;
          let localGreen = gradientStart[1] + (gradientEnd[1] - gradientStart[1]) * mix;
          let localBlue = gradientStart[2] + (gradientEnd[2] - gradientStart[2]) * mix;
          if (onWaveform(x, y)) {
            localRed = 255;
            localGreen = 255;
            localBlue = 255;
          }
          red += localRed;
          green += localGreen;
          blue += localBlue;
          alpha += 1;
        }
      }
      const offset = (py * size + px) * 4;
      if (alpha) {
        pixels[offset] = Math.round(red / alpha);
        pixels[offset + 1] = Math.round(green / alpha);
        pixels[offset + 2] = Math.round(blue / alpha);
        pixels[offset + 3] = Math.round((alpha / sampleCount) * 255);
      }
    }
  }
  return pixels;
};

const png = (size) => {
  const pixels = renderIcon(size);
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let row = 0; row < size; row += 1) pixels.copy(raw, row * (size * 4 + 1) + 1, row * size * 4, (row + 1) * size * 4);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND'),
  ]);
};

for (const size of [180, 192, 512]) await writeFile(resolve(iconDirectory, `app-icon-${size}.png`), png(size));
console.log('Generated Takt icons: 180, 192, 512');
