import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('spoiler height and reveal are measured on the clicked message even if delivery replaced the row', async () => {
  const source = read('../scripts/audit-performance.mjs');
  const {observeSpoilerClick} = await import('../scripts/audit-layout-settled.mjs');
  assert.match(source, /recoveryPage\.evaluate\(observeSpoilerClick,spoilerId\)/);
  let capture, onClick;
  const window = {addEventListener(type, listener, options) {
    assert.equal(type, 'click');
    assert.ok(options.capture && options.once);
    capture = listener;
  }};
  observeSpoilerClick('678', window);
  // The element did not exist when the probe was installed.
  let hidden = true;
  const button = {
    closest: () => ({dataset:{messageId:'678'}}),
    parentElement: {
      getBoundingClientRect: () => ({height:hidden ? 128 : 132}),
      classList: {contains: name => hidden ? name === 'is-spoiler' : name === 'is-spoiler-revealing'},
      querySelector: () => ({disabled:hidden}),
    },
    addEventListener: (type, handler) => { assert.equal(type, 'click'); onClick = handler; },
  };
  capture({target:{closest: () => button}});
  hidden = false;
  onClick();
  assert.equal(window.auditSpoilerReveal.height, 128);
  assert.equal(window.auditSpoilerReveal.revealed, true);
  assert.match(source, /Math\.abs\(.*-concealed\.height\)<1/);
});

