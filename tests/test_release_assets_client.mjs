import test from 'node:test';
import { spawnSync } from 'node:child_process';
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
  assert.match(source, /Test-TaktAndroidLinkFailure \$nativeText \$target.Rust \$target.Abi/);
  assert.match(source, /\$nativeExit -ne 0 -and -not \$linkFailure[\s\S]*throw/);
  assert.match(source, /aapt\.exe[\s\S]*versionCode[\s\S]*versionName/);
  assert.match(source, /stripped_native_libs[\s\S]*GetEntry[\s\S]*ComputeHash/);
});

for (const shell of process.platform === 'win32' ? ['powershell.exe', 'pwsh.exe'] : ['pwsh']) {
  test(`Android copy accepts only a post-build Windows link denial in ${shell}`, t => {
    const program = `$ErrorActionPreference = 'Stop'
      . ./scripts/native-release.ps1
      $esc = [char]27
      $rust = 'aarch64-linux-android'
      $abi = 'arm64-v8a'
      $src = 'C:\\\\cache\\\\aarch64-linux-android\\\\release\\\\libtakt_lib.so'
      $dest = 'C:\\\\project\\\\gen/android\\\\app/src/main/jniLibs/arm64-v8a'
      $info = "Info symlinking lib '$src' in jniLibs dir '$dest'"
      $errorLine = "Failed to create a symbolic link from '$src' to file '$dest\\\\libtakt_lib.so'"
      $reason = 'Creation symbolic link is not allowed for this system.'
      $plain = 'Finished \`release\` profile [optimized]'
      $colored = "Finished $esc[1m$esc]8;;cargo:release$([char]7)release$esc]8;;$([char]7)$esc[0m profile"
      $legacy = @($plain,$errorLine,$reason) -join [Environment]::NewLine
      if (-not (Test-TaktAndroidLinkFailure $legacy $rust $abi)) { throw 'Legacy fallback rejected' }
      foreach ($header in @($plain, $colored)) {
        $log = @($header,$info,$errorLine,$reason,'You need SeCreateSymbolicLinkPrivilege') -join [Environment]::NewLine
        if (-not (Test-TaktAndroidLinkFailure $log $rust $abi)) { throw 'Valid fallback rejected' }
        $wrapped = $log.Replace('to file', [Environment]::NewLine + 'to file').Replace($reason, '')
        if (-not (Test-TaktAndroidLinkFailure $wrapped $rust $abi)) { throw 'Wrapped log rejected' }
        foreach ($bad in @($log.Replace($rust,'armv7-linux-androideabi'),$log.Replace($abi,'x86'),
                           $log.Replace('release','debug'), $log.Replace('libtakt_lib.so','libother.so'),
                           $log.Replace($info,'').Replace($header,''), $log.Replace($reason,'Access denied').Replace('SeCreateSymbolicLinkPrivilege',''),
                           "error[E0425]: compiler failure $log", "$log error: could not compile")) {
          if (Test-TaktAndroidLinkFailure $bad $rust $abi) { throw "Accepted invalid log $bad" }
        }
      }`;
    const result = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(program, 'utf16le').toString('base64')], {encoding:'utf8', timeout:15000});
    if (result.error?.code === 'ENOENT') return t.skip('PowerShell runtime is not installed');
    assert.equal(result.status, 0, result.stderr || String(result.error || ''));
  });
}

test('VPS verifies every staged package before exposing any installer', () => {
  const source = readFileSync(new URL('../scripts/publish-app-updates.ps1', import.meta.url), 'utf8');
  assert.match(source, /Send-CompressedApk \$record[\s\S]*& \$scp -C/);
  assert.match(source, /--memlimit-decompress=64MiB[\s\S]*sha256sum.*__FILE__/);
  assert.match(source, /sha256sum "\$staged"[\s\S]*done[\s\S]*mv -f/);
  assert.match(source, /if \(-not \$published\)/);
});


test('Windows publisher verification covers the payload and the installer separately from the updater', () => {
  const build = readFileSync(new URL('../scripts/build-windows.ps1', import.meta.url), 'utf8');
  const ci = readFileSync(new URL('../.github/workflows/build-windows.yml', import.meta.url), 'utf8');
  const scan = readFileSync(new URL('../scripts/check-windows-defender.ps1', import.meta.url), 'utf8');
  assert.match(build, /Resolve-TaktWindowsPublisher[\s\S]*\$bundleOptions\.windows = \$publisher\.config/);
  assert.match(build, /-Installer \$installerPath -Executable \$application -PublisherCertificateSHA256 \$publisher\.digest/);
  assert.match(build, /-not \$_\.timestamped[\s\S]*Copy-Item -LiteralPath \$installer\.FullName/);
  assert.match(ci, /imageio-ffmpeg==0\.6\.0[\s\S]*ffmpeg\.exe'[\s\S]*-version[\s\S]*GITHUB_PATH/);
  assert.match(ci, /check-windows-defender\.ps1[\s\S]*artifacts\/windows-verification\.json/);
  assert.match(scan, /Get-MpThreatDetection[\s\S]*?Get-FileHash/);
  assert.doesNotMatch(scan, /(?:Set|Add|Remove)-MpPreference|-DisableRemediation|Invoke-WebRequest|Invoke-RestMethod/);
});

for (const shell of process.platform === 'win32' ? ['powershell.exe', 'pwsh.exe'] : ['pwsh']) {
  test('Windows scan and publisher reporting use isolated synthetic fixtures in ' + shell, t => {
    const result = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-File', resolve('tests/test_windows_defender.ps1')],
      { encoding: 'utf8', timeout: 30000 });
    if (result.error?.code === 'ENOENT') return t.skip('PowerShell runtime is not installed');
    assert.equal(result.status, 0, result.stderr || String(result.error || ''));
    assert.match(result.stdout, /workflow checks passed on simulated inputs/);
  });
}
