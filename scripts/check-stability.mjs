import { existsSync, mkdirSync, readdirSync } from 'node:fs';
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
    console.error(`Stability gate stopped at "${label}"${detail}.`);
    process.exit(result.status || 1);
  }
};

const configuredPython = process.env.TAKT_PYTHON;
const virtualPython = resolve(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const python = configuredPython || (existsSync(virtualPython) ? virtualPython : (process.platform === 'win32' ? 'python' : 'python3'));
const serverBaseTemp = resolve(root, '.test-tmp', `pytest-${process.pid}`);
mkdirSync(dirname(serverBaseTemp), { recursive: true });

run('Client regressions', process.execPath, ['--test', ...clientTests]);
run('Web/Worker build', process.execPath, ['scripts/build.mjs']);
run('Worker and private relay regressions', process.execPath, [
  '--test',
  'tests/test_worker.mjs',
  'tests/test_performance_worker.mjs',
  'tests/test_private_relay.mjs',
]);
run('Server regressions', python, ['-m', 'pytest', '-q', '--basetemp', serverBaseTemp]);
run('Patch integrity', 'git', ['diff', '--check']);

console.log('\nStability gate passed.');
