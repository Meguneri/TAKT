import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { expectedFiles, sha256, validateManifest, readApproved, verifySignature, prepare, sign, verifyDirectory, checkRun } from '../scripts/release-offline.mjs';

function fixture() {
  fs.mkdirSync('.build-temp', { recursive: true });
  const dir = fs.mkdtempSync(path.resolve('.build-temp/offline-release-test-'));
  const bytes = Buffer.from('test updater package, not an executable');
  const name = expectedFiles('windows', '1.2.3')[0];
  const manifest = { schema: 1, repository: 'Meguneri/TAKT', runId: '123', commit: 'a'.repeat(40),
    platform: 'windows', version: '1.2.3', files: [{ name, size: bytes.length, sha256: sha256(bytes) }] };
  const raw = JSON.stringify(manifest);
  fs.writeFileSync(path.join(dir, name), bytes);
  fs.writeFileSync(path.join(dir, 'review.json'), raw);
  return { dir, bytes, name, manifest, approval: sha256(raw) };
}
test('approval binds the exact manifest and package bytes; changed data is rejected', () => {
  const f = fixture();
  assert.equal(readApproved(f.dir, f.approval).files[0].bytes.toString(), f.bytes.toString());
  assert.throws(() => readApproved(f.dir), /approve/);
  assert.throws(() => readApproved(f.dir, 'b'.repeat(64)), /changed after approval/);
  fs.appendFileSync(path.join(f.dir, f.name), 'tampered');
  assert.throws(() => readApproved(f.dir, f.approval), /Artifact changed/);
  fs.writeFileSync(path.join(f.dir, f.name), f.bytes);
  fs.appendFileSync(path.join(f.dir, 'review.json'), '\n');
  assert.throws(() => readApproved(f.dir, f.approval), /changed after approval/);
});
test('manifest rejects path traversal, duplicate files, extra files and wrong repository', () => {
  const { manifest } = fixture();
  for (const value of [
    { ...manifest, repository: 'attacker/TAKT' },
    { ...manifest, commit: 'development' },
    { ...manifest, files: [...manifest.files, ...manifest.files] },
    { ...manifest, files: [{ ...manifest.files[0], name: '../takt-updater.key' }] },
    { ...manifest, files: [{ ...manifest.files[0], size: -1 }] },
  ]) assert.throws(() => validateManifest(value));
  assert.equal(expectedFiles('macos', '1.2.3').length, 3);
});
test('real Tauri detached signatures verify; tampering and another identity fail', () => {
  const f = fixture();
  const cli = path.resolve('node_modules/@tauri-apps/cli/tauri.js');
  const key = path.join(f.dir, 'fixture.key');
  function tauri(args, env = {}) {
    const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
    assert.equal(result.status, 0, 'Tauri fixture command failed (output suppressed)');
  }
  tauri(['signer', 'generate', '--ci', '-p', 'fixture-only', '-w', key]);
  tauri(['signer', 'sign', path.join(f.dir, f.name)], { TAURI_SIGNING_PRIVATE_KEY: fs.readFileSync(key, 'utf8'), TAURI_SIGNING_PRIVATE_KEY_PASSWORD: 'fixture-only' });
  const sig = fs.readFileSync(path.join(f.dir, f.name + '.sig'), 'utf8');
  const pub = fs.readFileSync(key + '.pub', 'utf8');
  assert.equal(verifySignature(f.bytes, sig, pub), true);
  assert.throws(() => verifySignature(Buffer.from('changed'), sig, pub));
  const decoded = Buffer.from(sig, 'base64').toString().replace('\ntrusted comment: ', '\ntrusted comment: tampered ');
  assert.throws(() => verifySignature(f.bytes, Buffer.from(decoded).toString('base64'), pub));
  assert.throws(() => verifySignature(f.bytes, sig, fs.readFileSync('scripts/takt-updater.pub', 'utf8')));

  const metadata = { status: 'completed', conclusion: 'success', event: 'workflow_dispatch', head_branch: 'development',
    head_sha: f.manifest.commit, path: '.github/workflows/build-windows.yml', repository: { full_name: 'Meguneri/TAKT' } };
  for (const mutation of [{ conclusion: 'failure' }, { head_sha: 'b'.repeat(40) }, { head_branch: 'attacker' },
    { event: 'pull_request' }, { path: '.github/workflows/other.yml' }]) {
    assert.throws(() => checkRun('123', f.manifest.commit, 'windows', () => JSON.stringify({ ...metadata, ...mutation })));
  }
  const review = path.join(f.dir, 'prepared');
  const github = args => {
    if (args[0] === 'api') return JSON.stringify(metadata);
    assert.deepEqual(args.slice(0, 3), ['run', 'download', '123']);
    fs.writeFileSync(path.join(review, f.name), f.bytes);
    return '';
  };
  prepare({ run: '123', commit: f.manifest.commit, platform: 'windows', version: '1.2.3', out: review }, github);
  const approval = sha256(fs.readFileSync(path.join(review, 'review.json')));
  const signed = path.join(f.dir, 'signed');
  const dependencies = { github, key: pub, loadMaterial: () => ({ publicKey: pub, privateKey: fs.readFileSync(key, 'utf8'), password: 'fixture-only' }) };
  sign({ dir: review, out: signed, 'approve-sha256': approval }, dependencies);
  assert.equal(verifyDirectory(signed, pub).commit, f.manifest.commit);
  assert.equal(fs.existsSync(path.join(review, f.name + '.sig')), false, 'source download remains unsigned');
  assert.throws(() => sign({ dir: review, out: signed, 'approve-sha256': approval }, dependencies), /new --out/);
  fs.appendFileSync(path.join(signed, f.name), 'tampered');
  assert.throws(() => verifyDirectory(signed, pub), /Artifact changed/);
});

test('sign CLI accepts the SHA-256 option and rejects unapproved bytes before loading a key', () => {
  const f = fixture();
  const result = spawnSync(process.execPath, ['scripts/release-offline.mjs', 'sign',
    '--dir', f.dir, '--out', path.join(f.dir, 'signed'), '--approve-sha256', '0'.repeat(64)], {encoding:'utf8'});
  assert.equal(result.status, 1);
  assert.match(result.stderr, /changed after approval/);
  assert.equal(fs.existsSync(path.join(f.dir, 'signed')), false);
});
