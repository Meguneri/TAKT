import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream, lstatSync, mkdtempSync, readFileSync, rmdirSync} from 'node:fs';
import {open} from 'node:fs/promises';
import {homedir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const commit = execFileSync('git', ['rev-parse', 'HEAD'], {cwd: root, encoding: 'utf8'}).trim();
const version = JSON.parse(readFileSync(join(root, 'src-tauri/tauri.conf.json'))).version;
assert.match(version, /^\d{1,3}\.\d{1,3}\.\d{1,3}$/);
const receipt = JSON.parse(readFileSync(process.env.TAKT_RELEASE_RECEIPT || join(root, '.build-temp/macos-release-receipt.json')));
assert.ok(receipt.schema === 1 && receipt.nativeTests === true && receipt.commit === commit && receipt.version === version,
  'Build and validate this exact release commit first');
const artifacts = join(root, 'artifacts/apps');
const suffixes = ['dmg', 'app.tar.gz', 'app.tar.gz.sig'];
const blockSize = 2 * 1024 ** 2;
const files = await Promise.all(suffixes.map(async suffix => {
  const name = `Takt-${version}-macos-arm64.${suffix}`;
  const stat = lstatSync(join(artifacts, name));
  assert.ok(stat.isFile() && stat.size > 0 && stat.size <= 250 * 1024 ** 2, `Invalid artifact: ${name}`);
  const hash = createHash('sha256');
  const blocks = [];
  let offset = 0;
  for await (const chunk of createReadStream(join(artifacts, name), {highWaterMark: blockSize})) {
    hash.update(chunk);
    blocks.push({offset, bytes: chunk.length, hash: createHash('sha256').update(chunk).digest('hex')});
    offset += chunk.length;
  }
  assert.equal(offset, stat.size, `Artifact changed: ${name}`);
  return {name, staged: `.takt-macos-arm64.${suffix}.part`, bytes: stat.size, hash: hash.digest('hex'), blocks};
}));
execFileSync(process.execPath, ['scripts/release-offline.mjs', 'verify-file', '--file', join(artifacts, files[1].name)],
  {cwd: root, stdio: 'inherit'});

const target = process.env.TAKT_VPS_SSH_TARGET || 'root@151.243.181.177';
assert.match(target, /^[a-z0-9._-]+@[a-z0-9.-]+$/i);
const key = process.env.TAKT_VPS_SSH_KEY || join(homedir(), '.ssh/takt_vps_codex_ed25519');
assert.ok(lstatSync(key).isFile(), 'SSH key is missing');
const socketDirectory = mkdtempSync('/tmp/takt-publish-');
const socket = join(socketDirectory, 'ssh');
const connection = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'IdentitiesOnly=yes', '-i', key,
  '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=6', '-o', 'ServerAliveCountMax=2', '-o', 'IPQoS=throughput'];
const sshOptions = [...connection,
  '-o', 'ControlMaster=auto', '-o', 'ControlPersist=20', '-S', socket];
