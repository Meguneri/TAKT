import { existsSync, mkdirSync, readFileSync, readdirSync, mkdtempSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const clientTests = readdirSync(resolve(root, 'tests'))
  .filter((name) => /^test_.*client\.mjs$/.test(name))
  .sort()
  .map((name) => `tests/${name}`);

const run = (label, command, args) => {
  console.log(`\n== ${label} ==`);
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' });
  if (result.error || result.status !== 0) {
    const detail = result.error ? `: ${result.error.message}` : '';
    const error = new Error(`Stability gate stopped at "${label}"${detail}.`);
    error.exitCode = result.status || 1;
    throw error;
  }
};

const releaseVersionFromCargoLock = (source) => {
  for (const block of source.split(/\r?\n\r?\n/)) {
    if (/^name\s*=\s*"takt"$/m.test(block)) return block.match(/^version\s*=\s*"([^"]+)"$/m)?.[1] || '';
  }
  return '';
};

const assertReleaseMetadata = () => {
  const packageJson = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
  const tauriConfig = JSON.parse(readFileSync(resolve(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
  const cargoToml = readFileSync(resolve(root, 'src-tauri', 'Cargo.toml'), 'utf8');
  const cargoLock = readFileSync(resolve(root, 'src-tauri', 'Cargo.lock'), 'utf8');
  const cargoVersion = cargoToml.match(/^version\s*=\s*"([^"]+)"$/m)?.[1] || '';
  const lockVersion = releaseVersionFromCargoLock(cargoLock);
  const versions = [packageJson.version, tauriConfig.version, cargoVersion, lockVersion];
  if (!versions.every((version) => /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(String(version)))) {
    throw new Error(`Invalid release metadata version: ${versions.map(String).join(', ')}`);
  }
  if (!versions.every((version) => version === versions[0])) {
    throw new Error(`Release metadata versions differ: ${versions.join(', ')}`);
  }
};

const configuredPython = process.env.TAKT_PYTHON;
const virtualPython = resolve(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const python = configuredPython || (existsSync(virtualPython) ? virtualPython : (process.platform === 'win32' ? 'python' : 'python3'));
const serverTempRoot = resolve(root, '.test-tmp');
mkdirSync(serverTempRoot, { recursive: true });
const serverBaseTemp = mkdtempSync(resolve(serverTempRoot, `pytest-${process.pid}-`));

let failure = null;
try {
  assertReleaseMetadata();
  run('Web/Worker build', process.execPath, ['scripts/build.mjs']);
  run('Client regressions', process.execPath, ['--test', '--test-concurrency=4', ...clientTests]);
  run('Worker and private relay regressions', process.execPath, [
    '--test',
    'tests/test_worker.mjs',
    'tests/test_visible_formatting_worker.mjs',
    'tests/test_feeds_worker.mjs',
    'tests/test_performance_worker.mjs',
    'tests/test_security_worker.mjs',
    'tests/test_worker_upload_race.mjs',
    'tests/test_spotify_worker.mjs',
    'tests/test_appearance_worker.mjs',
    'tests/test_private_relay.mjs',
    'tests/test_dispute_worker.mjs',
    'tests/test_dispute_service.mjs',
  ]);
  run('Server regressions', python, ['-m', 'pytest', '-q', '-p', 'no:cacheprovider', '--basetemp', serverBaseTemp]);
  run('Patch integrity', 'git', ['diff', '--check']);
} catch (error) {
  failure = error;
} finally {
  console.log(`Server test artifacts retained at ${serverBaseTemp}`);
}

if (failure) {
  console.error(failure.message || failure);
  process.exit(failure.exitCode || 1);
}
console.log('\nStability gate passed.');
