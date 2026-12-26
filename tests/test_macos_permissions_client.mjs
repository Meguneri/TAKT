import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkTauriPermissions } from '../scripts/macos-permissions.mjs';

test('a lost Tauri permission list invalidates just its Cargo completion marker and retains the old marker', t => {
  const target = mkdtempSync(join(tmpdir(), 'takt-tauri-permissions-'));
  t.after(() => rmSync(target, { recursive: true, force: true }));
  const name = 'tauri-01234567abcdef01';
  const file = 'tauri-core-app-permission-files';
  const token = 'run-build-script-build-script-build';
  const paths = {};
  for (const profile of ['debug', 'release']) {
    const unit = join(target, profile, 'build', name);
    const fingerprint = join(target, profile, '.fingerprint', name);
    const out = join(unit, 'out');
    mkdirSync(fingerprint, { recursive: true });
    mkdirSync(out, { recursive: true });
    const marker = join(fingerprint, token);
    const manifest = join(out, file);
    const child = join(out, 'read.toml');
    writeFileSync(marker, 'cached');
    writeFileSync(join(unit, 'output'), 'cargo:core:app__CORE_PLUGIN___PERMISSION_FILES_PATH=' + manifest + '\n');
    if (profile === 'release') {
      writeFileSync(child, 'fixture');
      writeFileSync(manifest, JSON.stringify([child]));
    }
    paths[profile] = { unit, fingerprint, marker, manifest, child };
  }
  const broken = [{ profile: 'debug', name, file }];
  assert.deepEqual(checkTauriPermissions(target), broken);
  assert.ok(existsSync(paths.debug.marker));
  assert.deepEqual(checkTauriPermissions(target, true), broken);
  assert.ok(existsSync(paths.release.marker));
  assert.ok(!existsSync(paths.debug.marker));
  const [saved] = readdirSync(paths.debug.fingerprint);
  assert.ok(saved.startsWith(token + '.before-repair-'));
  assert.equal(readFileSync(join(paths.debug.fingerprint, saved), 'utf8'), 'cached');
  assert.deepEqual(checkTauriPermissions(target, true), []);
  rmSync(paths.release.child);
  assert.deepEqual(checkTauriPermissions(target), [{ profile: 'release', name, file }]);
  writeFileSync(paths.release.manifest, 'invalid');
  assert.equal(checkTauriPermissions(target).length, 1);
  if (process.platform !== 'win32') {
    const out = join(paths.release.unit, 'out');
    rmSync(out, { recursive: true });
    symlinkSync(join(paths.debug.unit, 'out'), out);
    assert.deepEqual(checkTauriPermissions(target, true), []);
    assert.ok(existsSync(paths.release.marker));
  }
});
