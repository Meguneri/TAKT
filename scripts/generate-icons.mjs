import { brandPalettes, brandPolygons, brandPaths, brandSvg } from './takt-brand.mjs';
import { deflateSync } from 'node:zlib';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const iconDirectory = resolve(root, 'static', 'icons');
const iconPalettes = brandPalettes;
// Eight samples per axis keep the diagonal edges clean at taskbar and launcher
// sizes, where the approved mark otherwise exposes visible stair steps.
const samples = 8;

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
  const colors = palette.map(stops=>stops.map((hex,i)=>({offset:i/2,color:[1,3,5].map(offset=>parseInt(hex.slice(offset,offset+2),16))})));
  const bounds=brandPolygons.map(points=>({minY:Math.min(...points.map(p=>p[1])),maxY:Math.max(...points.map(p=>p[1]))}));
  const scanlines=Array.from({length:size*samples},(_,sampleY)=>{
    const y=32+(((sampleY+.5)/(size*samples))*64-32)/artScale;
    return brandPolygons.map(points=>{
      const hits=[];for(let i=0,j=points.length-1;i<points.length;j=i++){
        const [xi,yi]=points[i],[xj,yj]=points[j];
        if((yi>y)!==(yj>y))hits.push(xi+(y-yi)*(xj-xi)/(yj-yi));
      }return hits.sort((a,b)=>a-b);
    });
  });
  for(let py=0;py<size;py++)for(let px=0;px<size;px++){
    const sum=[0,0,0];let alpha=0;
    for(let sy=0;sy<samples;sy++)for(let sx=0;sx<samples;sx++){
      const x=32+(((px+(sx+.5)/samples)/size)*64-32)/artScale;
      const y=32+(((py+(sy+.5)/samples)/size)*64-32)/artScale;
      let color=maskable?[22,24,42]:null;
      scanlines[py*samples+sy].forEach((hits,i)=>{
        for(let n=0;n<hits.length;n+=2)if(x>=hits[n]&&x<=hits[n+1]){
          const mix=Math.max(0,Math.min(1,((x-7)/50+(y-bounds[i].minY)/(bounds[i].maxY-bounds[i].minY))/2));
          color=gradientColor(colors[i],mix);break;
        }
      });
      if(color){alpha++;for(let c=0;c<3;c++)sum[c]+=color[c];}
    }
    const offset=(py*size+px)*4;
    if(alpha){for(let c=0;c<3;c++)pixels[offset+c]=Math.round(sum[c]/alpha);pixels[offset+3]=Math.round(alpha/(samples*samples)*255);}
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

// The Windows caption needs a raster sampled at its actual DPI size, not a
// 256px ICO frame rescaled by USER32. Keep the taskbar's larger icon separate.
await mkdir(resolve(root, 'src-tauri', 'icons'), { recursive: true });
for (const size of [16, 20, 24, 28, 32, 40, 48, 64]) {
  await writeFile(resolve(root, 'src-tauri', 'icons', `caption-${size}.rgba`), renderIcon(size, { artScale: 1.16 }));
}
if (process.argv.includes('--titlebar-only')) process.exit(0);

for (const size of [180, 192, 512]) await writeFile(resolve(iconDirectory, `app-icon-${size}.png`), png(size));
for (const name of ['deep', 'airy']) {
  await writeFile(resolve(iconDirectory, `app-icon-${name}-192.png`), png(192, { palette: iconPalettes[name] }));
}
for (const size of [192, 512]) await writeFile(resolve(iconDirectory, `app-icon-maskable-${size}.png`), png(size, { maskable: true, artScale: .8 }));

const nativeIconDirectory = resolve(root, 'src-tauri', 'icons');
await mkdir(nativeIconDirectory, { recursive: true });
const nativeIconOptions = { artScale: 1.16 };
// Tauri codegen decodes entries()[0] for the running window. Smallest-first
// silently upscales 16px on the taskbar; keep the full-resolution entry first.
const nativeIcons = [256, 128, 64, 48, 32, 24, 16].map((size) => ({ size, data: png(size, nativeIconOptions) }));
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

for (const name of ['default', 'deep', 'airy']) {
  const suffix = name === 'default' ? '' : `_${name}`;
  const vector = `<vector xmlns:android="http://schemas.android.com/apk/res/android" xmlns:aapt="http://schemas.android.com/aapt" android:width="108dp" android:height="108dp" android:viewportWidth="108" android:viewportHeight="108"><group android:scaleX="1.215" android:scaleY="1.215" android:translateX="15.12" android:translateY="15.12">${brandPaths.map((d,i)=>`<path android:pathData="${d}"><aapt:attr name="android:fillColor"><gradient android:type="linear" android:startX="7" android:startY="${i ? 27 : 6}" android:endX="57" android:endY="${i ? 58 : 36}">${brandPalettes[name][i].map((color,j)=>`<item android:offset="${j/2}" android:color="${color}"/>`).join('')}</gradient></aapt:attr></path>`).join('')}</group></vector>`;
  await writeFile(resolve(androidResourceDirectory, 'drawable-v24', `ic_launcher_foreground${suffix}.xml`), vector);
  await writeFile(resolve(androidResourceDirectory, 'drawable', `ic_launcher_background${suffix}.xml`), '<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle"><solid android:color="#00000000"/></shape>');
}
await writeFile(resolve(androidResourceDirectory, 'drawable', 'ic_takt_notification.xml'), `<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="24dp" android:height="24dp" android:viewportWidth="64" android:viewportHeight="64">${brandPaths.map(d=>`<path android:fillColor="#FFFFFFFF" android:pathData="${d}"/>`).join('')}</vector>`);
await writeFile(resolve(iconDirectory, 'favicon.svg'), brandSvg());
await writeFile(resolve(root, 'native-shell', 'favicon.svg'), brandSvg());
for (const relative of ['templates/messenger.html', 'native-shell/index.html']) {
  const file = resolve(root, relative);
  const html = await readFile(file, 'utf8');
  const updated = html.replace(/<svg[^>]*data-takt-icon="meeting"[^>]*>[\s\S]*?<\/svg>/g, (svg) => {
    const prefix = svg.match(/linearGradient id="([^"]+)-0"/)[1];
    const attributes = svg.match(/data-takt-icon="meeting"\s*([^>]*)/)[1];
    return brandSvg(prefix, attributes);
  });
  await writeFile(file, updated);
}

console.log('Generated Takt web, maskable, Windows, Tauri and Android icon variants');
