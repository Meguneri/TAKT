import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadSigning, validateSigning } from '../scripts/with-updater-signing.mjs';

const fixture = { schema: 1, publicKey: 'test-public', privateKey: 'test-private', password: 'test-password' };
test('macOS missing signing variables bootstrap the existing signed build, without disabling updater artifacts', () => {
  const source = fs.readFileSync(new URL('../scripts/build-macos.sh', import.meta.url), 'utf8');
  assert.match(source, /exec node "\$repo_root\/scripts\/with-updater-signing\.mjs" sh "\$0" "\$@"/);
  assert.match(source, /\[ ! -f "\$updater_signature_path" \]/);
  const key = fs.readFileSync(new URL('../scripts/takt-updater.pub', import.meta.url), 'utf8').trim();
  assert.match(Buffer.from(key, 'base64').toString(), /^untrusted comment: minisign public key:/);
});
test('updater keeps the existing identity and rejects malformed or mismatched credentials', () => {
  assert.deepEqual(validateSigning(JSON.stringify(fixture), fixture.publicKey), fixture);
  for (const raw of ['invalid', '{}', JSON.stringify({ ...fixture, publicKey: 'different' }), JSON.stringify({ ...fixture, password: '' })]) {
    assert.throws(() => validateSigning(raw, fixture.publicKey));
  }
});
test('first Mac build imports signing once and later builds work without VPS access', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-signing-test-'));
  const directory = path.join(root, 'signing');
  let requests = 0;
  try {
    const options = { directory, expectedPublicKey: fixture.publicKey, fetchRemote: () => { requests++; return JSON.stringify(fixture); } };
    assert.deepEqual(loadSigning(options), fixture);
    assert.deepEqual(loadSigning({ ...options, fetchRemote: () => { throw new Error('offline'); } }), fixture);
    assert.equal(requests, 1);
    fs.writeFileSync(path.join(directory, 'desktop-updater.json'), JSON.stringify({ ...fixture, publicKey: 'other' }));
    assert.throws(() => loadSigning(options));
    assert.equal(requests, 1, 'never silently replace an existing key');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
test('failed remote import leaves no secret cache', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-signing-test-'));
  try {
    assert.throws(() => loadSigning({ directory: root, expectedPublicKey: fixture.publicKey, fetchRemote: () => '{"schema":0}' }));
    assert.equal(fs.existsSync(path.join(root, 'desktop-updater.json')), false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
test('Mac signing rejects shared files and symbolic links', { skip: process.platform === 'win32' }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'takt-signing-test-'));
  try {
    const filename = path.join(root, 'desktop-updater.json');
    const options = { directory: root, expectedPublicKey: fixture.publicKey, fetchRemote: () => { throw new Error('must not fetch'); } };
    fs.writeFileSync(filename, JSON.stringify(fixture), { mode: 0o644 });
    fs.chmodSync(filename, 0o644);
    assert.throws(() => loadSigning(options), /chmod 600/);
    fs.unlinkSync(filename);
    fs.symlinkSync(path.join(root, 'missing'), filename);
    assert.throws(() => loadSigning(options));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
