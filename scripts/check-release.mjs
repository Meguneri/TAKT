import {runReleaseAudits} from './release-audit-queue.mjs';
import {prepareNativeClient} from './build-native-client.mjs';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

if (process.env.TAKT_RELEASE_SKIP_BROWSER_GATE) {
  throw new Error('TAKT_RELEASE_SKIP_BROWSER_GATE is not supported: the P0 browser gate cannot be skipped for a stable package.');
}

let queueBrowser = false;
const browserJobs = [];
const run = (label, script, { attempts = 1 } = {}) => {
  if (queueBrowser) { browserJobs.push([label, script, {attempts}]); return; }
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    console.log(`\n== ${label}${attempt > 1 ? ` (retry ${attempt}/${attempts})` : ''} ==`);
    const result = spawnSync(process.execPath, [resolve(root, 'scripts', script)], {
      cwd: root,
      env: process.env,
      stdio: 'inherit',
      // A stuck browser transport must fail the gate, not retain CI forever.
      // Individual UI assertions retain their stricter existing deadlines.
      timeout: 15 * 60 * 1000,
      killSignal: 'SIGKILL',
    });
    if (!result.error && result.status === 0) return;
    const detail = result.error ? `: ${result.error.message}` : '';
    if (attempt === attempts) {
      throw new Error(`Release gate stopped at "${label}" after ${attempts} attempt${attempts === 1 ? '' : 's'}${detail}.`);
    }
    console.warn(`Release audit "${label}" failed once; retrying from a fresh fixture.`);
  }
};

