import { deflateSync } from 'node:zlib';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const iconDirectory = resolve(root, 'static', 'icons');
const iconPalettes = {
  default: {
    gradientStops: [
      { offset: 0, color: [128, 100, 244] },
      { offset: 0.52, color: [74, 143, 234] },
      { offset: 1, color: [47, 192, 181] },
    ],
    waveform: [255, 255, 255],
  },
  deep: {
    gradientStops: [
      { offset: 0, color: [42, 35, 92] },
      { offset: 0.54, color: [49, 72, 139] },
      { offset: 1, color: [36, 126, 145] },
    ],
    waveform: [255, 255, 255],
  },
  airy: {
    gradientStops: [
      { offset: 0, color: [236, 232, 255] },
      { offset: 0.54, color: [198, 221, 255] },
      { offset: 1, color: [174, 239, 229] },
    ],
    waveform: [67, 77, 148],
  },
};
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

const cubicPoint = (start, controlA, controlB, end, position) => {
  const inverse = 1 - position;
  return [
    inverse ** 3 * start[0] + 3 * inverse ** 2 * position * controlA[0] + 3 * inverse * position ** 2 * controlB[0] + position ** 3 * end[0],
    inverse ** 3 * start[1] + 3 * inverse ** 2 * position * controlA[1] + 3 * inverse * position ** 2 * controlB[1] + position ** 3 * end[1],
  ];
};

const curveSegments = [
  [[8.5, 22], [12.5, 22], [13, 13.5], [18, 13.5]],
  [[18, 13.5], [22.5, 13.5], [19.5, 27], [24, 27]],
  [[24, 27], [28.5, 27], [27.5, 19.5], [31.5, 19.5]],
];
const waveform = curveSegments.flatMap((segment, segmentIndex) => Array.from({ length: 17 }, (_, index) => {
  if (segmentIndex && index === 0) return null;
  return cubicPoint(...segment, index / 16);
}).filter(Boolean));

const distanceToSegment = (x, y, start, end) => {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const lengthSquared = dx * dx + dy * dy;
  const position = lengthSquared ? Math.max(0, Math.min(1, ((x - start[0]) * dx + (y - start[1]) * dy) / lengthSquared)) : 0;
  return Math.hypot(x - (start[0] + position * dx), y - (start[1] + position * dy));
};

const onWaveform = (x, y) => waveform.slice(1)
  .some((end, index) => distanceToSegment(x, y, waveform[index], end) <= 1.8);

const gradientColor = (gradientStops, mix) => {
  const upperIndex = gradientStops.findIndex(({ offset }) => offset >= mix);
  if (upperIndex <= 0) return gradientStops[0].color;
  const lower = gradientStops[upperIndex - 1];
  const upper = gradientStops[upperIndex];
  const localMix = (mix - lower.offset) / (upper.offset - lower.offset);
  return lower.color.map((channel, index) => channel + (upper.color[index] - channel) * localMix);
};

const renderIcon = (size, { maskable = false, artScale = 1, palette = iconPalettes.default } = {}) => {
  const pixels = Buffer.alloc(size * size * 4);
  const sampleCount = samples * samples;
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let red = 0; let green = 0; let blue = 0; let alpha = 0;
      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const sourceX = ((px + (sx + .5) / samples) / size) * 40;
          const sourceY = ((py + (sy + .5) / samples) / size) * 40;
          const x = 20 + (sourceX - 20) / artScale;
          const y = 20 + (sourceY - 20) / artScale;
          if (!maskable && Math.hypot(x - 20, y - 20) > 17) continue;
          const mix = Math.max(0, Math.min(1, ((x - 7) + (y - 6)) / 55));
          let [localRed, localGreen, localBlue] = gradientColor(palette.gradientStops, mix);
          if (onWaveform(x, y)) [localRed, localGreen, localBlue] = palette.waveform;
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

const png = (size, options) => {
  const pixels = renderIcon(size, options);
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
for (const name of ['deep', 'airy']) {
  await writeFile(resolve(iconDirectory, `app-icon-${name}-192.png`), png(192, { palette: iconPalettes[name] }));
}
for (const size of [192, 512]) await writeFile(resolve(iconDirectory, `app-icon-maskable-${size}.png`), png(size, { maskable: true }));

const nativeIconDirectory = resolve(root, 'src-tauri', 'icons');
await mkdir(nativeIconDirectory, { recursive: true });
const nativeIconOptions = { artScale: 1.16 };
const nativeIcons = [16, 24, 32, 48, 64, 128, 256].map((size) => ({ size, data: png(size, nativeIconOptions) }));
await writeFile(resolve(nativeIconDirectory, 'taskbar.rgba'), renderIcon(32, nativeIconOptions));
for (const { size, data } of nativeIcons) {
  const name = size === 256 ? '128x128@2x.png' : `${size}x${size}.png`;
  await writeFile(resolve(nativeIconDirectory, name), data);
}
await writeFile(resolve(nativeIconDirectory, 'icon.png'), png(512, nativeIconOptions));

const icoHeader = Buffer.alloc(6 + nativeIcons.length * 16);
icoHeader.writeUInt16LE(1, 2);
icoHeader.writeUInt16LE(nativeIcons.length, 4);
let icoOffset = icoHeader.length;
nativeIcons.forEach(({ size, data }, index) => {
  const entry = 6 + index * 16;
  icoHeader[entry] = size === 256 ? 0 : size;
  icoHeader[entry + 1] = size === 256 ? 0 : size;
  icoHeader.writeUInt16LE(1, entry + 4);
  icoHeader.writeUInt16LE(32, entry + 6);
  icoHeader.writeUInt32LE(data.length, entry + 8);
  icoHeader.writeUInt32LE(icoOffset, entry + 12);
  icoOffset += data.length;
});
await writeFile(resolve(nativeIconDirectory, 'icon.ico'), Buffer.concat([icoHeader, ...nativeIcons.map(({ data }) => data)]));

const androidResourceDirectory = resolve(root, 'src-tauri', 'gen', 'android', 'app', 'src', 'main', 'res');
const androidDensities = [
  ['mdpi', 48, 108],
  ['hdpi', 72, 162],
  ['xhdpi', 96, 216],
  ['xxhdpi', 144, 324],
  ['xxxhdpi', 192, 432],
];
for (const [density, legacySize, foregroundSize] of androidDensities) {
  const directory = resolve(androidResourceDirectory, `mipmap-${density}`);
  await mkdir(directory, { recursive: true });
  await writeFile(resolve(directory, 'ic_launcher.png'), png(legacySize));
  await writeFile(resolve(directory, 'ic_launcher_round.png'), png(legacySize));
  await writeFile(resolve(directory, 'ic_launcher_foreground.png'), png(foregroundSize, { artScale: .72 }));
  await writeFile(resolve(directory, 'ic_launcher_deep.png'), png(legacySize, { palette: iconPalettes.deep }));
  await writeFile(resolve(directory, 'ic_launcher_airy.png'), png(legacySize, { palette: iconPalettes.airy }));
}

console.log('Generated Takt web, maskable, Windows, Tauri and Android icon variants');
