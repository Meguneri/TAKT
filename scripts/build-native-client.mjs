import {syncGeneratedTree} from './generated-tree.mjs';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {nativeStaticAssetFilter} from './native-asset-profile.mjs';
import {verifyMessengerStyles} from './build-messenger-css.mjs';
import {nativeClientScripts} from './client-bundles.mjs';
import {version as esbuildVersion} from 'esbuild';
import {assetFingerprint, reusableOutput, saveOutput} from './native-asset-cache.mjs';
import './build-spelling.mjs';
import './build-rich-editor.mjs';

// Both asset builders use top-level await. Import the checks after they settle,
// otherwise static dependency evaluation can test yesterday's editor bundle.
await verifyMessengerStyles();
await import('./check-client-regressions.mjs');

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const androidAssets = process.argv.includes('--android') || process.env.TAKT_NATIVE_ASSET_PROFILE === 'android';
const profile = androidAssets ? 'android' : 'desktop';
const dist = androidAssets ? 'native-client-dist-android' : 'native-client-dist';
const output = resolve(root, dist);
const manifest = resolve(root, '.build-temp', dist + '.json');
const config = JSON.parse(readFileSync(resolve(root, 'src-tauri/tauri.conf.json'), 'utf8'));
const fingerprint = () => assetFingerprint(root, [
  'static', 'native-shell', 'templates/messenger.html', 'client/rich-editor.mjs',
  'src-tauri/tauri.conf.json', 'src-tauri/tauri.android.conf.json', 'package.json', 'package-lock.json',
  'scripts/build-native-client.mjs', 'scripts/native-asset-profile.mjs', 'scripts/native-asset-cache.mjs', 'scripts/generated-tree.mjs',
  'scripts/client-bundles.mjs', 'scripts/build-rich-editor.mjs', 'scripts/build-spelling.mjs',
], {profile, version: config.version, node: process.version, esbuildVersion});
const inputs = fingerprint();
if (!reusableOutput(output, manifest, inputs)) {
  await buildClient();
  if (inputs !== fingerprint()) throw new Error('Native inputs changed while packaging ' + profile);
  saveOutput(output, manifest, inputs);
  console.log('Prepared native assets for ' + profile + ' ' + config.version);
} else {
  console.log('Verified and reused native assets for ' + profile + ' ' + config.version);
}

async function buildClient() {
  let {html, bundles, groupedFiles} = await nativeClientScripts(readFileSync(resolve(root, 'templates/messenger.html'), 'utf8'));

  html = html
    .replaceAll('__RELEASE_VERSION__', config.version)
    .replace('__APP_SHELL_ATTRIBUTE__', androidAssets ? ' data-app-shell="native" data-native-platform="android"' : ' data-app-shell="native"')
    .replace(/\{\{ url_for\('static', filename='([^']+)'\) \}\}/g, 'static/$1')
    .replace(/\{\{ url_for\('messenger'\) \}\}/g, './')
    .replace(
      /<script defer src="static\/js\/messenger\.js\?v=[^"]+"><\/script>/,
      '<script defer src="native-transport.js"></script>',
    )
    .replace(
      '<meta charset="utf-8">',
      '<meta charset="utf-8">\n  <meta name="referrer" content="no-referrer">',
    );

  if (html.includes('{{') || html.includes('__APP_') || html.includes('__RELEASE_')) {
    throw new Error('Native client contains unresolved server-template markers.');
  }
  if (!html.includes('native-transport.js') || html.includes('static/js/messenger.js?v=' + config.version + '"></script>')) {
    throw new Error('Native transport did not replace the direct messenger entry point.');
  }

  const staticRoot = resolve(root, 'static');
  const includeAsset = nativeStaticAssetFilter(profile, staticRoot);
  const grouped = new Set(groupedFiles.map(file => resolve(staticRoot, file)));
  await syncGeneratedTree(output, ({copy, write}) => {
    copy(staticRoot, resolve(output, 'static'), {recursive: true, filter: path => !grouped.has(path) && includeAsset(path)});
    for (const [file, {source}] of Object.entries(bundles)) {
      write(resolve(output, 'static', file), source);
    }
    copy(resolve(root, 'static/js/service-worker.js'), resolve(output, 'service-worker.js'));
    copy(resolve(root, 'native-shell/native-transport.js'), resolve(output, 'native-transport.js'));
    copy(resolve(root, 'native-shell/private-messaging.js'), resolve(output, 'private-messaging.js'));
    for (const file of ['private-review.js', 'private-review.css']) {
      copy(resolve(root, 'native-shell', file), resolve(output, file));
    }
    copy(resolve(root, 'native-shell/downloads.js'), resolve(output, 'downloads.js'));
    copy(resolve(root, 'native-shell/android-requests.js'), resolve(output, 'android-requests.js'));
    copy(resolve(root, 'native-shell/app-updates.js'), resolve(output, 'app-updates.js'));
    write(resolve(output, 'index.html'), html);
  });
}
