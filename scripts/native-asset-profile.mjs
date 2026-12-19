import {basename, dirname, resolve} from 'node:path';

// The phone gallery reuses these landscapes with portrait focal points.
const sharedKda = new Set([
  'kda-desktop-evelynn-allout.webp', 'kda-desktop-akali-metro.webp',
  'kda-desktop-ahri-baddest.webp', 'kda-desktop-kaisa.jpg',
]);
export function nativeStaticAssetFilter(profile, staticRoot) {
  const images = resolve(staticRoot, 'images');
  return path => profile !== 'android' || dirname(resolve(path)) !== images ||
    !basename(path).startsWith('kda-desktop-') || sharedKda.has(basename(path));
}
