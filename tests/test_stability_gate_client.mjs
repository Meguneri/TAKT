import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('the shared stability gate covers server, browser, worker and relay regressions', () => {
  const gate = read('../scripts/check-stability.mjs');
  const packageJson = JSON.parse(read('../package.json'));
  assert.equal(packageJson.scripts['test:stability'], 'node scripts/check-stability.mjs');
  assert.match(gate, /test_\.\*client/);
  assert.match(gate, /tests\/test_worker\.mjs/);
  assert.match(gate, /tests\/test_performance_worker\.mjs/);
  assert.match(gate, /tests\/test_private_relay\.mjs/);
  assert.match(gate, /scripts\/build\.mjs/);
  assert.match(gate, /-m['"],\s*['"]pytest/);
  assert.match(gate, /diff['"],\s*['"]--check/);
});

test('server regressions use a per-run temp directory inside the workspace', () => {
  const gate = read('../scripts/check-stability.mjs');
  assert.match(gate, /\.test-tmp/);
  assert.match(gate, /process\.pid/);
  assert.match(gate, /--basetemp/);
});

test('P0 avatar gates bind every rendered image to its direct-chat peer', () => {
  const installed = read('../scripts/check-installed-windows.mjs');
  const audit = read('../scripts/audit-performance.mjs');
  assert.match(installed, /chat\.peer_user_id/);
  assert.match(installed, /avatarExpectedUserId/);
  assert.match(installed, /avatarUserId/);
  assert.match(installed, /peerAvatarsPassed/);
  assert.match(installed, /waitForAvatar/);
  assert.match(installed, /surface: 'chat-header'/);
  assert.match(installed, /surface: 'peer-profile'/);
  assert.match(installed, /failedConversationSurfaces/);
  assert.match(installed, /TAKT_EXPECT_UPDATE_FROM/);
  assert.match(installed, /api\/app-updates\/desktop\/windows\/x86_64/);
  assert.match(installed, /androidUpdate\?\.sha256/);
  assert.doesNotMatch(installed, /querySelectorAll\('\[data-avatar-value\*=/);
  for (const surface of ['chat-list', 'chat-header', 'peer-message', 'peer-profile']) {
    assert.match(audit, new RegExp(`\\$\\{name\\}:${surface}`));
  }
  assert.match(audit, /diagnostic\.status,200/);
  assert.match(audit, /diagnostic\.decoded,true/);
  assert.match(audit, /diagnostic\.visible,true/);
});

test('native cache cleanup removes test and release scratch space but preserves app artifacts', () => {
  for (const path of [
    '../scripts/clean-native-build-caches.ps1',
    '../scripts/clean-native-build-caches.sh',
  ]) {
    const cleanup = read(path);
    assert.match(cleanup, /\.pytest_cache/);
    assert.match(cleanup, /\.test-tmp/);
    assert.match(cleanup, /\.build-temp/);
    assert.doesNotMatch(cleanup, /['"]artifacts[\\/]apps['"]/);
  }
});

test('every supported release wrapper runs the shared gate and native tests', () => {
  for (const path of [
    '../scripts/build-windows.ps1',
    '../scripts/build-android-arm64.ps1',
    '../scripts/build-android-release.ps1',
    '../scripts/build-macos.sh',
  ]) {
    const script = read(path);
    assert.match(script, /check-stability\.mjs/, `${path} must run the shared stability gate`);
    assert.match(script, /cargo(?:Path|Command|_bin|)\b[\s\S]*?test[\s\S]*?Cargo\.toml[\s\S]*?(?:--locked|-q)/, `${path} must run native tests`);
  }
});

test('desktop release wrappers require signed updater artifacts', () => {
  const windows = read('../scripts/build-windows.ps1');
  const macos = read('../scripts/build-macos.sh');
  const rust = read('../src-tauri/src/lib.rs');
  const buildRs = read('../src-tauri/build.rs');
  const config = JSON.parse(read('../src-tauri/tauri.conf.json'));
  assert.equal(config.bundle.createUpdaterArtifacts, true);
  assert.equal(config.plugins.updater.pubkey, '');
  assert.equal(config.plugins.updater.windows.installMode, 'passive');
  assert.match(rust, /option_env!\("TAKT_UPDATER_PUBLIC_KEY"\)/);
  assert.match(buildRs, /release desktop builds require TAKT_UPDATER_PUBLIC_KEY/);
  assert.match(buildRs, /Base64-encoded Minisign public key/);
  assert.match(windows, /TAURI_SIGNING_PRIVATE_KEY/);
  assert.match(windows, /TAKT_UPDATER_PUBLIC_KEY/);
  assert.match(windows, /installerSignaturePath\s*=\s*"\$installerPath\.sig"/);
  assert.match(macos, /TAURI_SIGNING_PRIVATE_KEY/);
  assert.match(macos, /TAKT_UPDATER_PUBLIC_KEY/);
  assert.match(macos, /updater_signature_path="\$updater_path\.sig"/);
});

test('desktop release wrappers pass the updater public key to the Tauri bundler', () => {
  const windows = read('../scripts/build-windows.ps1');
  const macos = read('../scripts/build-macos.sh');
  for (const [path, script] of [
    ['build-windows.ps1', windows],
    ['build-macos.sh', macos],
  ]) {
    assert.match(script, /plugins[\s\S]*updater[\s\S]*pubkey/, `${path} must create a bundler config overlay`);
    assert.match(script, /tauri build[\s\S]*--config/, `${path} must pass that overlay to Tauri`);
  }
});

test('legacy macOS fallback never offers the Windows installer', () => {
  const client = read('../static/js/messenger.js');
  assert.match(client, /const packagedMac = packagedDesktop/);
  assert.match(client, /if \(packagedMac\) \{[\s\S]*?status: 'manual'[\s\S]*?return;[\s\S]*?\/api\/app-updates\/windows/);
});

test('package publisher verifies hashes and stages files inside the persistent container volume', () => {
  const publish = read('../scripts/publish-app-updates.ps1');
  assert.match(publish, /Get-FileHash[\s\S]*SHA256/);
  assert.match(publish, /FromBase64String/);
  assert.match(publish, /docker cp/);
  assert.match(publish, /\.uploading/);
  assert.match(publish, /mv -f/);
  assert.match(publish, /docker exec[\s\S]*sha256sum/);
});
