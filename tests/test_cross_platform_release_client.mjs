import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { validateAndroidSigning } from '../scripts/with-android-signing.mjs';

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');
for (const shell of ['powershell.exe', 'pwsh.exe']) test(`release receipt preserves UTC in ${shell}`, {skip:process.platform !== 'win32'}, t=>{
  const program=`$ErrorActionPreference='Stop'
    . ./scripts/native-release.ps1
    [Threading.Thread]::CurrentThread.CurrentCulture = [Globalization.CultureInfo]'ru-RU'
    $original = '2026-10-07T20:14:22.789Z'
    $expected = [DateTimeOffset]::Parse($original, [Globalization.CultureInfo]::InvariantCulture)
    $jsonDate = ('{"passedAt":"' + $original + '"}' | ConvertFrom-Json).passedAt
    foreach ($value in @($original, $jsonDate, $expected, $expected.UtcDateTime)) {
      $passedAt = ConvertTo-TaktReleaseTime $value
      if ($passedAt.ToUniversalTime().Ticks -ne $expected.ToUniversalTime().Ticks) { throw 'UTC timestamp changed' }
    }
    $rejected = $false
    try { ConvertTo-TaktReleaseTime 'invalid' } catch { $rejected = $true }
    if (-not $rejected) { throw 'Invalid receipt was accepted' }`;
  const result=spawnSync(shell,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-Command',program],{encoding:'utf8',windowsHide:true,timeout:15000});
  if(result.error?.code==='ENOENT'){t.skip('PowerShell runtime is not installed');return;}
  assert.equal(result.status,0,result.stderr||String(result.error||''));
});
const firebase = Buffer.from(JSON.stringify({
  client: [{ client_info: { android_client_info: { package_name: 'chat.meguneri.takt' } } }],
})).toString('base64');
const validBundle = {
  schema: 1,
  alias: 'takt',
  password: 'release-password',
  certificateSha256: '3b1ed0c434afc0f7cdb00c2832fa3d3ef5d5408f4337e98417215aacdca158a7',
  keyStoreBase64: Buffer.from('test-pkcs12').toString('base64'),
  firebaseConfigBase64: firebase,
};

test('Mac Android bootstrap accepts only the permanent Takt package identity', () => {
  const signingBootstrap = read('../scripts/with-android-signing.mjs');
  const parsed = validateAndroidSigning(JSON.stringify(validBundle));
  assert.equal(parsed.alias, 'takt');
  assert.equal(parsed.certificateSha256, validBundle.certificateSha256.toUpperCase());
  assert.equal(parsed.keyStore.toString(), 'test-pkcs12');
  assert.throws(() => validateAndroidSigning(JSON.stringify({ ...validBundle,
    firebaseConfigBase64: Buffer.from(JSON.stringify({ client: [] })).toString('base64'),
  })), /другому Android-приложению/);
  assert.throws(() => validateAndroidSigning(JSON.stringify({ ...validBundle,
    certificateSha256: 'wrong',
  })), /метаданных/);
  assert.match(signingBootstrap, /takt_vps_codex_ed25519/);
  assert.match(signingBootstrap, /IdentitiesOnly=yes/);
});

test('synchronization audit falls back to system Python on clean build runners', () => {
  const source = read('../scripts/audit-python.mjs');
  assert.match(source, /existsSync\(virtualPython\)/);
  assert.match(source, /process\.platform === 'win32' \? 'python' : 'python3'/);
  for (const audit of ['sync', 'performance', 'responsive-release', 'typing', 'motion', 'swipe-reopen', 'toasts']) {
    assert.match(read(`../scripts/audit-${audit}.mjs`), /resolveAuditPython\(root\)/);
  }
});

test('typing release audit selects an installed browser for the host platform', () => {
  const runtime = read('../scripts/audit-python.mjs');
  const typing = read('../scripts/audit-typing.mjs');
  assert.match(runtime, /process\.platform === 'darwin'/);
  assert.match(runtime, /\/Applications\/Microsoft Edge\.app/);
  assert.match(typing, /resolveAuditBrowser\(\)/);
  assert.doesNotMatch(typing, /process\.env\.TAKT_BROWSER \|\| 'C:\/Program Files/);
});

test('performance release audit does not wait for unrelated media before checking the UI', () => {
  const source = read('../scripts/audit-performance.mjs');
  assert.doesNotMatch(source, /goto\(base,\{waitUntil:'load'/);
  assert.ok((source.match(/goto\(base,\{waitUntil:'domcontentloaded',timeout:60000\}\)/g) || []).length >= 2);
  assert.match(source, /const senderPage=await senderContext\.newPage\(\);[\s\S]*?await senderPage\.goto\(base,\{waitUntil:'domcontentloaded',timeout:60000\}\);/);
  assert.match(source, /senderPage\.evaluate\(async credentials=>/);
  assert.match(source, /await senderPage\.reload\(\{waitUntil:'domcontentloaded',timeout:60000\}\)/);
  assert.match(source, /Object\.defineProperty\(document,'hidden',\{configurable:true,get:\(\)=>window\.auditHidden\}\)/);
  assert.match(source, /--disable-renderer-backgrounding/);
  assert.match(source, /Object\.defineProperty\(document,'hasFocus',\{configurable:true,value:\(\)=>true\}\)/);
  assert.match(source, /peerBrowser=await playwright\.chromium\.launch/);
  assert.match(source, /const senderContext=await peerBrowser\.newContext/);
  assert.match(source, /await closeAuditSurface\(peerBrowser\)/);
  assert.match(source, /surface.close\(\)/);
  assert.match(source, /process.exit\(process.exitCode \|\| 0\)/);
  assert.match(source, /realtime sender did not finish booting/);
  assert.match(source, /startupErrors:\(window\.auditStartupErrors\|\|\[\]\)\.slice\(-5\)/);
  assert.ok((source.match(/await senderPage\.bringToFront\(\)/g) || []).length >= 2);
  assert.match(source, /await page\.bringToFront\(\)/);
  assert.ok(source.indexOf('const senderPage=await senderContext.newPage()') < source.indexOf('// A voice message must keep playing'));
  assert.match(source, /const app=document\.querySelector\('\.messenger-app'\)/);
  assert.match(source, /return app&&!app\.classList\.contains\('is-booting'\)/);
});

test('Mac Android release builds and verifies four signed ABIs without cache cleanup', () => {
  const builder = read('../scripts/build-android-release.sh');
  const gradle = read('../src-tauri/gen/android/app/build.gradle.kts');
  assert.match(builder, /with-android-signing\.mjs/);
  assert.match(builder, /\/opt\/homebrew\/share\/android-commandlinetools/);
  assert.match(builder, /\/usr\/libexec\/java_home -v 17/);
  assert.match(builder, /rustup which cargo/);
  assert.match(builder, /node_modules\/\.bin\/tauri/);
  assert.match(builder, /--target aarch64 armv7 i686 x86_64 --ci/);
  assert.match(builder, /apksigner verify --verbose --print-certs/);
  assert.match(builder, /TAKT_ANDROID_CERT_SHA256/);
  assert.match(builder, /Preserved Cargo, Gradle and JNI compilation caches/);
  assert.doesNotMatch(builder, /clean-native-build-caches/);
  assert.match(gradle, /TAKT_ANDROID_KEYSTORE_PATH/);
  assert.match(gradle, /signingConfig = signingConfigs\.getByName\("taktRelease"\)/);
});

test('Mac can dispatch an exact commit to a cached Windows runner without signing secrets', () => {
  const launcher = read('../scripts/build-windows-from-macos.sh');
  const workflow = read('../.github/workflows/build-windows.yml');
  const windows = read('../scripts/build-windows.ps1');
  assert.match(launcher, /git rev-parse origin\/development/);
  assert.match(launcher, /gh workflow run build-windows\.yml/);
  assert.match(launcher, /gh run watch/);
  assert.match(launcher, /release-offline\.mjs prepare/);
  assert.match(workflow, /runs-on: windows-2025/);
  assert.doesNotMatch(workflow, /TAKT_RELEASE_VPS_SSH_KEY|secrets\./);
  assert.match(workflow, /TAKT_UNSIGNED_RELEASE/);
  assert.match(workflow, /actions\/cache@[0-9a-f]{40} # v4/);
  assert.match(workflow, /python -m pip install -r requirements-dev\.txt/);
  assert.doesNotMatch(workflow, /python -m pip install -r requirements\.txt/);
  assert.doesNotMatch(workflow, /cargo install tauri-cli/);
  assert.match(workflow, /scripts\\build-windows\.ps1/);
  assert.match(windows, /node_modules\\\.bin\\tauri\.cmd/);
  assert.match(windows, /providedSigning\.Count -eq 3/);
  assert.match(windows, /Provide all three desktop updater signing variables or none/);
});

test('macOS release allows a cold browser suite inside its parent deadline', () => {
  const client = read('../scripts/check-client-regressions.mjs');
  const gate = read('../scripts/check-release.mjs');
  assert.match(client, /longSuite = process\.platform === 'darwin' \|\|/);
  assert.match(client, /longSuite \? 1800000 : 300000/);
  assert.match(client, /'--test-timeout=180000'/);
  assert.match(gate, /process\.platform === 'darwin' \? 40 : 15/);
});

test('GitHub can build a macOS arm64 package without release secrets', () => {
  const workflow = read('../.github/workflows/build-macos.yml');
  const builder = read('../scripts/build-macos.sh');
  assert.match(workflow, /runs-on: macos-15/);
  assert.doesNotMatch(workflow, /TAKT_RELEASE_VPS_SSH_KEY|secrets\./);
  assert.doesNotMatch(workflow, /ssh -T/);
  assert.match(workflow, /TAKT_UNSIGNED_RELEASE/);
  assert.match(workflow, /python -m pip install -r requirements-dev\.txt/);
  assert.match(workflow, /Takt-\*-macos-arm64\.app\.tar\.gz/);
  assert.doesNotMatch(workflow, /cargo install tauri-cli/);
  assert.match(builder, /node_modules\/\.bin\/tauri/);
  assert.match(builder, /Preserved Cargo and native compilation caches/);
  assert.doesNotMatch(builder, /clean-native-build-caches/);
});


test('release code is validated before signing access and every action is pinned', () => {
  for (const platform of ['windows', 'macos']) {
    const workflow = read(`../.github/workflows/build-${platform}.yml`);
    assert.match(workflow, /if: github.ref == 'refs\/heads\/development'/);
    assert.match(workflow, /git merge-base --is-ancestor "\$REQUESTED_SHA" HEAD/);
    assert.match(workflow, platform === 'macos' ? /needs: \[validate, browser\]/ : /needs: validate/);
    assert.doesNotMatch(workflow, /environment: release-signing|secrets\./);
    assert.match(workflow, /ref: \$\{\{ needs.validate.outputs.sha \}\}/);
    for (const [, action] of workflow.matchAll(/uses: (\S+)/g)) assert.match(action, /@[0-9a-f]{40}$/);
    assert.doesNotMatch(workflow, /--target "\$\{\{ inputs.ref/);
  }
});

test('Android review build requires development, Firebase client data and the full release gate without signing credentials', () => {
  const workflow = read('../.github/workflows/build-android.yml');
  assert.match(workflow, /commits\/development --jq .sha\)" = "\$GITHUB_SHA"/);
  assert.match(workflow, /contents: read/);
  assert.deepEqual([...workflow.matchAll(/secrets\.(\w+)/g)].map(m => m[1]), ['TAKT_ANDROID_FIREBASE_CLIENT_194']);
  assert.doesNotMatch(workflow, /KEYSTORE|KEY_PASSWORD|SSH_KEY|release-signing/);
  assert.match(workflow, /node scripts\/check-release\.mjs[\s\S]+tauri android build --apk/);
  assert.match(workflow, /arm64-v8a armeabi-v7a x86 x86_64/);
  assert.match(workflow, /app-universal-release-unsigned\.apk/);
  for (const [, action] of workflow.matchAll(/uses: (\S+)/g)) assert.match(action, /@[0-9a-f]{40}$/);
});

test('Mac packaging depends on full responsiveness checks for the same SHA and repeats both desktop layouts', () => {
  const workflow = read('../.github/workflows/build-macos.yml');
  const [validation, packaging] = workflow.split('\n  macos:\n');
  assert.match(validation, /runs-on: ubuntu-24.04[\s\S]*npm run build[\s\S]*node scripts\/audit-mobile-responsiveness.mjs[\s\S]*>> "\$GITHUB_OUTPUT"/);
  assert.match(packaging, /needs: \[validate, browser\][\s\S]*TAKT_RESPONSIVENESS_SHA: \$\{\{ needs.validate.outputs.responsiveness \}\}/);
  const audit = read('../scripts/audit-mobile-responsiveness.mjs');
  assert.match(audit, /\[1280,null\],\[1280,'macos'\]/);
  assert.match(audit, /\[390,null\]/);
  assert.match(packaging, /playwright-core install webkit/);
  assert.match(audit, /mobileVerified \? await webkit.launch/);
  assert.match(audit, /width<821 \? await context.newCDPSession/);
  assert.match(audit, /Emulation.setCPUThrottlingRate',\{rate:4\}/);
  assert.match(audit, /typing.p95<100 && typing.max<200/);
});

test('Android packaging requires the full Cosmos audit on an independent runner for this checkout', () => {
  const [cosmos, build] = read('../.github/workflows/build-android.yml').split('\n  build:\n');
  assert.match(cosmos, /node scripts\/audit-cosmos-resolution\.mjs\s+echo "sha=\$\(git rev-parse HEAD\)" >> "\$GITHUB_OUTPUT"/);
  assert.match(build, /needs: \[cosmos, browser\][\s\S]*TAKT_COSMOS_SHA: \$\{\{ needs.cosmos.outputs.sha \}\}/);
  const gate = read('../scripts/check-release.mjs');
  assert.match(gate, /cosmosCommit === process.env.GITHUB_SHA && cosmosCommit === cleanReleaseCommit\(true\)[\s\S]*else \{\s+run\(.*audit-cosmos-resolution.mjs/);
  assert.match(read('../scripts/audit-cosmos-resolution.mjs'), /assert.ok\(p95<120/);
});

test('all four independent Chromium groups gate each package at the verified SHA', () => {
  for (const [platform, dependency] of [['android','cosmos'],['macos','validate']]) {
    const workflow = read('../.github/workflows/build-' + platform + '.yml');
    assert.ok(workflow.includes('needs: [' + dependency + ', browser]'));
    assert.ok(workflow.includes('part: [0, 1, 2, 3]'));
    assert.ok(workflow.includes('node scripts/check-release.mjs --functional-shard ${{ matrix.part }}'));
    assert.ok(workflow.includes('TAKT_FUNCTIONAL_SHA: ${{ needs.' + dependency + '.outputs.sha }}'));
  }
  const check = read('../scripts/check-release.mjs');
  assert.match(check,/browserJobs.filter\(job => !isTimingAudit\(job\)\).filter\(\(_, index\) => index % 4 === part\)/);
  assert.match(check,/process.env.TAKT_FUNCTIONAL_SHA === cleanReleaseCommit\(true\)/);
  assert.match(check,/verifiedFunctional \? browserJobs.filter\(isTimingAudit\) : browserJobs/);
});

test('Android prepares the right profile once, sharing only a verified clean release run', () => {
  const builder = read('../scripts/build-android-release.sh');
  assert.match(builder, /TAKT_NATIVE_ASSET_PROFILE=android[\s\S]*check-release\.mjs --receipt-if-clean[\s\S]*TAKT_VERIFIED_RELEASE_RECEIPT[\s\S]*tauri" android build/);
  assert.doesNotMatch(builder, /cargo test/);
  assert.match(builder, /CARGO_TARGET_DIR must be outside/);
  assert.match(builder, /cmp -s/);
  assert.match(builder, /zipalign.*-c -P 16/);
  assert.match(read('../src-tauri/gen/android/gradle.properties'),/^org.gradle.caching=true$/m);
});

test('macOS preflights media tools before tests and allows a two-file VPS build', () => {
  const builder = read('../scripts/build-macos.sh');
  assert.match(builder,/command -v ffmpeg[\s\S]*check-release\.mjs/);
  assert.match(builder,/TAKT_MACOS_APP_ZIP:-\$\{TAKT_UNSIGNED_RELEASE:-0\}/);
  assert.match(builder,/codesign --verify --deep --strict/);
  assert.match(builder,/hdiutil verify/);
});
