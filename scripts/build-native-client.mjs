import {verifyMessengerStyles} from './build-messenger-css.mjs';
import {readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {syncGeneratedTree} from './generated-tree.mjs';
import {nativeStaticAssetFilter} from './native-asset-profile.mjs';

export async function prepareNativeClient() {
  await verifyMessengerStyles();
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const output = resolve(root, 'native-client-dist');
  const config = JSON.parse(readFileSync(resolve(root, 'src-tauri/tauri.conf.json'), 'utf8'));
  const androidAssets = process.env.TAKT_NATIVE_ASSET_PROFILE === 'android';
  let html = readFileSync(resolve(root, 'templates/messenger.html'), 'utf8');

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

  await syncGeneratedTree(output, ({copy, write}) => {
    copy(resolve(root, 'static'), resolve(output, 'static'), {recursive: true, filter: nativeStaticAssetFilter(process.env.TAKT_NATIVE_ASSET_PROFILE, resolve(root, 'static'))});
    copy(resolve(root, 'static/js/service-worker.js'), resolve(output, 'service-worker.js'));
    copy(resolve(root, 'native-shell/native-transport.js'), resolve(output, 'native-transport.js'));
    copy(resolve(root, 'native-shell/private-messaging.js'), resolve(output, 'private-messaging.js'));
    copy(resolve(root, 'native-shell/downloads.js'), resolve(output, 'downloads.js'));
    copy(resolve(root, 'native-shell/android-requests.js'), resolve(output, 'android-requests.js'));
    copy(resolve(root, 'native-shell/app-updates.js'), resolve(output, 'app-updates.js'));
    write(resolve(output, 'index.html'), html);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await import('./build-spelling.mjs');
  await import('./build-rich-editor.mjs');
  await import('./check-client-regressions.mjs');
  await prepareNativeClient();
}
