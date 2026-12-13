import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {assertReleaseMetadata, planReleaseVersion} from '../scripts/release-version.mjs';

const load = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
test('preparing a new version keeps dependencies, unrelated edits and line endings intact', () => {
  const current = assertReleaseMetadata();
  const next = '999.999.999';
  const changes = planReleaseVersion(next, name => {
    const text = load(name).replace(/\r?\n/g, '\r\n');
    if (name === 'src-tauri/Cargo.lock') return text + '\r\n[[package]]\r\nname = "test"\r\nversion = "' + current + '"\r\n';
    return text;
  });
  assert.deepEqual(Object.keys(changes).sort(), ['package-lock.json','package.json','src-tauri/Cargo.lock','src-tauri/Cargo.toml','src-tauri/tauri.conf.json']);
  assert.equal(assertReleaseMetadata(name => changes[name]), next);
  assert.ok(changes['src-tauri/Cargo.lock'].endsWith('name = "test"\r\nversion = "' + current + '"\r\n'));
  for (const [file, text] of Object.entries(changes)) {
    assert.equal(text.match(/999\.999\.999/g).length, file === 'package-lock.json' ? 2 : 1);
    assert.doesNotMatch(text, /(?<!\r)\n/);
  }
});
test('invalid, stale or mismatched release versions fail before any file is written', () => {
  for (const next of ['1.2','1.2.3-beta','01.1.1','0.0.0',assertReleaseMetadata()]) {
    assert.throws(() => planReleaseVersion(next));
  }
  for (const file of ['package-lock.json','src-tauri/Cargo.lock','src-tauri/tauri.conf.json']) {
    const read = name => name === file ? load(name).replace(assertReleaseMetadata(), '1.2.357') : load(name);
    assert.throws(() => planReleaseVersion('999.999.999', read), /versions differ/);
  }
});
