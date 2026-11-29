import {readdirSync, readFileSync, writeSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {resolve, relative, isAbsolute} from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const useVerifiedReleaseReceipt = () => {
  const filename = process.env.TAKT_VERIFIED_RELEASE_RECEIPT;
  if (!filename) return false;
  try {
    const path = resolve(filename);
    const within = relative(resolve(root, '.build-temp'), path);
    if (!within || within.startsWith('..') || isAbsolute(within)) return false;
    const receipt = JSON.parse(readFileSync(path, 'utf8'));
    const age = Date.now() - Date.parse(receipt.passedAt);
    const version = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).version;
    if (receipt.schema !== 1 || receipt.nativeTests !== true || receipt.version !== version
        || !Number.isFinite(age) || age < -300000 || age > 3600000) return false;
    const revision = spawnSync('git', ['rev-parse', 'HEAD'], {cwd: root, encoding: 'utf8'});
    const status = spawnSync('git', ['status', '--porcelain', '--untracked-files=normal'], {cwd: root, encoding: 'utf8'});
    return revision.status === 0 && status.status === 0 && !status.stdout.trim()
      && /^[a-f0-9]{40}$/.test(receipt.commit) && receipt.commit === revision.stdout.trim();
  } catch { return false; }
};
if (useVerifiedReleaseReceipt()) {
  console.log('Client regressions already passed for this unchanged release commit.');
} else {
const tests = readdirSync(new URL('../tests/', import.meta.url))
  .filter(name => /^test_.*client\.mjs$/.test(name)).sort().map(name => `tests/${name}`);
// The complete suite can exceed three minutes on a busy Windows host.
// Keep the individual test deadline while giving the full run its own budget.
const result = spawnSync(process.execPath, ['--test', '--test-concurrency=4', '--test-timeout=180000', ...tests], {
  cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 300000, killSignal: 'SIGKILL',
});
if (result.error || result.status !== 0) {
  // CI pipes are asynchronous: process.exit would truncate the failing test
  // near the end of a large TAP report. Flush diagnostics before stopping.
  writeSync(2, result.stdout || '');
  writeSync(2, result.stderr || '');
  writeSync(2, `\nClient regression checks failed (status=${result.status}, signal=${result.signal}): ${result.error || 'see test report above'}\n`);
  process.exit(1);
}
console.log(`Client regression checks passed (${tests.length} test files).`);
}
