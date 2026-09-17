import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const source = resolve('scripts/clean-native-build-caches.sh');

test('macOS release keeps its warmed Cargo target outside the repository', () => {
  const builder = readFileSync(resolve('scripts/build-macos.sh'), 'utf8');
  assert.match(builder, /CARGO_TARGET_DIR=.*macos-cargo-target/);
  assert.match(builder, /app_path="\$CARGO_TARGET_DIR\/release\/bundle\/macos\/Такт\.app"/);
  assert.match(builder, /clean-native-build-caches\.sh/);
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
