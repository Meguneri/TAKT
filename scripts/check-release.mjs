import {runReleaseAudits, isTimingAudit} from './release-audit-queue.mjs';
import {isReleaseTreeClean} from './release-version.mjs';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

if (process.env.TAKT_RELEASE_SKIP_BROWSER_GATE) {
  throw new Error('TAKT_RELEASE_SKIP_BROWSER_GATE is not supported: the P0 browser gate cannot be skipped for a stable package.');
}
// A developer may have just run a focused probe in the same shell.
// The shared gate must always exercise the complete browser scenario.
delete process.env.TAKT_AUDIT_AVATARS_ONLY;
delete process.env.TAKT_AUDIT_CONTROLS_ONLY;

const browserJobs = [];
const run = (label, script, {attempts = 1} = {}) => browserJobs.push([label, script, {attempts}]);
run('Compact mobile composer with the software keyboard', 'audit-compact-composer.mjs');
// Start the long, multi-viewport sticker flow with the short navigation checks.
// Leaving it until the last batch keeps the other browsers idle at the end.
run('HoTS game emoji and bundled hero stickers on desktop and mobile', 'audit-hots-packs.mjs');
run('Chat card reuse and safe unpin on mobile and desktop', 'audit-mobile-responsiveness.mjs');
run('Confirm sends on the server while the chat stays closed', 'audit-background-send.mjs', { attempts: 2 });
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
// Only Android CI measures Cosmos in a dedicated job, before SDK installation.
const cosmosCommit = process.env.TAKT_COSMOS_SHA;
if (cosmosCommit && process.env.GITHUB_ACTIONS === 'true'
    && process.env.GITHUB_WORKFLOW_REF === 'Meguneri/TAKT/.github/workflows/build-android.yml@refs/heads/ci/android-194'
    && cosmosCommit === process.env.GITHUB_SHA && cosmosCommit === cleanReleaseCommit(true)) {
  console.log('Cosmos passed on the independent runner for ' + cosmosCommit);
} else {
  run('Desktop Cosmos resolution, HiDPI preload and mobile background isolation', 'audit-cosmos-resolution.mjs');
}
run('Aestryon wallpaper resolution and source controls', 'audit-aestryon-theme.mjs');
run('Stable wallpaper and glass during scrolling and sending in every theme', 'audit-glass-stability.mjs');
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
run('Spotify track cards, safe metadata and recovery after network failure', 'audit-spotify.mjs');

// A matrix worker only runs browser tests. It cannot issue a build receipt.
if (process.argv[2] === '--functional-shard') {
  const part = Number(process.argv[3]);
  if (![0,1,2,3].includes(part) || process.env.TAKT_RELEASE_RECEIPT) throw new Error('Invalid audit shard');
  const assigned = browserJobs.filter(job => !isTimingAudit(job)).filter((_, index) => index % 4 === part);
  await runReleaseAudits(root, assigned);
  process.exit(0);
}

// Do not spend a full gate on a receipt we already know we cannot issue.
// The ordinary local check without a receipt still works on edited sources.
function cleanReleaseCommit(optional = false) {
  const git = (args) => spawnSync('git', args, {cwd: root, encoding: 'utf8'});
  const status = git(['status', '--porcelain', '--untracked-files=all']);
  if (status.error || status.status !== 0 || !isReleaseTreeClean(status.stdout)) {
    if (optional) return null;
    throw new Error('Release receipt requires a clean tracked working tree and no untracked release inputs.');
  }
  const revision = git(['rev-parse', 'HEAD']);
  if (revision.error || revision.status !== 0 || !revision.stdout.trim()) {
    throw new Error('Could not bind release receipt to the current Git commit.');
  }
  return revision.stdout.trim();
}

// A standalone builder can reuse this run. A dirty local build still runs
// every check, without receiving proof that would cover other invocations.
const optionalReceipt = process.argv[2] === '--receipt-if-clean' && process.argv[3];
const receiptPath = optionalReceipt
  ? (cleanReleaseCommit(true) && resolve(optionalReceipt))
  : process.env.TAKT_RELEASE_RECEIPT && resolve(process.env.TAKT_RELEASE_RECEIPT);
if (receiptPath) {
  const within = relative(resolve(root, '.build-temp'), receiptPath);
  if (!within || within.startsWith('..') || isAbsolute(within)) {
    throw new Error('Release receipt must be a file inside .build-temp.');
  }
}
const receiptCommit = receiptPath ? cleanReleaseCommit() : null;
const started = performance.now();
console.log('\n== Shared stability checks ==');
const common = spawnSync(process.execPath, [resolve(root, 'scripts', 'check-stability.mjs'), '--native'], {
  cwd: root, env: process.env, stdio: 'inherit', windowsHide: true,
  // The shared gate must outlive the 30-minute client suite on macOS.
  timeout: (process.platform === 'darwin' ? 40 : 15) * 60 * 1000, killSignal: 'SIGKILL',
});
if (common.error || common.status !== 0) {
  throw common.error || new Error('Release gate stopped at shared stability checks.');
}

const nativeStart = performance.now();
console.log('\n== Native Rust regressions ==');
const nativeArgs = [
  'test', '--manifest-path', resolve(root, 'src-tauri', 'Cargo.toml'), '--locked', '-q', '--', '--test-threads=1',
];
const nativeOptions = {
  cwd: root,
  env: { ...process.env, RUST_TEST_THREADS: '1' },
  stdio: 'inherit',
};
// Host cargo test does not load Tauri's Android overlay automatically.
if (process.env.TAKT_NATIVE_ASSET_PROFILE === 'android') {
  nativeOptions.env.TAURI_CONFIG = readFileSync(resolve(root, 'src-tauri/tauri.android.conf.json'), 'utf8');
}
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
console.log('Native tests passed in ' + Math.round((performance.now() - nativeStart) / 1000) + 's.');
if (receiptCommit && cleanReleaseCommit() !== receiptCommit) throw new Error('Release commit changed before browser checks.');
const browserStart = performance.now();
// Only these workflows require all four successful shards for this exact
// checkout. Local releases can resume an interrupted queue on the same clean commit.
const verifiedFunctional = process.env.GITHUB_ACTIONS === 'true'
  && ['Meguneri/TAKT/.github/workflows/build-macos.yml@refs/heads/development',
      'Meguneri/TAKT/.github/workflows/build-android.yml@refs/heads/ci/android-194'].includes(process.env.GITHUB_WORKFLOW_REF)
  && process.env.TAKT_FUNCTIONAL_SHA && process.env.TAKT_FUNCTIONAL_SHA === process.env.GITHUB_SHA
  && process.env.TAKT_FUNCTIONAL_SHA === cleanReleaseCommit(true);
await runReleaseAudits(root, verifiedFunctional ? browserJobs.filter(isTimingAudit) : browserJobs, receiptCommit);
console.log('Browser audits passed in ' + Math.round((performance.now() - browserStart) / 1000) + 's.');

if (receiptPath) {
  if (cleanReleaseCommit() !== receiptCommit) throw new Error('Release commit changed during checks.');
  const version = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).version;
  mkdirSync(dirname(receiptPath), { recursive: true });
  writeFileSync(receiptPath, `${JSON.stringify({
    schema: 1,
    commit: receiptCommit,
    version,
    nativeTests: true,
    passedAt: new Date().toISOString(),
  })}\n`, { encoding: 'utf8', mode: 0o600 });
  console.log(`Release receipt: ${receiptPath}`);
}
console.log('\nRelease gate passed in ' + Math.round((performance.now() - started) / 1000) + 's.');