run('Shared stability checks', 'check-stability.mjs');
// The stability gate built and tested the same assets this package embeds.
console.log('\n== Native frontend preparation ==');
await prepareNativeClient();
console.log('\n== Native Rust regressions ==');
const nativeArgs = [
  'test', '--manifest-path', resolve(root, 'src-tauri', 'Cargo.toml'), '--locked', '-q', '--', '--test-threads=1',
];
const nativeOptions = {
  cwd: root,
  env: { ...process.env, RUST_TEST_THREADS: '1' },
  stdio: 'inherit',
};
let native = spawnSync('cargo', nativeArgs, nativeOptions);
if (native.error?.code === 'ENOENT') {
  const rustup = spawnSync('rustup', ['which', 'cargo'], { cwd: root, encoding: 'utf8' });
  const cargoPath = rustup.status === 0 ? rustup.stdout.trim() : '';
  if (isAbsolute(cargoPath)) {
    native = spawnSync(cargoPath, nativeArgs, {
      ...nativeOptions,
      env: { ...nativeOptions.env, PATH: `${dirname(cargoPath)}${delimiter}${process.env.PATH || ''}` },
    });
  }
}
if (native.error || native.status !== 0) {
  const detail = native.error ? `: ${native.error.message}` : '';
  throw new Error(`Release gate stopped at "Native Rust regressions"${detail}.`);
}
queueBrowser = true;
run('Compact mobile composer with the software keyboard', 'audit-compact-composer.mjs');
run('Chat card reuse and safe unpin on mobile and desktop', 'audit-mobile-responsiveness.mjs');
run('Immediate read receipts before the send response on desktop and mobile', 'audit-immediate-receipts.mjs');
run('Cross-device delivery and overnight synchronization audit', 'audit-sync.mjs', { attempts: 2 });
run('Reply source navigation preserves the application frame', 'audit-conversation-frame.mjs', { attempts: 2 });
run('Incoming messages preserve reading position and reply sources stay visible across themes', 'audit-reading-focus.mjs');
run('Android frame isolation without disabling desktop embeds', 'audit-native-frame-policy.mjs');
run('Android notification enable, FCM registration and per-chat mute audit', 'audit-native-notifications.mjs', { attempts: 2 });
run('Notification tone preview, selection and restart on desktop and mobile', 'audit-notification-tones.mjs');
run('In-app update actions, cached retries and no browser handoff', 'audit-app-updates.mjs', { attempts: 2 });
run('Feed placement, quiet unread indicators and personal mute controls', 'audit-feeds.mjs', { attempts: 2 });
run('P0 browser delivery, avatar and resource audit', 'audit-performance.mjs', { attempts: 2 });
run('Responsive, theme and 200 percent text audit', 'audit-responsive-release.mjs', { attempts: 2 });
run('Desktop Cosmos resolution, HiDPI preload and mobile background isolation', 'audit-cosmos-resolution.mjs');
run('Aestryon wallpaper resolution and source controls', 'audit-aestryon-theme.mjs');
run('Resizable chat list on desktop and compact mobile layout', 'audit-list-panel-resize.mjs');
run('Cached startup and contact avatar reuse', 'audit-cached-startup.mjs');
run('Appearance survives restart and an interrupted preference save', 'audit-appearance-restart.mjs');
run('KDA FIRESTAR palette, saved colors and compact settings', 'audit-kda-firestar.mjs');
run('Personal wallpaper upload, saved themes and reset on desktop/mobile', 'audit-custom-appearance.mjs');
run('Concurrent appearance choices and rejected stale-client resets', 'audit-appearance-multiwindow.mjs');
run('Device-local appearance and native desktop KDA recovery', 'audit-device-appearance.mjs');
run('In-chat typing indicator and settled-turn audit', 'audit-typing.mjs', { attempts: 2 });
run('Motion, offline queue and connection recovery audit', 'audit-motion.mjs', { attempts: 2 });
run('Connection status line and authentic mark audit', 'audit-connection.mjs', { attempts: 2 });
run('Mobile swipe feedback and immediate reopening audit', 'audit-swipe-reopen.mjs', { attempts: 2 });
run('Status card placement, modal and dismissal audit', 'audit-toasts.mjs', { attempts: 2 });
run('Video playback, compact shared media and summary source navigation audit', 'audit-video-player.mjs', { attempts: 2 });
run('Complete adaptive photo albums on mobile and desktop', 'audit-media-albums.mjs');
run('Unified media captions without changing photo size on desktop and mobile', 'audit-media-captions.mjs');
run('Temporary preview failure recovery without original downloads', 'audit-media-preview-loading.mjs');
run('Raster formats, compatible image views and unchanged original downloads', 'audit-image-formats.mjs');
run('Profile media access and continuous shared media scrolling', 'audit-shared-media.mjs');
run('Contact profile overlay, preserved chat geometry and bounded previews', 'audit-peer-profile.mjs');
run('Formatting, excerpt replies, explicit drop quality and continuous outgoing previews', 'audit-composer-design.mjs');
run('Rich clipboard preserves exact blank lines, marks, links and undo', 'audit-paste-spacing.mjs');
run('Painted outgoing media stays visible across server acknowledgement', 'audit-media-handoff.mjs');
run('Inline message edit keyboard, persistence and conflict recovery', 'audit-mobile-edit-drafts.mjs');
run('HoTS game emoji and bundled hero stickers on desktop and mobile', 'audit-hots-packs.mjs');
run('Spotify track cards, safe metadata and recovery after network failure', 'audit-spotify.mjs');

await runReleaseAudits(root, browserJobs);

if (process.env.TAKT_RELEASE_RECEIPT) {
  const receiptRoot = resolve(root, '.build-temp');
  const receiptPath = resolve(process.env.TAKT_RELEASE_RECEIPT);
  const receiptRelative = relative(receiptRoot, receiptPath);
  if (!receiptRelative || receiptRelative.startsWith('..') || isAbsolute(receiptRelative)) {
    throw new Error('Release receipt must be a file inside .build-temp.');
  }
  const git = (args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  const status = git(['status', '--porcelain', '--untracked-files=no']);
  if (status.error || status.status !== 0 || status.stdout.trim()) {
    throw new Error('Release receipt requires a clean tracked working tree.');
  }
  const revision = git(['rev-parse', 'HEAD']);
  if (revision.error || revision.status !== 0 || !revision.stdout.trim()) {
    throw new Error('Could not bind release receipt to the current Git commit.');
  }
  const version = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).version;
  mkdirSync(dirname(receiptPath), { recursive: true });
  writeFileSync(receiptPath, `${JSON.stringify({
    schema: 1,
    commit: revision.stdout.trim(),
    version,
    nativeTests: true,
    passedAt: new Date().toISOString(),
  })}\n`, { encoding: 'utf8', mode: 0o600 });
  console.log(`Release receipt: ${receiptPath}`);
}
console.log('\nRelease gate passed.');
