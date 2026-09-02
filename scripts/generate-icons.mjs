import { deflateSync } from 'node:zlib';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const iconDirectory = resolve(root, 'static', 'icons');
const shapes = [
  {
    kind: 'polyline',
    points: [[32, 8], ...Array.from({ length: 9 }, (_, index) => {
      const angle = -Math.PI / 2 - (Math.PI / 2) * index / 8;
      return [12 + 4 * Math.cos(angle), 12 + 4 * Math.sin(angle)];
    }), [8, 19]],
    radius: 4,
    color: [123, 92, 245],
  },
  {
    kind: 'polyline',
    points: [[8, 32], ...Array.from({ length: 9 }, (_, index) => {
      const angle = Math.PI / 2 - (Math.PI / 2) * index / 8;
      return [28 + 4 * Math.cos(angle), 28 + 4 * Math.sin(angle)];
    }), [32, 21]],
    radius: 4,
    color: [37, 188, 174],
  },
  { kind: 'rotatedBox', centerX: 20, centerY: 20, halfWidth: 2.5, halfHeight: 2.5, radius: 1.6, angle: Math.PI / 4, color: [63, 141, 235] },
];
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

const insideRoundedBox = (x, y, { left, top, right, bottom, radii }) => {
  if (x < left || x > right || y < top || y > bottom) return false;
  const corners = [
    [left, top, 1, 1, radii[0]],
    [right, top, -1, 1, radii[1]],
    [right, bottom, -1, -1, radii[2]],
    [left, bottom, 1, -1, radii[3]],
  ];
  return corners.every(([cornerX, cornerY, directionX, directionY, radius]) => {
    if (!radius) return true;
    const centerX = cornerX + directionX * radius;
    const centerY = cornerY + directionY * radius;
    const insideCorner = directionX * (x - centerX) < 0 && directionY * (y - centerY) < 0;
    return !insideCorner || Math.hypot(x - centerX, y - centerY) <= radius;
  });
};

const insideRotatedBox = (x, y, shape) => {
  const cosine = Math.cos(shape.angle);
  const sine = Math.sin(shape.angle);
  const offsetX = x - shape.centerX;
  const offsetY = y - shape.centerY;
  const localX = offsetX * cosine + offsetY * sine;
  const localY = -offsetX * sine + offsetY * cosine;
  return insideRoundedBox(localX, localY, {
    left: -shape.halfWidth,
    top: -shape.halfHeight,
    right: shape.halfWidth,
    bottom: shape.halfHeight,
    radii: [shape.radius, shape.radius, shape.radius, shape.radius],
  });
};

const distanceToSegment = (x, y, start, end) => {
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  const lengthSquared = dx * dx + dy * dy;
  const position = lengthSquared ? Math.max(0, Math.min(1, ((x - start[0]) * dx + (y - start[1]) * dy) / lengthSquared)) : 0;
  return Math.hypot(x - (start[0] + position * dx), y - (start[1] + position * dy));
};

const insidePolyline = (x, y, shape) => shape.points.slice(1)
  .some((end, index) => distanceToSegment(x, y, shape.points[index], end) <= shape.radius);

const shapeAt = (x, y) => shapes.find((shape) => {
  if (shape.kind === 'circle') return Math.hypot(x - shape.centerX, y - shape.centerY) <= shape.radius;
  if (shape.kind === 'rotatedBox') return insideRotatedBox(x, y, shape);
  if (shape.kind === 'polyline') return insidePolyline(x, y, shape);
  return insideRoundedBox(x, y, shape);
});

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
          const shape = shapeAt(x, y);
          if (!shape) continue;
          const [localRed, localGreen, localBlue] = shape.color;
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
