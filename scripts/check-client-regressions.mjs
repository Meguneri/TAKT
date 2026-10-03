import {readdirSync, writeSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const tests = readdirSync(new URL('../tests/', import.meta.url))
  .filter(name => /^test_.*client\.mjs$/.test(name)).sort().map(name => `tests/${name}`);
const result = spawnSync(process.execPath, ['--test', ...tests], {cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024});
if (result.error || result.status !== 0) {
  // CI pipes are asynchronous: process.exit would truncate the failing test
  // near the end of a large TAP report. Flush diagnostics before stopping.
  writeSync(2, result.stdout || '');
  writeSync(2, result.stderr || '');
  writeSync(2, `\nClient regression checks failed (status=${result.status}, signal=${result.signal}): ${result.error || 'see test report above'}\n`);
  process.exit(1);
}
console.log(`Client regression checks passed (${tests.length} test files).`);
