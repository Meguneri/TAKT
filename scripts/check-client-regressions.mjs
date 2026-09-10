import {readdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const tests = readdirSync(new URL('../tests/', import.meta.url))
  .filter(name => /^test_.*client\.mjs$/.test(name)).sort().map(name => `tests/${name}`);
const result = spawnSync(process.execPath, ['--test', ...tests], {cwd: root, encoding: 'utf8'});
if (result.error || result.status !== 0) {
  process.stderr.write(result.stdout || '');
  process.stderr.write(result.stderr || String(result.error || 'Client regression checks failed'));
  process.exit(1);
}
console.log(`Client regression checks passed (${tests.length} test files).`);
