import { existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertReleaseMetadata } from './release-version.mjs';
import { releaseConcurrency, runAuditQueue } from './release-audit-queue.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const started = performance.now();

async function stage(label, work) {
  console.log('\n== ' + label + ' ==');
  const start = performance.now();
  await work();
  console.log('Passed: ' + label + ' (' + Math.round((performance.now() - start) / 1000) + 's)');
}

function run(label, command, args) {
  return stage(label, () => new Promise((done, fail) => {
    const child = spawn(command, args, {cwd: root, stdio: 'inherit', windowsHide: true});
    child.once('error', fail);
    child.once('close', (code, signal) => {
      if (code === 0) done();
      else fail(new Error(label + ' failed (' + (signal || code) + ').'));
    });
  }));
}

// A new gate always tests the current files. Only packaging after the gate may
// consume a receipt, never the gate that produces it.
delete process.env.TAKT_VERIFIED_RELEASE_RECEIPT;
assertReleaseMetadata();
const configuredPython = process.env.TAKT_PYTHON;
const virtualPython = resolve(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const python = configuredPython || (existsSync(virtualPython) ? virtualPython : (process.platform === 'win32' ? 'python' : 'python3'));
const serverTempRoot = resolve(root, '.test-tmp');
mkdirSync(serverTempRoot, { recursive: true });
const serverBaseTemp = mkdtempSync(resolve(serverTempRoot, `pytest-${process.pid}-`));

try {
  // Both entry points import the same editor and spelling generators. Run
  // them once, before any suite reads the generated assets.
  await stage('Web/Worker build', () => import('./build.mjs'));
  await run('Patch integrity', 'git', ['diff', '--check']);
  await run('Worker and private relay regressions', process.execPath, [
    '--test',
    'tests/test_worker.mjs',
    'tests/test_sites_worker.mjs',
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
  const native = process.argv.includes('--native');
  const client = () => stage(native ? 'Client regressions and native frontend preparation' : 'Client regressions',
    () => native ? import('./build-native-client.mjs') : import('./check-client-regressions.mjs'));
  const server = () => run('Server regressions', python, ['-m', 'pytest', '-q', '-p', 'no:cacheprovider', '--basetemp', serverBaseTemp]);
  // Wait for both children even on failure. Timing-sensitive browser audits
  // and serialized native tests must never compete with either suite.
  await runAuditQueue([client, server], task => task(), Math.min(2, releaseConcurrency()));
} finally {
  console.log(`Server test artifacts retained at ${serverBaseTemp}`);
}

console.log('\nStability gate passed in ' + Math.round((performance.now() - started) / 1000) + 's.');
