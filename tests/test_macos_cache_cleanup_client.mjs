import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { syncGeneratedTree } from '../scripts/generated-tree.mjs';

const source = resolve('scripts/clean-native-build-caches.sh');

test('generated assets keep identical files and remove stale variants only after a successful build', async () => {
  const fixture = mkdtempSync(join(tmpdir(), 'takt-generated-assets-'));
  const output = join(fixture, 'assets');
  const shared = join(output, 'shared.js');
  const desktop = join(output, 'desktop', 'wallpaper.webp');
  try {
    await syncGeneratedTree(output, ({write}) => {
      write(shared, 'same');
      write(desktop, 'desktop asset');
    });
    const timestamp = new Date('2020-01-01T00:00:00Z');
    utimesSync(shared, timestamp, timestamp);
    await assert.rejects(syncGeneratedTree(output, () => { throw new Error('incomplete build'); }), /incomplete build/);
    assert.equal(existsSync(desktop), true);
    await syncGeneratedTree(output, ({write}) => write(shared, 'same'));
    assert.equal(statSync(shared).mtimeMs, timestamp.getTime());
    assert.equal(existsSync(desktop), false);
  } finally {
    await syncGeneratedTree(output, () => {});
    rmdirSync(output);
    rmdirSync(fixture);
  }
});

test('macOS release keeps its warmed Cargo target outside the repository', () => {
  const builder = readFileSync(resolve('scripts/build-macos.sh'), 'utf8');
  assert.match(builder, /CARGO_TARGET_DIR=.*macos-cargo-target/);
  assert.match(builder, /repo_root=.*pwd -P/);
  assert.match(builder, /CARGO_TARGET_DIR=\$\(CDPATH= cd -- "\$CARGO_TARGET_DIR" && pwd -P\)/);
  assert.match(builder, /app_path="\$CARGO_TARGET_DIR\/release\/bundle\/macos\/Такт\.app"/);
  assert.match(builder, /\*"_\$\{version\}_\$\{rust_arch\}\.dmg"/);
  assert.match(builder, /"\$candidate" -nt "\$updater_config"/);
  assert.match(builder, /Multiple fresh macOS DMGs match/);
  assert.match(builder, /Preserved Cargo and native compilation caches/);
  assert.doesNotMatch(builder, /clean-native-build-caches\.sh/);
});

test('macOS release selects only a fresh DMG for the current version and architecture', {
  skip: !existsSync(process.platform === 'win32' ? 'C:/Program Files/Git/usr/bin/sh.exe' : '/bin/sh'),
}, () => {
  const shell = process.platform === 'win32' ? 'C:/Program Files/Git/usr/bin/sh.exe' : '/bin/sh';
  const builder = readFileSync(resolve('scripts/build-macos.sh'), 'utf8');
  const selection = builder.slice(builder.indexOf('dmg_dir='), builder.indexOf('if [ ! -d "$app_path" ]'));
  assert.ok(selection.startsWith('dmg_dir='));
  const fixture = mkdtempSync(join(tmpdir(), 'takt-macos-dmg-'));
  const shellPath = (path) => path.replaceAll('\\', '/');
  const target = join(fixture, 'cargo-target');
  const dmgDir = join(target, 'release/bundle/dmg');
  const marker = join(fixture, 'build-start');
  const oldTime = new Date('2020-01-01T00:00:00Z');
  const newTime = new Date('2030-01-01T00:00:00Z');
  const select = () => execFileSync(shell, ['-c', `${selection}\nprintf '%s' "$dmg_path"`], {
    encoding: 'utf8',
    env: { ...process.env, CARGO_TARGET_DIR: shellPath(target), updater_config: shellPath(marker),
      version: '0.8.80', rust_arch: 'aarch64', artifact_arch: 'arm64' },
  });
  try {
    mkdirSync(dmgDir, { recursive: true });
    writeFileSync(marker, 'start');
    utimesSync(marker, oldTime, oldTime);
    const stale = join(dmgDir, 'Такт_0.8.79_aarch64.dmg');
    const similarVersion = join(dmgDir, 'Такт_0.8.800_aarch64.dmg');
    const oldSameVersion = join(dmgDir, 'Такт_0.8.80_aarch64.dmg');
    const wrongArch = join(dmgDir, 'Такт_0.8.80_x86_64.dmg');
    writeFileSync(stale, 'old version');
    writeFileSync(similarVersion, 'different version');
    writeFileSync(oldSameVersion, 'old attempt');
    writeFileSync(wrongArch, 'wrong architecture');
    utimesSync(stale, oldTime, oldTime);
    utimesSync(similarVersion, newTime, newTime);
    utimesSync(oldSameVersion, oldTime, oldTime);
    utimesSync(wrongArch, newTime, newTime);
    assert.equal(select(), '');
    utimesSync(oldSameVersion, newTime, newTime);
    assert.equal(select(), shellPath(oldSameVersion));
    const ambiguous = join(dmgDir, 'Такт_0.8.80_arm64.dmg');
    writeFileSync(ambiguous, 'second current bundle');
    utimesSync(ambiguous, newTime, newTime);
    assert.throws(select, /Multiple fresh macOS DMGs match/);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});

test('macOS native cache cleanup supports dry-run and preserves application artifacts', {
  skip: process.platform !== 'darwin',
}, () => {
  const fixture = mkdtempSync(join(tmpdir(), 'takt-cache-cleanup-'));
  try {
    mkdirSync(join(fixture, 'scripts'), { recursive: true });
    cpSync(source, join(fixture, 'scripts/clean-native-build-caches.sh'));
    for (const path of [
      '.pytest_cache/item',
      '.test-tmp/item',
      'src-tauri/target/debug',
      'crypto/takt-mls/target/release',
      'output/ui-audit/report',
      'artifacts/apps',
    ]) mkdirSync(join(fixture, path), { recursive: true });
    writeFileSync(join(fixture, 'src-tauri/target/debug/cache.bin'), 'cache');
    writeFileSync(join(fixture, 'crypto/takt-mls/target/release/cache.bin'), 'cache');
    writeFileSync(join(fixture, 'artifacts/apps/Takt-test.dmg'), 'release');

    execFileSync('sh', [join(fixture, 'scripts/clean-native-build-caches.sh'), '--dry-run']);
    assert.equal(existsSync(join(fixture, 'src-tauri/target')), true);
    execFileSync('sh', [join(fixture, 'scripts/clean-native-build-caches.sh')]);

    for (const path of ['.pytest_cache', '.test-tmp', 'src-tauri/target', 'crypto/takt-mls/target', 'output/ui-audit']) {
      assert.equal(existsSync(join(fixture, path)), false, `${path} must be removed`);
    }
    assert.equal(existsSync(join(fixture, 'artifacts/apps/Takt-test.dmg')), true);
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
