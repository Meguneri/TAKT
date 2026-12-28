import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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

test('Cargo paths through a macOS-style /var alias match only the same target and unit', { skip: process.platform === 'win32' }, t => {
  const base = mkdtempSync(join(tmpdir(), 'takt-tauri-alias-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  mkdirSync(join(base, 'private', 'var'), { recursive: true });
  symlinkSync(join(base, 'private', 'var'), join(base, 'var'));
  const target = join(base, 'var', 'target');
  const name = 'tauri-01234567abcdef01';
  const file = 'tauri-core-app-permission-files';
  const unit = join(target, 'release', 'build', name);
  const out = join(unit, 'out');
  const fingerprint = join(target, 'release', '.fingerprint', name);
  mkdirSync(fingerprint, { recursive: true });
  mkdirSync(out, { recursive: true });
  const marker = join(fingerprint, 'run-build-script-build-script-build');
  const record = dir => writeFileSync(join(unit, 'output'),
    'cargo:core:app__CORE_PLUGIN___PERMISSION_FILES_PATH=' + join(dir, file) + '\n');
  writeFileSync(marker, 'cached');
  const canonical = realpathSync(target);
  const other = join(base, 'other');
  mkdirSync(other);
  record(join(other, 'release', 'build', name, 'out'));
  assert.deepEqual(checkTauriPermissions(target, true), []);
  symlinkSync(out, join(unit, 'other-out'));
  record(join(unit, 'other-out'));
  assert.deepEqual(checkTauriPermissions(target, true), []);
  record(out);
  const broken = [{ profile: 'release', name, file }];
  assert.deepEqual(checkTauriPermissions(target), broken);
  rmdirSync(out);
  assert.deepEqual(checkTauriPermissions(canonical), broken);
  mkdirSync(out);
  const child = join(out, 'read.toml');
  writeFileSync(child, 'fixture');
  writeFileSync(join(out, file), JSON.stringify([child]));
  assert.deepEqual(checkTauriPermissions(canonical, true), []);
  assert.equal(readFileSync(marker, 'utf8'), 'cached');
  rmSync(child);
  assert.deepEqual(checkTauriPermissions(canonical, true), broken);
  assert.ok(!existsSync(marker));
});
