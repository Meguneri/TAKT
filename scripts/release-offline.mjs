// Run only from a trusted checkout. Downloaded artifacts are data, never commands.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validateSigning } from './with-updater-signing.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const repo = 'Meguneri/TAKT';
export const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');
function requireThat(ok, message) { if (!ok) throw new Error(message); }
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, ...options });
  // Do not forward subprocess output: signing credentials must never reach logs.
  requireThat(!result.error && result.status === 0, `${path.basename(command)} failed; no release was published.`);
  return result.stdout;
}
function gh(args) { return run('gh', args); }
function regularFile(filename, limit = 250 * 1024 * 1024) {
  const fd = fs.openSync(filename, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const info = fs.fstatSync(fd);
    requireThat(!fs.lstatSync(filename).isSymbolicLink() && info.isFile() && info.size > 0 && info.size <= limit, 'Invalid release file.');
    return fs.readFileSync(fd);
  } finally { fs.closeSync(fd); }
}
export function expectedFiles(platform, version) {
  requireThat(/^\d+\.\d+\.\d+$/.test(version), 'Invalid release version.');
  requireThat(['windows', 'macos'].includes(platform), 'Invalid release platform.');
  const suffixes = platform === 'windows' ? ['windows-x64-setup.exe'] :
    ['macos-arm64.dmg', 'macos-arm64.app.zip', 'macos-arm64.app.tar.gz'];
  return suffixes.map(suffix => `Takt-${version}-${suffix}`);
}
export function validateManifest(manifest) {
  requireThat(manifest?.schema === 1 && manifest.repository === repo && /^[0-9a-f]{40}$/.test(manifest.commit) &&
    /^[1-9]\d*$/.test(String(manifest.runId)), 'Invalid release provenance.');
  const expected = expectedFiles(manifest.platform, manifest.version);
  requireThat(Array.isArray(manifest.files) && manifest.files.length === expected.length, 'Unexpected release files.');
  for (const [i, file] of manifest.files.entries()) {
    requireThat(file.name === expected[i] && /^[0-9a-f]{64}$/.test(file.sha256) && Number.isSafeInteger(file.size) &&
      file.size > 0 && file.size <= 250 * 1024 * 1024, 'Invalid release file record.');
  }
  return manifest;
}
export function verifySignature(data, encodedSignature, encodedPublicKey) {
  const pubLines = Buffer.from(encodedPublicKey.trim(), 'base64').toString('utf8').trim().split(/\r?\n/);
  const lines = Buffer.from(encodedSignature.trim(), 'base64').toString('utf8').trim().split(/\r?\n/);
  const pub = Buffer.from(pubLines[1] || '', 'base64');
  const sig = Buffer.from(lines[1] || '', 'base64');
  requireThat(pub.length === 42 && sig.length === 74 && pub.subarray(0, 2).toString() === 'Ed' &&
    pub.subarray(2, 10).equals(sig.subarray(2, 10)) && lines[2]?.startsWith('trusted comment: '), 'Invalid signing identity or signature.');
  const algorithm = sig.subarray(0, 2).toString();
  requireThat(algorithm === 'ED' || algorithm === 'Ed', 'Unknown signature algorithm.');
  const key = crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), pub.subarray(10)]), format: 'der', type: 'spki' });
  const payload = algorithm === 'ED' ? crypto.createHash('blake2b512').update(data).digest() : data;
  requireThat(crypto.verify(null, payload, key, sig.subarray(10)) && crypto.verify(null,
    Buffer.concat([sig.subarray(10), Buffer.from(lines[2].slice('trusted comment: '.length))]), key,
    Buffer.from(lines[3] || '', 'base64')), 'Cryptographic signature verification failed.');
  return true;
}
export function checkRun(runId, commit, platform, github = gh) {
  requireThat(/^[1-9]\d*$/.test(String(runId)) && /^[0-9a-f]{40}$/.test(commit), 'Run ID and full commit SHA are required.');
  const value = JSON.parse(github(['api', `repos/${repo}/actions/runs/${runId}`]));
  requireThat(value.status === 'completed' && value.conclusion === 'success' && value.event === 'workflow_dispatch' &&
    value.head_branch === 'development' && value.head_sha === commit &&
    value.path === `.github/workflows/build-${platform}.yml` && value.repository?.full_name === repo,
    'Run must be successful, from development, and match the exact reviewed commit and workflow.');
  return value;
}
function publicKey() { return fs.readFileSync(path.join(root, 'scripts/takt-updater.pub'), 'utf8').trim(); }
function signingMaterial() {
  const expected = publicKey();
  if (process.platform === 'win32') {
    // Existing DPAPI credential: no recovery plaintext, SSH, or GitHub secret.
    const script = "$ErrorActionPreference='Stop'; $d=Join-Path $env:LOCALAPPDATA 'Takt/signing'; $c=Import-Clixml -LiteralPath (Join-Path $d 'takt-updater-signing.xml'); @{schema=1; privateKey=(Get-Content -Raw -LiteralPath (Join-Path $d 'takt-updater.key')).Trim(); publicKey=(Get-Content -Raw -LiteralPath (Join-Path $d 'takt-updater.key.pub')).Trim(); password=$c.GetNetworkCredential().Password} | ConvertTo-Json -Compress";
    return validateSigning(run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]), expected);
  }
  const filename = process.env.TAKT_DESKTOP_SIGNING_FILE || path.join(os.homedir(), 'Library/Application Support/Takt/signing/desktop-updater.json');
  const stat = fs.lstatSync(filename);
  requireThat(!stat.isSymbolicLink() && stat.uid === process.getuid() && !(stat.mode & 0o077), 'Signing file must be owned by this user with mode 600.');
  return validateSigning(regularFile(filename, 65536).toString('utf8'), expected);
}
export function readApproved(directory, approval) {
  requireThat(/^[0-9a-f]{64}$/.test(approval || ''), 'Explicit --approve-sha256 is required.');
  const raw = regularFile(path.join(directory, 'review.json'), 65536);
  requireThat(sha256(raw) === approval, 'Review manifest changed after approval.');
  const manifest = validateManifest(JSON.parse(raw));
  const files = manifest.files.map(file => {
    const bytes = regularFile(path.join(directory, file.name));
    requireThat(bytes.length === file.size && sha256(bytes) === file.sha256, `Artifact changed: ${file.name}`);
    return { ...file, bytes };
  });
  return { manifest, files, raw };
}
export function prepare(options, github = gh) {
  const { run: runId, commit, platform, version, out } = options;
  const names = expectedFiles(platform, version);
  checkRun(runId, commit, platform, github);
  requireThat(out && !fs.existsSync(out), 'Choose a new --out directory.');
  fs.mkdirSync(out, { recursive: true, mode: 0o700 });
  if (options.source === 'draft') {
    requireThat(platform === 'macos', 'Draft fallback is macOS-only.');
    const tag = `takt-macos-ci-${commit}`;
    const release = JSON.parse(github(['release', 'view', tag, '-R', repo, '--json', 'isDraft,targetCommitish']));
    requireThat(release.isDraft && release.targetCommitish === commit, 'Draft release does not match reviewed commit.');
    github(['release', 'download', tag, '-R', repo, '--dir', out, ...names.flatMap(name => ['--pattern', name])]);
  } else {
    requireThat(!options.source || options.source === 'artifact', 'Unknown source.');
    github(['run', 'download', runId, '-R', repo, '--name', `takt-${platform}-${commit}`, '--dir', out]);
  }
  const entries = fs.readdirSync(out);
  requireThat(entries.length === names.length && entries.every(name => names.includes(name)), 'Artifact contains unexpected files.');
  const files = names.map(name => { const bytes = regularFile(path.join(out, name)); return { name, size: bytes.length, sha256: sha256(bytes) }; });
  const manifest = { schema: 1, repository: repo, commit, runId: String(runId), platform, version, files };
  const raw = JSON.stringify(validateManifest(manifest), null, 2) + '\n';
  fs.writeFileSync(path.join(out, 'review.json'), raw, { flag: 'wx', mode: 0o600 });
  console.log(raw + `Review SHA256: ${sha256(raw)}\nInspect the commit, run logs and packages before approving. No files signed or published.`);
}
export function sign(options, { github = gh, loadMaterial = signingMaterial, key = publicKey() } = {}) {
  requireThat(options.dir && options.out && !fs.existsSync(options.out), 'Specify --dir and a new --out directory.');
  const { manifest, files, raw } = readApproved(options.dir, options['approve-sha256']);
  checkRun(manifest.runId, manifest.commit, manifest.platform, github);
  const material = loadMaterial();
  requireThat(material.publicKey.trim() === key.trim(), 'Signing identity mismatch.');
  fs.mkdirSync(options.out, { recursive: true, mode: 0o700 });
  // Sign immutable copies, never paths supplied by the downloaded manifest.
  for (const file of files) fs.writeFileSync(path.join(options.out, file.name), file.bytes, { flag: 'wx', mode: 0o600 });
  fs.writeFileSync(path.join(options.out, 'review.json'), raw, { flag: 'wx', mode: 0o600 });
  const targets = [...files.filter(file => /(?:\.exe|\.app\.tar\.gz)$/.test(file.name)).map(file => file.name), 'review.json'];
  for (const name of targets) {
    const filename = path.resolve(options.out, name);
    run(process.execPath, [path.join(root, 'node_modules/@tauri-apps/cli/tauri.js'), 'signer', 'sign', filename], {
      env: { ...process.env, TAURI_SIGNING_PRIVATE_KEY: material.privateKey, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: material.password },
      input: '',
    });
    verifySignature(regularFile(filename), regularFile(filename + '.sig', 16384).toString('utf8'), material.publicKey);
  }
  verifyDirectory(options.out, key);
  console.log(`Signed and verified ${manifest.platform} ${manifest.version} at ${path.resolve(options.out)}. Publication remains a separate action.`);
}
export function verifyDirectory(directory, key = publicKey()) {
  const raw = regularFile(path.join(directory, 'review.json'), 65536);
  const { manifest, files } = readApproved(directory, sha256(raw));
  verifySignature(raw, regularFile(path.join(directory, 'review.json.sig'), 16384).toString('utf8'), key);
  for (const file of files.filter(file => /(?:\.exe|\.app\.tar\.gz)$/.test(file.name))) {
    verifySignature(file.bytes, regularFile(path.join(directory, file.name + '.sig'), 16384).toString('utf8'), key);
  }
  return manifest;
}
function main() {
  const [command, ...args] = process.argv.slice(2);
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    requireThat(/^--[a-z][a-z0-9-]*$/.test(args[i]) && args[i + 1] && !args[i + 1].startsWith('--'), 'Expected --option value.');
    const key = args[i].slice(2);
    requireThat(!Object.hasOwn(options, key) && ['run','commit','platform','version','out','source','dir','file','approve-sha256'].includes(key), 'Unknown or duplicate option.');
    options[key] = args[i + 1];
  }
  if (command === 'prepare') prepare(options);
  else if (command === 'sign') sign(options);
  else if (command === 'verify') { verifyDirectory(options.dir); console.log('Release signatures and all file hashes verified.'); }
  else if (command === 'verify-file') {
    verifySignature(regularFile(options.file), regularFile(options.file + '.sig', 16384).toString('utf8'), publicKey());
    console.log('Updater signature verified.');
  }
  else throw new Error('Usage: release-offline.mjs prepare|sign|verify --option value (see docs/OFFLINE-RELEASE.md).');
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