const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
const manifest = Buffer.from(JSON.stringify(files)).toString('base64');
const remote = String.raw`
import base64, fcntl, hashlib, json, os, stat, subprocess, sys
from pathlib import Path

mode, manifest = sys.argv[1:]
files = json.loads(base64.b64decode(manifest))
mount = Path(subprocess.check_output(['docker', 'inspect', '-f',
    '{{range .Mounts}}{{if eq .Destination "/data"}}{{.Source}}{{end}}{{end}}', 'takt-messenger'], text=True).strip())
if not mount.is_absolute() or mount.resolve() != mount:
    raise SystemExit('Takt volume mount is invalid')
folder = mount / 'downloads'
if folder.is_symlink() or not folder.is_dir():
    raise SystemExit('Takt download directory is invalid')

def size(path):
    if path.is_symlink():
        raise SystemExit(f'Symlink rejected: {path.name}')
    if not path.exists():
        return 0
    metadata = path.stat()
    if not stat.S_ISREG(metadata.st_mode) or metadata.st_nlink != 1:
        raise SystemExit(f'Expected an independent regular file: {path.name}')
    return metadata.st_size

def verify(path, item):
    if size(path) != item['bytes']:
        raise SystemExit(f'Unexpected size: {path.name}')
    with path.open('rb') as stream:
        digest = hashlib.sha256()
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
        if digest.hexdigest() != item['hash']:
            raise SystemExit(f'Unexpected SHA-256: {path.name}')
        if mode == 'publish':
            os.fsync(stream.fileno())

lock = folder / '.takt-macos-publish.lock'
with os.fdopen(os.open(lock, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)) as lock_file:
    fcntl.flock(lock_file, fcntl.LOCK_EX)
    pending = []
    missing_blocks = []
    required = 0
    for item in files:
        final = folder / item['name']
        staged = folder / item['staged']
        if final.exists() or final.is_symlink():
            verify(final, item)
        else:
            pending.append(item['name'])
            prior_size = size(staged)
            if mode == 'publish':
                verify(staged, item)
            else:
                if prior_size > item['bytes']:
                    os.truncate(staged, item['bytes'])
                    prior_size = item['bytes']
                allocated = min(prior_size, staged.stat().st_blocks * 512) if prior_size else 0
                required += max(0, item['bytes'] - allocated)
                incomplete = []
                for block in item['blocks']:
                    offset, count = block['offset'], block['bytes']
                    if offset + count <= prior_size:
                        with staged.open('rb') as partial:
                            partial.seek(offset)
                            if hashlib.sha256(partial.read(count)).hexdigest() == block['hash']:
                                continue
                    incomplete.append(block['offset'])
                missing_blocks.append({'name': item['name'], 'offsets': incomplete})
    if mode == 'prepare':
        info = os.statvfs(folder)
        available = info.f_bavail * info.f_frsize
        if available < required + 512 * 1024 ** 2:
            raise SystemExit('Insufficient free space on the update volume')
        print(json.dumps({'missing': missing_blocks, 'folder': str(folder), 'lock': str(lock), 'free': available}))
    else:
        for item in files:
            if item['name'] in pending:
                staged = folder / item['staged']
                os.chmod(staged, 0o644)
                os.rename(staged, folder / item['name'])
            print(item['hash'], item['name'])
        directory = os.open(folder, os.O_DIRECTORY | os.O_RDONLY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
`;
const onVps = (mode) => execFileSync('ssh', [...sshOptions, target, `python3 - ${mode} ${quote(manifest)}`],
  {input: remote, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'], timeout: 60_000});

const receive = String.raw`
import fcntl, hashlib, os, sys
path, lock, position, count, checksum = sys.argv[1:]
count, position = int(count), int(position)
data = sys.stdin.buffer.read(count + 1)
if len(data) != count or hashlib.sha256(data).hexdigest() != checksum:
    raise SystemExit('Incomplete or corrupt upload block')
with os.fdopen(os.open(lock, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)) as lock_file:
    fcntl.flock(lock_file, fcntl.LOCK_SH)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        data = memoryview(data)
        while data:
            written = os.pwrite(fd, data, position)
            if not written:
                raise OSError('Could not write upload block')
            data = data[written:]
            position += written
    finally:
        os.close(fd)
`;

async function uploadBlock(folder, lock, file, block) {
  const source = await open(join(artifacts, file.name), 'r');
  const bytes = Buffer.allocUnsafe(block.bytes);
  try {
    const result = await source.read(bytes, 0, bytes.length, block.offset);
    assert.equal(result.bytesRead, block.bytes);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), block.hash);
  } finally { await source.close(); }
  const args = [`${folder}/${file.staged}`, lock, String(block.offset), String(block.bytes), block.hash];
  for (let attempt = 1; ; attempt += 1) {
    try {
      await new Promise((resolveTransfer, reject) => {
        const command = `python3 -c ${quote(receive)} ${args.map(quote).join(' ')}`;
        const child = spawn('ssh', [...connection, target, command], {stdio: ['pipe', 'ignore', 'inherit'], timeout: 120_000});
        child.on('error', reject);
        child.stdin.on('error', () => {});
        child.on('close', code => code === 0 ? resolveTransfer() : reject(new Error(`Upload exited ${code}`)));
        child.stdin.end(bytes);
      });
      return;
    } catch (error) {
      if (attempt === 4) throw error;
      await delay(attempt * 3_000);
    }
  }
}

try {
  const {missing, folder, lock, free} = JSON.parse(onVps('prepare'));
  assert.match(folder, /^\/[a-zA-Z0-9._/-]+\/downloads$/);
  assert.equal(lock, `${folder}/.takt-macos-publish.lock`);
  console.log(`VPS free space: ${(free / 1024 ** 3).toFixed(1)} GiB`);
  const missingByName = new Map(missing.map(item => [item.name, new Set(item.offsets)]));
  const blocks = files.flatMap(file => file.blocks.filter(block => missingByName.get(file.name)?.has(block.offset))
    .map(block => ({file, block})));
  let completed = 0;
  let failure;
  const workers = Array.from({length: Math.min(blocks.length, 6)}, async (_, index) => {
    for (let next = index; !failure && next < blocks.length; next += 6) {
      const {file, block} = blocks[next];
      try {
        await uploadBlock(folder, lock, file, block);
        completed += 1;
        console.log(`Uploaded ${completed}/${blocks.length} remaining blocks`);
      } catch (error) { failure = error; }
    }
  });
  await Promise.all(workers);
  if (failure) throw failure;
  console.log(onVps('publish').trim());
  console.log(`Published macOS ${version}.`);
} finally {
  try { execFileSync('ssh', [...sshOptions, '-O', 'exit', target], {stdio: 'ignore'}); } catch { /* No active master. */ }
  try { rmdirSync(socketDirectory); } catch (error) { if (error.code !== 'ENOTEMPTY') throw error; }
}