test('the shared stability gate covers server, browser, worker and relay regressions', () => {
  const gate = read('../scripts/check-stability.mjs');
  const packageJson = JSON.parse(read('../package.json'));
  assert.equal(packageJson.scripts['test:stability'], 'node scripts/check-stability.mjs');
  assert.match(read('../scripts/check-client-regressions.mjs'), /test_\.\*client/);
  assert.match(gate, /check-client-regressions\.mjs/);
  assert.match(gate, /tests\/test_worker\.mjs/);
  assert.match(gate, /tests\/test_performance_worker\.mjs/);
  assert.match(gate, /tests\/test_private_relay\.mjs/);
  assert.match(gate, /import\('\.\/build\.mjs'\)/);
  assert.match(gate, /-m['"],\s*['"]pytest/);
  assert.match(gate, /diff['"],\s*['"]--check/);
});

test('server regressions use a per-run temp directory inside the workspace', () => {
  const gate = read('../scripts/check-stability.mjs');
  assert.match(gate, /\.test-tmp/);
  assert.match(gate, /process\.pid/);
  assert.match(gate, /--basetemp/);
  assert.match(gate, /-p['"],\s*['"]no:cacheprovider/);
  assert.match(gate, /mkdtempSync/);
  assert.doesNotMatch(gate, /rmSync\(serverBaseTemp/);
  assert.match(gate, /Server test artifacts retained/);
});

test('the gate rejects release metadata drift before expensive test and native build work', () => {
  const gate = read('../scripts/check-stability.mjs');
  const metadata = read('../scripts/release-version.mjs');
  assert.match(gate, /assertReleaseMetadata\(\)/);
  assert.match(metadata, /packageJson\.version/);
  assert.match(metadata, /package-lock\.json/);
  assert.match(metadata, /tauriConfig\.version/);
  assert.match(metadata, /Cargo\.toml/);
  assert.match(metadata, /Cargo\.lock/);
  assert.match(metadata, /Release metadata versions differ/);
  assert.ok(gate.indexOf('assertReleaseMetadata()') < gate.indexOf("import('./build.mjs')"));
});

test('browser audits cover 200 percent text and repeated-navigation resource growth', () => {
  const responsive = read('../scripts/audit-responsive.mjs');
  const performance = read('../scripts/audit-performance.mjs');
  assert.match(responsive, /report\.textScale/);
  assert.match(responsive, /applyAuditTextScale\(2\)/);
  assert.match(responsive, /text-scale-200/);
  assert.match(responsive, /'textScale'/);
  assert.match(responsive, /unlabelledControls/);
  assert.match(responsive, /positiveTabIndex/);
  assert.match(responsive, /accessibleName/);
  assert.match(responsive, /stableGeometry/);
  assert.match(responsive, /themeGeometry/);
  assert.match(performance, /Memory\.getDOMCounters/);
  assert.match(performance, /HeapProfiler\.collectGarbage/);
  assert.match(performance, /result\.soak/);
  assert.match(performance, /soak\.after\.nodes<=soak\.before\.nodes\+500/);
  assert.match(performance, /viewerNavigationButton/);
  assert.match(performance, /viewer-next[\s\S]*viewer-previous/);
  assert.doesNotMatch(performance, /locator\('\[data-action="viewer-next"\]'\)\.click\(\)/);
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
  assert.match(installed, /appReadyDeadline/);
  assert.match(installed, /document\.querySelector\('#messenger-app'\)/);
  assert.match(installed, /Session not restored after app readiness/);
  assert.match(installed, /visibleNodes\.length > 0/);
  assert.doesNotMatch(installed, /querySelectorAll\('\[data-avatar-value\*=/);
  for (const surface of ['chat-list', 'chat-header', 'peer-message', 'peer-profile']) {
    assert.match(audit, new RegExp(`\\$\\{name\\}:${surface}`));
  }
  assert.match(audit, /diagnostic\.status,200/);
  assert.match(audit, /diagnostic\.decoded,true/);
  assert.match(audit, /diagnostic\.visible,true/);
  assert.match(audit, /const senderPage=await senderContext\.newPage\(\)/);
  assert.match(audit, /replaceEditorText\(page,page\.locator\('\[data-message-input\]'\),crossClientBody\)/);
  assert.match(audit, /page\.keyboard\.press\('ControlOrMeta\+A'\)/);
  assert.match(audit, /page\.keyboard\.insertText\(text\)/);
  assert.match(audit, /senderPage\.waitForFunction/);
  assert.match(audit, /result\.crossClientText=true/);
  assert.match(audit, /result\.crossClientAlbum=true/);
  assert.match(audit, /previousIds,\{timeout:90000\}/);
  assert.match(audit, /albumId,\{timeout:90000\}/);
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
    assert.match(cleanup, /\.audit-playwright/);
    if (path.endsWith('.ps1')) {
      assert.match(cleanup, /Remove-CacheDirectory/);
      assert.match(cleanup, /FullName\.Length[\s\S]*Descending/);
    }
    assert.doesNotMatch(cleanup, /node_modules/);
    assert.doesNotMatch(cleanup, /artifacts[\\/]toolchains/);
    assert.doesNotMatch(cleanup, /['"]\.tools['"]/);
    assert.doesNotMatch(cleanup, /['"]artifacts[\\/]apps['"]/);
  }
});

test('every supported release wrapper runs the shared gate and native tests', () => {
  for (const path of [
    '../scripts/build-windows.ps1',
    '../scripts/build-android-arm64.ps1',
    '../scripts/build-android-release.ps1',
    '../scripts/build-android-release.sh',
    '../scripts/build-macos.sh',
  ]) {
    const script = read(path);
    const gate = script.includes('Initialize-TaktReleaseGate') ? read('../scripts/native-release.ps1') : script;
    assert.match(gate, /check-release\.mjs/, `${path} must run the browser-backed release gate`);
    if (path.endsWith('build-macos.sh') || path.endsWith('build-android-release.sh')) {
      const gate = read('../scripts/check-release.mjs');
      assert.match(gate, /nativeArgs\s*=\s*\[\s*'test'[\s\S]*?Cargo\.toml[\s\S]*?'--locked'[\s\S]*?'--test-threads=1'/);
      assert.match(gate, /spawnSync\('cargo', nativeArgs/);
    } else {
      assert.match(script, /cargo(?:Path|Command|_bin|)\b[\s\S]*?test[\s\S]*?Cargo\.toml[\s\S]*?(?:--locked|-q)/, `${path} must run native tests`);
      assert.match(script, /--test-threads=1/, `${path} must serialize loopback native tests`);
    }
    assert.match(script, /RUST_TEST_THREADS/, `${path} must enforce serialized native tests through the harness environment`);
  }
});

test('browser release audits retry once from a fresh fixture without weakening deterministic checks', () => {
  const gate = read('../scripts/check-release.mjs');
  const queue = read('../scripts/release-audit-queue.mjs');
  for (const flag of ['TAKT_AUDIT_AVATARS_ONLY', 'TAKT_AUDIT_CONTROLS_ONLY']) {
    const reset = gate.indexOf('delete process.env.' + flag);
    assert.ok(reset >= 0 && reset < gate.indexOf('await runReleaseAudits('), 'local probes cannot narrow a release: ' + flag);
  }
  assert.match(queue, /for\s*\(let attempt\s*=\s*1;\s*attempt\s*<=\s*attempts;\s*attempt\+\+\)/);
  assert.match(queue, /Retrying .* from a fresh fixture/);
  assert.match(gate, /check-stability\.mjs.*--native/);
  for (const script of [
    'audit-sync.mjs',
    'audit-performance.mjs',
    'audit-responsive-release.mjs',
    'audit-typing.mjs',
    'audit-motion.mjs',
    'audit-connection.mjs',
    'audit-swipe-reopen.mjs',
    'audit-toasts.mjs',
  ]) {
    assert.match(gate, new RegExp(`${script.replace('.', '\\.')}[^\\n]+attempts: 2`));
  }
});

test('release runs fresh client regressions exactly once before preparing the native interface', () => {
  const release = read('../scripts/check-release.mjs');
  const gate = read('../scripts/check-stability.mjs');
  const build = read('../scripts/build-native-client.mjs');
  assert.doesNotMatch(release, /build-native-client\.mjs|check-client-regressions\.mjs/);
  assert.match(gate, /delete process\.env\.TAKT_VERIFIED_RELEASE_RECEIPT/);
  assert.match(gate, /--native[\s\S]*?\? import\('\.\/build-native-client\.mjs'\)[\s\S]*?: import\('\.\/check-client-regressions\.mjs'\)/);
  assert.match(build, /await verifyMessengerStyles\(\);[\s\S]+await import\('\.\/check-client-regressions\.mjs'\);[\s\S]+await nativeClientScripts/);
  assert.equal((build.match(/check-client-regressions\.mjs/g) || []).length, 1);
  assert.doesNotMatch(read('../scripts/check-client-regressions.mjs'), /process\.exit\(/, 'await the server process on failure');
});

test('host Rust tests use the prepared Android frontend in a clean checkout', () => {
  const gate = read('../scripts/check-release.mjs');
  assert.match(read('../scripts/build-android-release.sh'), /export TAKT_NATIVE_ASSET_PROFILE=android/);
  assert.match(gate, /TAKT_NATIVE_ASSET_PROFILE === 'android'[\s\S]*nativeOptions.env.TAURI_CONFIG[\s\S]*tauri\.android\.conf\.json[\s\S]*spawnSync\('cargo'/);
  assert.equal(JSON.parse(read('../src-tauri/tauri.android.conf.json')).build.frontendDist, '../native-client-dist-android');
});

test('the release receipt certifies serialized native regressions before protected signing', () => {
  const gate = read('../scripts/check-release.mjs');
  const android = read('../scripts/build-android-release.ps1');
  const windows = read('../scripts/build-windows.ps1');
  assert.match(gate, /check-stability\.mjs.*--native[\s\S]*?Native Rust regressions/);
  assert.match(gate, /Native Rust regressions/);
  assert.match(gate, /spawnSync\('cargo', nativeArgs, nativeOptions\)/);
  assert.match(gate, /native\.error\?\.code === 'ENOENT'[\s\S]*?spawnSync\('rustup', \['which', 'cargo'\]/);
  assert.match(gate, /spawnSync\(cargoPath, nativeArgs,[\s\S]*?PATH: `\$\{dirname\(cargoPath\)\}\$\{delimiter\}/);
  assert.match(gate, /'--test-threads=1'/);
  assert.match(gate, /nativeTests: true/);
  for (const wrapper of [android, windows]) {
    assert.match(wrapper, /Initialize-TaktReleaseGate/);
    assert.match(read('../scripts/native-release.ps1'), /receipt\.nativeTests -ne \$true/);
    assert.match(wrapper, /validatedReleaseReceipt/);
  }
  assert.match(android, /if \(-not \$validatedReleaseReceipt\)[\s\S]*?\$cargo test/);
  assert.match(windows, /if \(\$validatedReleaseReceipt\) \{ '' \} else/);
});

test('the production gevent runtime probe runs only on its Linux deployment platform', () => {
  const realtime = read('../tests/test_realtime.py');
  assert.match(realtime, /sys\.platform != 'linux'/);
  assert.match(realtime, /find_spec\('gevent'\)/);
});

test('successful native builders preserve compilation caches after copying app artifacts', () => {
  for (const path of [
    '../scripts/build-windows.ps1',
    '../scripts/build-android-arm64.ps1',
    '../scripts/build-android-release.ps1',
  ]) {
    const script = read(path);
    assert.match(script, /artifacts[\\/]apps[\s\S]*Preserved[\s\S]*compilation cache/i, `${path} must preserve compilation caches`);
    assert.doesNotMatch(script, /clean-native-build-caches\.ps1/);
  }
  const macos = read('../scripts/build-macos.sh');
  assert.match(macos, /artifacts\/apps[\s\S]*Preserved Cargo and native compilation caches/);
  assert.doesNotMatch(macos, /clean-native-build-caches\.sh/);
});

test('manual cleanup can preserve a shared release receipt without being run by Windows packaging', () => {
  const cleanup = read('../scripts/clean-native-build-caches.ps1');
  const windows = read('../scripts/build-windows.ps1');
  assert.match(cleanup, /PreserveReleaseGateReceipt/);
  assert.match(cleanup, /Skipping shared release receipt directory/);
  assert.doesNotMatch(windows, /clean-native-build-caches\.ps1/);
});

test('Android production builds reuse a persistent dependency cache outside the repository', () => {
  const android = read('../scripts/build-android-release.ps1');
  assert.match(android, /\$env:TAKT_ANDROID_KEYSTORE_PATH = \$keyStorePath/);
  assert.match(android, /\$env:TAKT_ANDROID_KEY_ALIAS = \$alias/);
  assert.match(android, /Remove-Item Env:TAKT_ANDROID_KEYSTORE_PATH/);
  assert.match(android, /Remove-Item Env:TAKT_ANDROID_KEY_ALIAS/);
  assert.match(android, /app-universal-release\.apk/);
  assert.doesNotMatch(android, /app-universal-release-unsigned\.apk/);
  assert.match(android, /zipalign\.exe'\) -c -p 4 \$signedApk/);
  assert.doesNotMatch(android, /apksigner\.bat'\) sign/);
  assert.ok(android.indexOf('& $cargo test') < android.lastIndexOf('Initialize-AndroidCargoCache'),
    'unreceipted host loopback tests must run before switching to the hardened LocalAppData Android target');
  assert.match(android, /LOCALAPPDATA[\s\S]*Takt\\build-cache[\s\S]*android-cargo-target/);
  assert.match(android, /ReparsePoint/);
  assert.match(android, /CARGO_TARGET_DIR = \$androidCargoCache/);
  assert.match(android, /Preserved[\s\S]*Android compilation cache/);
  assert.doesNotMatch(android, /Remove-Item -LiteralPath \$androidCargoCache/);
  assert.doesNotMatch(android, /clean-native-build-caches\.ps1/);
});

test('the release gate cannot package an app without the P0 browser audit', () => {
  const gate = read('../scripts/check-release.mjs');
  const packageJson = JSON.parse(read('../package.json'));
  assert.equal(packageJson.scripts['test:release'], 'node scripts/check-release.mjs');
  assert.equal(packageJson.devDependencies['playwright-core'], '1.55.0');
  assert.match(gate, /check-stability\.mjs/);
  assert.match(gate, /audit-performance\.mjs/);
  assert.match(gate, /audit-responsive-release\.mjs/);
  assert.match(gate, /audit-motion\.mjs/);
  assert.match(gate, /TAKT_RELEASE_SKIP_BROWSER_GATE/);
  assert.match(gate, /cannot be skipped/i);
  assert.doesNotMatch(gate, /process\.env\.TAKT_RELEASE_SKIP_BROWSER_GATE\s*===\s*['"]1['"][\s\S]*?return/);
});

test('Windows notification browser audit uses Windows identity on macOS hosts', () => {
  const audit = read('../scripts/audit-toasts.mjs');
  assert.match(audit, /nativeContext = await browser\.newContext\([\s\S]*userAgent: 'Mozilla\/5\.0 \(Windows NT 10\.0/);
  assert.match(audit, /assert\.equal\(await page\.evaluate\(\(\) => \/Macintosh\|Mac OS X\/i\.test\(navigator\.userAgent\)\), false\)/);
});

test('native privilege split accepts only a fresh receipt for the exact clean commit', () => {
  const gate = read('../scripts/check-release.mjs');
  const android = read('../scripts/build-android-release.ps1');
  const windows = read('../scripts/build-windows.ps1');
  assert.match(gate, /TAKT_RELEASE_RECEIPT/);
  assert.match(gate, /\.build-temp/);
  assert.match(gate, /--porcelain/);
  assert.match(gate, /git[\s\S]*rev-parse[\s\S]*HEAD/);
  assert.match(gate, /cleanReleaseCommit\(\) : null;[\s\S]*check-stability\.mjs/);
  assert.match(gate, /await runReleaseAudits[\s\S]*cleanReleaseCommit\(\) !== receiptCommit[\s\S]*writeFileSync\(receiptPath/);
  const shared = read('../scripts/native-release.ps1');
  assert.match(shared, /receipt\.commit/);
  assert.match(shared, /receipt\.version/);
  assert.match(shared, /TotalMinutes -gt 60/);
  assert.match(shared, /--porcelain/);
  assert.match(shared, /check-release\.mjs/);
  assert.doesNotMatch(shared, /SkipReleaseChecks|TAKT_RELEASE_SKIP_BROWSER_GATE/);
  for (const wrapper of [android, windows]) {
    assert.match(wrapper, /Initialize-TaktReleaseGate .* -ReleaseGateReceipt \$ReleaseGateReceipt/);
    assert.doesNotMatch(wrapper, /SkipReleaseChecks|TAKT_RELEASE_SKIP_BROWSER_GATE/);
  }
});

test('the release responsive audit owns and always stops its isolated server', () => {
  const runner = read('../scripts/audit-responsive-release.mjs');
  assert.match(runner, /seed-performance\.py/);
  assert.match(runner, /run-audit-server\.py/);
  assert.match(runner, /TAKT_AUDIT_URL/);
  assert.match(runner, /audit-responsive\.mjs/);
  assert.match(runner, /finally[\s\S]*server\.stdin\.end/);
});

test('responsive audit prints actionable findings before failing', () => {
  const audit = read('../scripts/audit-responsive.mjs');
  assert.match(audit, /Responsive audit findings:/);
  assert.match(audit, /JSON\.stringify\(report\.findings, null, 2\)/);
});

test('motion audit allows the chosen in-flow status line but no shifts during a long outage', () => {
  const audit = read('../scripts/audit-motion.mjs');
  assert.match(audit, /geometryDelta\(offlineGeometry, await geometry\(\)\) <= 0\.5/);
  assert.match(audit, /The connection status must stay a full-width line/);
  assert.doesNotMatch(audit, /deepEqual\(await geometry\(\), baseline/);
});

test('swipe audit cancels queued end restoration before testing jump-to-bottom', () => {
  const audit = read('../scripts/audit-swipe-reopen.mjs');
  assert.match(audit, /new WheelEvent\('wheel', \{ deltaY: -120, bubbles: true \}\)/);
  assert.match(audit, /jumpBottom\.waitFor\(\{state:'visible'\}\)[\s\S]*?jumpBottom\.tap\(\)/);
});

test('Android receipt timestamps survive both Windows PowerShell and PowerShell 7 JSON types', () => {
  const build = read('../scripts/native-release.ps1');
  assert.match(build, /\$passedAtValue -is \[DateTimeOffset\]/);
  assert.match(build, /\$passedAtValue -is \[DateTime\]/);
  assert.match(build, /DateTimeStyles\]::RoundtripKind/);
});

test('macOS packages survive exhausted Actions artifact storage', () => {
  const workflow = read('../.github/workflows/build-macos.yml');
  assert.match(workflow, /permissions:\s*\n\s*contents: write/);
  assert.match(workflow, /continue-on-error: true[\s\S]*actions\/upload-artifact@[0-9a-f]{40} # v4/);
  assert.match(workflow, /if: steps\.upload-artifact\.outcome == 'failure'/);
  assert.match(workflow, /Takt-\*-macos-arm64\.app\.tar\.gz/);
  assert.match(workflow, /gh release create "\$RELEASE_TAG" --draft/);
});

test('typing audit observes synthetic group state before background refresh can replace it', () => {
  const audit = read('../scripts/audit-typing.mjs');
  assert.match(audit, /const groupTyping=await page\.evaluate\(\(\)=>\{\s*window\.__typingAudit\.type\(true\);[\s\S]*status:document\.querySelector\('\.chat-person span'\)\.textContent/);
  assert.doesNotMatch(audit, /window\.__typingAudit\.type\(true\)\);\s*await page\.waitForTimeout/);
});

test('the physical Android matrix uses a read-only shareable default and isolates the explicit display exercise', () => {
  const matrix = read('../scripts/check-android-device-matrix.ps1');
  const evidence = read('../scripts/android-device-evidence.ps1');
  assert.match(matrix, /if \(-not \$PrivateInventory -and -not \$ExerciseDisplay\)[\s\S]*?New-AndroidEvidence[\s\S]*?return\s*\}/);
  assert.doesNotMatch(evidence, /settings',\s*'put|force-idle|force-stop|logcat|screencap|fingerprint|serial\s*=|dumpsys',\s*'notification'/i);
  assert.match(evidence, /appCpuPercent[\s\S]+deepIdle/);
  assert.match(evidence, /operatorChecks = Read-OperatorChecks/);
  assert.match(evidence, /dischargeMilliAh/);
  assert.match(matrix, /adb(?:\.exe)?['"]?\s+devices\s+-l/i);
  assert.match(matrix, /@\('dumpsys', 'input_method'\)/i);
  assert.match(matrix, /@\('dumpsys', 'media\.camera'\)/i);
  assert.match(matrix, /@\('dumpsys', 'bluetooth_manager'\)/i);
  assert.match(matrix, /Read-Setting 'system' 'font_scale'/i);
  assert.match(matrix, /@\('df', '\/data'\)/i);
  assert.match(matrix, /finally[\s\S]*@\('settings', 'put', 'system', 'font_scale'/i);
  assert.match(matrix, /NotRun/);
  assert.match(matrix, /report\.json/);
});

test('desktop release wrappers require signed updater artifacts', () => {
  const windows = read('../scripts/build-windows.ps1');
  const macos = read('../scripts/build-macos.sh');
  const rust = read('../src-tauri/src/lib.rs');
  const buildRs = read('../src-tauri/build.rs');
  const config = JSON.parse(read('../src-tauri/tauri.conf.json'));
  assert.equal(config.bundle.createUpdaterArtifacts, true);
  assert.equal(config.plugins.updater.pubkey, '');
  assert.equal(config.plugins.updater.windows.installMode, 'quiet');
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
    assert.match(script, /(?:tauri|\$tauriCommand|\$tauri_cli) build[\s\S]*--config/, `${path} must pass that overlay to Tauri`);
  }
});

test('legacy macOS fallback never offers the Windows installer', () => {
  const client = read('../static/js/client-platform.js');
  assert.match(client, /const packagedMac = packagedDesktop/);
  assert.match(read('../static/js/app-update-ui.js'), /if \(packagedMac\) \{[\s\S]*?status: 'manual'[\s\S]*?return;[\s\S]*?\/api\/app-updates\/windows/);
});

test('package publisher verifies hashes and stages files inside the persistent container volume', () => {
  const publish = read('../scripts/publish-app-updates.ps1');
  assert.match(publish, /Security\.Cryptography\.SHA256/);
  assert.doesNotMatch(publish, /Get-FileHash/);
  assert.match(publish, /FromBase64String/);
  assert.match(publish, /docker cp/);
  assert.match(publish, /\.uploading/);
  assert.match(publish, /mv -f/);
  assert.match(publish, /docker exec[\s\S]*sha256sum/);
});

test('Android generates embedded assets before rustc records input timestamps', () => {
  const builder = read('../src-tauri/build.rs');
  const app = read('../src-tauri/src/lib.rs');
  assert.match(read('../src-tauri/Cargo.toml'), /tauri-build = .*"codegen"/);
  assert.match(builder, /if target_os == "android"[\s\S]*?\.codegen\(tauri_build::CodegenContext::new\(\)\)/);
  assert.match(app, /#\[cfg\(target_os = "android"\)\]\s*{\s*tauri::tauri_build_context!\(\)/);
  assert.match(app, /#\[cfg\(not\(target_os = "android"\)\)\]\s*{\s*tauri::generate_context!\(\)/);
});
