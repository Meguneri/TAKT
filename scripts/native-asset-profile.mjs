import {basename, dirname, resolve} from 'node:path';

// Desktop K/DA artwork has no place in the phone package. Retain the mobile
// portraits, the rest of the interface and every desktop/browser source asset.
export function nativeStaticAssetFilter(profile, staticRoot) {
  const images = resolve(staticRoot, 'images');
  return path => profile !== 'android' || dirname(resolve(path)) !== images || !basename(path).startsWith('kda-desktop-');
}
