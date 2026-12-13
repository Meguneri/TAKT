import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {assetFingerprint, reusableOutput, saveOutput} from '../scripts/native-asset-cache.mjs';

test('a native cache hit requires identical inputs, profile, and every output byte', () => {
  const parent = resolve('.test-tmp');
  mkdirSync(parent, {recursive: true});
  const root = mkdtempSync(join(parent, 'native-assets-'));
  const file = (path, bytes) => {
    mkdirSync(resolve(root, path, '..'), {recursive: true});
    writeFileSync(resolve(root, path), bytes);
  };
  file('source/a.js', 'abc');
  file('source/nested/b.js', 'xyz');
  file('version', '0.8.188');
  file('lock', 'dependency A');
  file('dist/index.html', 'native');
  const output = join(root, 'dist');
  const manifest = join(root, 'manifest.json');
  const inputs = (profile = 'android') => assetFingerprint(root, ['source', 'version', 'lock'], profile);
  const hit = () => reusableOutput(output, manifest, inputs());
  assert.equal(hit(), false);
  saveOutput(output, manifest, inputs());
  assert.equal(hit(), true);
  assert.equal(reusableOutput(output, manifest, inputs('desktop')), false);
  for (const [path, restored] of [['source/nested/b.js','xyz'], ['version','0.8.188'],
    ['lock','dependency A'], ['dist/index.html','native']]) {
    file(path, 'X' + restored.slice(1));
    assert.equal(hit(), false, path);
    file(path, restored);
    assert.equal(hit(), true);
  }
  file('dist/extra.js', 'stale');
  assert.equal(hit(), false);
  renameSync(join(root, 'dist/extra.js'), join(root, 'source/new.js'));
  assert.equal(hit(), false);
  saveOutput(output, manifest, inputs());
  renameSync(join(root, 'dist/index.html'), join(root, 'removed.html'));
  assert.equal(hit(), false);
  file('manifest.json', '{');
  assert.equal(hit(), false);
});

test('Android and desktop use separate Tauri assets and verify before reuse', () => {
  const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
  const desktop = JSON.parse(read('src-tauri/tauri.conf.json')).build;
  const android = JSON.parse(read('src-tauri/tauri.android.conf.json')).build;
  assert.equal(desktop.frontendDist, '../native-client-dist');
  assert.equal(android.frontendDist, '../native-client-dist-android');
  assert.equal(android.beforeBuildCommand, desktop.beforeBuildCommand + ' --android');
  assert.match(read('scripts/build-native-client.mjs'), /await import\('\.\/check-client-regressions.mjs'\)[\s\S]*if \(!reusableOutput/);
  assert.match(read('scripts/build-android-release.ps1'), /build-native-client\.mjs'\) --android/);
});

test('standalone packaging shares its own successful gate only on unchanged sources', () => {
  const read = name => readFileSync(new URL('../scripts/' + name, import.meta.url), 'utf8');
  for (const file of ['build-android-release.ps1', 'build-windows.ps1']) {
    const source = read(file);
    assert.match(source, /native-release\.ps1'[\s\S]*\$validatedReleaseReceipt = Initialize-TaktReleaseGate[\s\S]*-ReleaseGateReceipt \$ReleaseGateReceipt/);
    assert.match(source, /Get-TaktSha256/);
  }
  const shared = read('native-release.ps1');
  assert.match(shared, /if \(-not \$ReleaseGateReceipt\)[\s\S]*check-release\.mjs'\) --receipt-if-clean \$candidate/);
  assert.match(shared, /Test-Path -LiteralPath \$candidate[\s\S]*\$ReleaseGateReceipt = \$candidate[\s\S]*\$receipt\.nativeTests -ne \$true/);
  assert.match(read('check-release.mjs'), /--receipt-if-clean[\s\S]*isReleaseTreeClean|isReleaseTreeClean[\s\S]*--receipt-if-clean/);
  assert.match(read('check-client-regressions.mjs'), /else if \(process\.env\.TAKT_VERIFIED_RELEASE_RECEIPT\)[\s\S]*throw/);
});

test('Android symlink fallback requires a completed release and verified APK and AAB libraries', () => {
  const source = readFileSync(new URL('../scripts/build-android-release.ps1', import.meta.url), 'utf8');
  assert.match(source, /Finished.*release.*profile/);
  assert.match(source, /Failed to create a symbolic link from .*\$rustTarget.*\$abi.*libtakt_lib[\s\S]*Creation symbolic link is not allowed/);
  assert.match(source, /aapt\.exe[\s\S]*versionCode[\s\S]*versionName/);
  assert.match(source, /stripped_native_libs[\s\S]*GetEntry[\s\S]*ComputeHash/);
});

test('VPS verifies every staged package before exposing any installer', () => {
  const source = readFileSync(new URL('../scripts/publish-app-updates.ps1', import.meta.url), 'utf8');
  assert.match(source, /Send-CompressedApk \$record[\s\S]*& \$scp -C/);
  assert.match(source, /--memlimit-decompress=64MiB[\s\S]*sha256sum.*__FILE__/);
  assert.match(source, /sha256sum "\$staged"[\s\S]*done[\s\S]*mv -f/);
  assert.match(source, /if \(-not \$published\)/);
});
