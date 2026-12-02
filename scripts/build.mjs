import { cp, mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import './build-spelling.mjs';
import './build-rich-editor.mjs';
import { verifyMessengerStyles } from './build-messenger-css.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(root, 'dist');
const desktopKdaImages = JSON.parse(await readFile(resolve(root, 'static/images/kda-desktop-sources.json'), 'utf8')).images.map(image => image.file);
const templatePath = resolve(root, 'templates', 'messenger.html');
const workerPath = resolve(root, 'worker', 'index.mjs');
const clientScriptPath = resolve(root, 'static', 'js', 'messenger.js');
const serviceWorkerPath = resolve(root, 'static', 'js', 'service-worker.js');
const hostingConfigPath = resolve(root, '.openai', 'hosting.json');
const faviconPath = resolve(root, 'static', 'icons', 'favicon.svg');
const manifestPath = resolve(root, 'static', 'manifest.webmanifest');
const appIcon180Path = resolve(root, 'static', 'icons', 'app-icon-180.png');
const appIcon192Path = resolve(root, 'static', 'icons', 'app-icon-192.png');
const appIcon512Path = resolve(root, 'static', 'icons', 'app-icon-512.png');
const appIconDeep192Path = resolve(root, 'static', 'icons', 'app-icon-deep-192.png');
const appIconAiry192Path = resolve(root, 'static', 'icons', 'app-icon-airy-192.png');
const cosmosSkyPath = resolve(root, 'static', 'images', 'cosmos-real-sky-fast.jpg');
const socialPreviewPath = resolve(root, 'static', 'images', 'og.png');
const gaiaStarsPath = resolve(root, 'static', 'data', 'gaia-nearby-stars.csv');
const onestCyrillicExtPath = resolve(root, 'static', 'fonts', 'onest', 'onest-cyrillic-ext.woff2');
const onestCyrillicPath = resolve(root, 'static', 'fonts', 'onest', 'onest-cyrillic.woff2');
const onestLatinPath = resolve(root, 'static', 'fonts', 'onest', 'onest-latin.woff2');
const clientModules = [
  'js/call-controller.js',
  'js/video-playback.js',
  'js/date-formatting.js',
  'js/shared-materials.js',
  'js/appearance-sync.js',
  'js/message-search.js',
  'js/native-notifications.js',
  'js/chat-notifications.js',
  'js/notification-preferences.js',
  'js/push-registration.js',
  'js/chat-sounds.js',
  'js/chat-trash.js',
  'js/people-picker.js',
  'js/group-moderation.js',
  'js/chat-summary.js',
  'js/account-sessions.js',
  'js/peer-profile.js',
  'js/message-forwarding.js',
  'js/avatar-crop.js',
  'js/inbox-list.js',
  'js/conversation-cards.js',
  'js/conversation-list.js',
  'js/conversation-viewport.js',
  'js/conversation-storage.js',
  'js/conversation-history.js',
  'js/conversation-pagination.js',
  'js/conversation-history-controls.js',
  'js/conversation-cache.js',
  'js/message-order.js',
  'js/conversation-dates.js',
  'js/conversation-window.js',
  'js/conversation-render.js',
  'js/message-navigation.js',
  'js/conversation-lifecycle.js',
  'js/inline-message-edit.js',
  'js/conversation-menus.js',
  'js/pinned-messages.js',
  'js/outbox-storage.js',
  'js/outbox-transport.js',
  'js/outbox-messages.js',
  'js/outbox-queue.js',
  'js/image-sources.js',
  'js/media-preview-runtime.js',
  'js/media-previews.js',
  'js/message-media.js',
  'js/media-catalog.js',
  'js/media-favorite-gestures.js',
  'js/media-picker.js',
  'js/media-viewer-gestures.js',
  'js/media-viewer.js',
  'js/avatars.js',
  'js/composer-storage.js',
  'js/composer-drafts.js',
  'js/composer-send.js',
  'js/realtime-messages.js',
  'js/realtime-message-effects.js',
  'js/realtime-event-router.js',
  'js/realtime-refresh.js',
  'js/realtime-transport.js',
  'js/media-gallery.js',
  'js/media-download.js',
  'js/native-video-source.js',
  'js/viewer-fullscreen.js',
  'js/message-links.js',
  'js/link-previews.js',
  'js/inline-video.js',
  'js/attachment-upload.js',
  'js/composer-attachments.js',
  'js/composer-sizing.js',
  'js/composer-controls.js',
  'js/composer-reply.js',
  'js/inbox-actions.js',
  'js/message-actions.js',
  'js/message-shortcuts.js',
  'js/view-navigation.js',
  'js/message-link-interactions.js',
  'js/group-members.js',
  'js/cache-settings.js',
  'js/app-dialogs.js',
  'js/popovers.js',
  'js/status-toast.js',
  'js/client-lifecycle.js',
  'js/pinterest-space.js',
  'js/message-previews.js',
  'js/media-dimensions.js',
  'js/account-security-workflow.js',
  'js/settings-commands.js',
  'js/conversation-commands.js',
  'js/messenger-interactions.js',
  'js/boot-ui.js',
  'js/client-platform.js',
  'js/notification-indicators.js',
  'js/app-chrome.js',
  'js/list-panel-resize.js',
  'js/message-delivery.js',
  'js/conversation-timeline.js',
  'js/realtime-sync.js',
  'js/messenger-media.js',
  'js/messenger-context.js',
  'js/messenger-shell.js',
  'js/messenger-data.js',
  'js/messenger-conversations.js',
  'js/messenger-dialogs.js',
  'js/messenger-account.js',
  'js/messenger-bindings.js',
  'js/composer-input.js',
  'js/messenger-keyboard.js',
  'js/mobile-layout.js',
  'js/conversation-gestures.js',
  'js/message-reactions.js',
  'js/message-rows.js',
  'js/read-activity.js',
  'js/local-presence.js',
  'js/profile-settings.js',
  'js/app-update-ui.js',
  'js/messenger-motion.js',
  'js/client-connection.js',
  'js/client-storage.js',
  'js/client-requests.js',
  'js/client-metrics.js',
  'js/client-state.js',
  'js/client-session.js',
  'js/account-actions.js',
  'js/client-refresh.js',
  'js/select-dialog.js',
  'js/conversation-presence.js',
  'js/voice-recording.js',
  'js/attachment-intake.js',
  'js/appearance-controls.js',
  'js/localization.js',
  'js/dispute-privacy.js',
  'js/dispute-ui.js',
];
const releaseVersion = new Date().toISOString();

await mkdir(resolve(root, '.build-temp'), { recursive: true });
try {
  await rename(dist, resolve(root, '.build-temp', `dist-${Date.now()}-${process.pid}`));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}
await mkdir(resolve(dist, 'server'), { recursive: true });
await mkdir(resolve(dist, '.openai'), { recursive: true });
await mkdir(resolve(dist, 'assets'), { recursive: true });
await mkdir(resolve(dist, 'assets', 'js'), { recursive: true });
await mkdir(resolve(dist, 'assets', 'css'), { recursive: true });
await mkdir(resolve(dist, 'assets', 'icons'), { recursive: true });
await mkdir(resolve(dist, 'assets', 'images'), { recursive: true });
await mkdir(resolve(dist, 'assets', 'data'), { recursive: true });
await mkdir(resolve(dist, 'assets', 'fonts', 'onest'), { recursive: true });

let html = await readFile(templatePath, 'utf8');
for (const path of clientModules) {
  html = html.replaceAll(`{{ url_for('static', filename='${path}') }}`, `/assets/${path}`);
  await cp(resolve(root, 'static', path), resolve(dist, 'assets', path));
}
html = html
  .replaceAll('__RELEASE_VERSION__', releaseVersion)
  .replaceAll('__APP_SHELL_ATTRIBUTE__', '')
  .replaceAll("{{ url_for('messenger') }}", '/')
  .replaceAll("{{ url_for('static', filename='js/boot.js') }}", '/assets/boot.js')
  .replaceAll("{{ url_for('static', filename='js/wallpaper-preferences.js') }}", '/assets/js/wallpaper-preferences.js')
  .replaceAll("{{ url_for('static', filename='js/custom-appearance.js') }}", '/assets/js/custom-appearance.js')
  .replaceAll("{{ url_for('static', filename='js/hots-catalog.js') }}", '/assets/js/hots-catalog.js')
  .replaceAll("{{ url_for('static', filename='js/account-security.js') }}", '/assets/js/account-security.js')
  .replaceAll("{{ url_for('static', filename='js/cosmos-background.js') }}", '/assets/js/cosmos-background.js')
  .replaceAll("{{ url_for('static', filename='js/startup-cache.js') }}", '/assets/js/startup-cache.js')
  .replaceAll("{{ url_for('static', filename='js/text-formatting.js') }}", '/assets/js/text-formatting.js')
  .replaceAll("{{ url_for('static', filename='js/rich-editor.js') }}", '/assets/js/rich-editor.js')
  .replaceAll("{{ url_for('static', filename='js/notification-sounds.js') }}", '/assets/js/notification-sounds.js')
  .replaceAll("{{ url_for('static', filename='css/account-security.css') }}", '/assets/css/account-security.css')
  .replace(/\{\{ url_for\('static', filename='css\/messenger\.css'\) \}\}\?v=([^\"']+)/g, '/assets/messenger.css?v=$1')
  .replace(/\{\{ url_for\('static', filename='js\/messenger\.js'\) \}\}\?v=([^\"']+)/g, '/assets/messenger.js?v=$1')
  .replace(/\{\{ url_for\('static', filename='js\/spelling(-worker)?\.js'\) \}\}\?v=([^\"']+)/g, '/assets/spelling$1.js?v=$2')
  .replace(/\{\{ url_for\('static', filename='icons\/favicon\.svg'\) \}\}\?v=([^\"']+)/g, '/assets/favicon.svg?v=$1')
  .replace(/\{\{ url_for\('static', filename='manifest\.webmanifest'\) \}\}\?v=([^\"']+)/g, '/assets/manifest.webmanifest?v=$1')
  .replace(/\{\{ url_for\('static', filename='icons\/app-icon-180\.png'\) \}\}\?v=([^\"']+)/g, '/assets/icons/app-icon-180.png?v=$1')
  .replace(/\{\{ url_for\('static', filename='icons\/app-icon-192\.png'\) \}\}\?v=([^\"']+)/g, '/assets/icons/app-icon-192.png?v=$1')
  .replace(/\{\{ url_for\('static', filename='icons\/app-icon-deep-192\.png'\) \}\}\?v=([^\"']+)/g, '/assets/icons/app-icon-deep-192.png?v=$1')
  .replace(/\{\{ url_for\('static', filename='icons\/app-icon-airy-192\.png'\) \}\}\?v=([^\"']+)/g, '/assets/icons/app-icon-airy-192.png?v=$1')
  .replace(/\{\{ url_for\('static', filename='images\/(cosmos-real-sky(?:-fast)?\.jpg|cosmos-real-sky-6000\.webp)'\) \}\}\?v=([^\s\"']+)/g, '/assets/images/$1?v=$2')
  .replace(/\{\{ url_for\('static', filename='data\/gaia-nearby-stars\.csv'\) \}\}\?v=([^\"']+)/g, '/assets/data/gaia-nearby-stars.csv?v=$1');

const [rawStylesheet, clientScript, serviceWorker, favicon, manifest, appIcon180, appIcon192, appIcon512, appIconDeep192, appIconAiry192, cosmosSky, gaiaStars, onestCyrillicExt, onestCyrillic, onestLatin] = await Promise.all([
  verifyMessengerStyles(),
  readFile(clientScriptPath, 'utf8'),
  readFile(serviceWorkerPath, 'utf8'),
  readFile(faviconPath, 'utf8'),
  readFile(manifestPath, 'utf8'),
  readFile(appIcon180Path),
  readFile(appIcon192Path),
  readFile(appIcon512Path),
  readFile(appIconDeep192Path),
  readFile(appIconAiry192Path),
  readFile(cosmosSkyPath),
  readFile(gaiaStarsPath, 'utf8'),
  readFile(onestCyrillicExtPath),
  readFile(onestCyrillicPath),
  readFile(onestLatinPath),
]);
const stylesheet = rawStylesheet
  .replaceAll('../fonts/onest/', '/assets/fonts/onest/')
  .replaceAll('../images/', '/assets/images/');

await writeFile(resolve(dist, 'assets', 'messenger.css'), stylesheet, 'utf8');
await cp(clientScriptPath, resolve(dist, 'assets', 'messenger.js'));
await cp(resolve(root, 'static/js/hots-catalog.js'), resolve(dist, 'assets/js/hots-catalog.js'), {force: true});
await cp(resolve(root, 'static/js/account-security.js'), resolve(dist, 'assets/js/account-security.js'));
await cp(resolve(root, 'static/js/cosmos-background.js'), resolve(dist, 'assets/js/cosmos-background.js'));
await cp(resolve(root, 'static/js/startup-cache.js'), resolve(dist, 'assets/js/startup-cache.js'));
await cp(resolve(root, 'static/js/text-formatting.js'), resolve(dist, 'assets/js/text-formatting.js'));
await cp(resolve(root, 'static/js/rich-editor.js'), resolve(dist, 'assets/js/rich-editor.js'));
await cp(resolve(root, 'static/js/wallpaper-preferences.js'), resolve(dist, 'assets/js/wallpaper-preferences.js'));
await cp(resolve(root, 'static/js/custom-appearance.js'), resolve(dist, 'assets/js/custom-appearance.js'));
await cp(resolve(root, 'static/js/notification-sounds.js'), resolve(dist, 'assets/js/notification-sounds.js'));
await cp(resolve(root, 'static/sounds'), resolve(dist, 'assets/sounds'), {recursive:true});
await cp(resolve(root, 'static/css/account-security.css'), resolve(dist, 'assets/css/account-security.css'));
await cp(resolve(root, 'static/packs'), resolve(dist, 'assets/packs'), {recursive: true});
await cp(resolve(root, 'static/js/spelling.js'), resolve(dist, 'assets/spelling.js'));
await cp(resolve(root, 'static/js/spelling-worker.js'), resolve(dist, 'assets/spelling-worker.js'));
await cp(resolve(root, 'static/data/spelling'), resolve(dist, 'assets/data/spelling'), {recursive: true});
await cp(resolve(root, 'static', 'js', 'boot.js'), resolve(dist, 'assets', 'boot.js'));
await cp(serviceWorkerPath, resolve(dist, 'service-worker.js'));
await cp(hostingConfigPath, resolve(dist, '.openai', 'hosting.json'));
await cp(faviconPath, resolve(dist, 'assets', 'favicon.svg'));
await cp(manifestPath, resolve(dist, 'assets', 'manifest.webmanifest'));
await cp(appIcon180Path, resolve(dist, 'assets', 'icons', 'app-icon-180.png'));
await cp(appIcon192Path, resolve(dist, 'assets', 'icons', 'app-icon-192.png'));
await cp(appIcon512Path, resolve(dist, 'assets', 'icons', 'app-icon-512.png'));
await cp(appIconDeep192Path, resolve(dist, 'assets', 'icons', 'app-icon-deep-192.png'));
await cp(appIconAiry192Path, resolve(dist, 'assets', 'icons', 'app-icon-airy-192.png'));
await cp(cosmosSkyPath, resolve(dist, 'assets', 'images', 'cosmos-real-sky-fast.jpg'));
for (const name of ['cosmos-real-sky.jpg', 'cosmos-real-sky-6000.webp', 'cosmos-mobile-nebula.png', 'cosmos-mobile-milky-way.jpg', ...['evelynn','kaisa','ahri','akali'].map(name=>`wallpaper-${name}.png`), ...desktopKdaImages]) {
  await cp(resolve(root, 'static/images', name), resolve(dist, 'assets/images', name));
}
await cp(resolve(root, 'static', 'images', 'cosmos-mobile.svg'), resolve(dist, 'assets', 'images', 'cosmos-mobile.svg'));
await cp(socialPreviewPath, resolve(dist, 'assets', 'images', 'og.png'));
await cp(gaiaStarsPath, resolve(dist, 'assets', 'data', 'gaia-nearby-stars.csv'));
await cp(onestCyrillicExtPath, resolve(dist, 'assets', 'fonts', 'onest', 'onest-cyrillic-ext.woff2'));
await cp(onestCyrillicPath, resolve(dist, 'assets', 'fonts', 'onest', 'onest-cyrillic.woff2'));
await cp(onestLatinPath, resolve(dist, 'assets', 'fonts', 'onest', 'onest-latin.woff2'));

const headers = {
  'cache-control': 'no-store',
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy': "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self'; font-src 'self'; frame-src https://www.youtube.com; img-src 'self' data: blob: https://giphy.com https://*.giphy.com; media-src 'self' blob: https:; connect-src 'self' https://api.giphy.com https://pingback.giphy.com https://*.giphy.com",
  'permissions-policy': 'geolocation=(), camera=(self), microphone=(self), payment=(), usb=()',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'strict-transport-security': 'max-age=31536000',
  'x-content-type-options': 'nosniff'
};

const formattingSource = await readFile(resolve(root, 'static/js/text-formatting.js'), 'utf8');
const formattingParser = formattingSource.slice(formattingSource.indexOf('  const marks ='), formattingSource.indexOf('  const render ='));
const worker = (await readFile(workerPath, 'utf8'))
  .replace('__FORMATTED_MESSAGE_PLAIN__', () => `(() => {${formattingParser}\nreturn value => plain(parse(value));})()`)
  .replace('__PAGE_JSON__', JSON.stringify(html))
  .replace('__HEADERS_JSON__', JSON.stringify(headers))
  .replace('__STYLESHEET_JSON__', JSON.stringify(stylesheet))
  .replace('__CLIENT_SCRIPT_JSON__', JSON.stringify(clientScript))
  .replace('__HOTS_CATALOG_JSON__', await readFile(resolve(root, 'static/packs/hots/catalog.json'), 'utf8'))
  .replace('__UNICODE_EMOJIS_JSON__', await readFile(resolve(root, 'static/packs/emoji.json'), 'utf8'))
  .replace('__HOTS_ASSETS_JSON__', JSON.stringify(Object.fromEntries(await Promise.all([
    ['js/hots-catalog.js', 'text/javascript; charset=utf-8'],
    ['js/text-formatting.js', 'text/javascript; charset=utf-8'],
    ['js/rich-editor.js', 'text/javascript; charset=utf-8'],
    ['js/notification-sounds.js', 'text/javascript; charset=utf-8'],
    ['js/wallpaper-preferences.js', 'text/javascript; charset=utf-8'],
    ['js/custom-appearance.js', 'text/javascript; charset=utf-8'],
    ...(await readdir(resolve(root, 'static/sounds'))).filter(name => name.endsWith('.wav')).map(name => [`sounds/${name}`, 'audio/wav']),
    ['js/account-security.js', 'text/javascript; charset=utf-8'],
    ['js/cosmos-background.js', 'text/javascript; charset=utf-8'],
    ...clientModules.map((path) => [path, 'text/javascript; charset=utf-8']),
    ['js/startup-cache.js', 'text/javascript; charset=utf-8'],
    ['css/account-security.css', 'text/css; charset=utf-8'],
    ...(await readdir(resolve(root, 'static/packs/hots'))).filter(name => /^(?:emojis|stickers)-[a-z0-9-]+\.svg$/.test(name)).map(name => [`packs/hots/${name}`, 'image/svg+xml']),
    ['packs/hots/ATTRIBUTION.txt', 'text/plain; charset=utf-8'],
  ].map(async ([path, type]) => [path, {type, data: (await readFile(resolve(root, 'static', path))).toString('base64')}])))))
  .replace('__SPELLING_ASSETS_JSON__', JSON.stringify(Object.fromEntries(await Promise.all([
    ['spelling.js', 'static/js/spelling.js'], ['spelling-worker.js', 'static/js/spelling-worker.js'],
    ['data/spelling/ru.bin', 'static/data/spelling/ru.bin'], ['data/spelling/en.bin', 'static/data/spelling/en.bin'],
    ['data/spelling/LICENSE-ru.txt', 'static/data/spelling/LICENSE-ru.txt'], ['data/spelling/LICENSE-en.txt', 'static/data/spelling/LICENSE-en.txt'],
  ].map(async ([url, path]) => [url, (await readFile(resolve(root, path))).toString('base64')])))))
  .replace('__BOOT_SCRIPT_JSON__', JSON.stringify(await readFile(resolve(root, 'static', 'js', 'boot.js'), 'utf8')))
  .replace('__SERVICE_WORKER_JSON__', JSON.stringify(serviceWorker))
  .replace('__FAVICON_JSON__', JSON.stringify(favicon))
  .replace('__MANIFEST_JSON__', JSON.stringify(manifest))
  .replace('__APP_ICON_180_JSON__', JSON.stringify(appIcon180.toString('base64')))
  .replace('__APP_ICON_192_JSON__', JSON.stringify(appIcon192.toString('base64')))
  .replace('__APP_ICON_512_JSON__', JSON.stringify(appIcon512.toString('base64')))
  .replace('__APP_ICON_DEEP_192_JSON__', JSON.stringify(appIconDeep192.toString('base64')))
  .replace('__APP_ICON_AIRY_192_JSON__', JSON.stringify(appIconAiry192.toString('base64')))
  .replace('__COSMOS_SKY_JSON__', JSON.stringify(cosmosSky.toString('base64')))
  .replace('__COSMOS_DETAILS_JSON__', JSON.stringify(Object.fromEntries(await Promise.all([
    ['cosmos-real-sky.jpg', 'image/jpeg'], ['cosmos-real-sky-6000.webp', 'image/webp'], ['cosmos-mobile-nebula.png', 'image/png'], ['cosmos-mobile-milky-way.jpg', 'image/jpeg'], ...['evelynn','kaisa','ahri','akali'].map(name=>[`wallpaper-${name}.png`, 'image/png']), ...desktopKdaImages.map(name=>[name, name.endsWith('.jpg') ? 'image/jpeg' : 'image/webp']),
  ].map(async ([name, type]) => [name, {type, data: (await readFile(resolve(root, 'static/images', name))).toString('base64')}])))))
  .replace('__COSMOS_MOBILE_JSON__', JSON.stringify(await readFile(resolve(root, 'static', 'images', 'cosmos-mobile.svg'), 'utf8')))
  .replace('__SOCIAL_PREVIEW_JSON__', JSON.stringify((await readFile(socialPreviewPath)).toString('base64')))
  .replace('__GAIA_STARS_JSON__', JSON.stringify(gaiaStars))
  .replace('__ONEST_CYRILLIC_EXT_FONT_JSON__', JSON.stringify(onestCyrillicExt.toString('base64')))
  .replace('__ONEST_CYRILLIC_FONT_JSON__', JSON.stringify(onestCyrillic.toString('base64')))
  .replace('__ONEST_LATIN_FONT_JSON__', JSON.stringify(onestLatin.toString('base64')))
  .replaceAll('__RELEASE_VERSION__', releaseVersion);

await Promise.all([
  writeFile(resolve(dist, 'server', 'index.js'), worker, 'utf8'),
  ...['feed-sources.mjs', 'conversation-reads.mjs', 'attachment-reads.mjs', 'realtime-poll.mjs', 'state-route.mjs'].map(module => cp(resolve(root, 'worker', module), resolve(dist, 'server', module))),
]);
console.log('Built Takt site into dist/');
