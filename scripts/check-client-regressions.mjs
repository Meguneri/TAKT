import {readdirSync, readFileSync, writeSync} from 'node:fs';
import {execFile, spawnSync} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {resolve, relative, isAbsolute} from 'node:path';
import {isReleaseTreeClean} from './release-version.mjs';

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
    const status = spawnSync('git', ['status', '--porcelain', '--untracked-files=all'], {cwd: root, encoding: 'utf8'});
    return revision.status === 0 && status.status === 0 && isReleaseTreeClean(status.stdout)
      && /^[a-f0-9]{40}$/.test(receipt.commit) && receipt.commit === revision.stdout.trim();
  } catch { return false; }
};
if (useVerifiedReleaseReceipt()) {
  console.log('Client regressions already passed for this unchanged release commit.');
} else if (process.env.TAKT_VERIFIED_RELEASE_RECEIPT) {
  throw new Error('Release inputs or receipt changed. Run the full release gate again.');
} else {
  const tests = readdirSync(new URL('../tests/', import.meta.url))
    .filter(name => /^test_.*client\.mjs$/.test(name)).sort().map(name => 'tests/' + name);
  if (!tests.length) throw new Error('No client regression tests found.');
  try {
    // Isolate timing checks and the long multi-viewport dispute flow from competing browsers.
    const timings = new Set(['tests/test_background_restart_client.mjs', 'tests/test_aurora_render_client.mjs',
      'tests/test_media_crossfade_client.mjs', 'tests/test_media_upgrade_handoff_client.mjs', 'tests/test_dispute_ui_client.mjs']);
    // Cold macOS browsers can take over five minutes across the whole suite.
    const longSuite = process.platform === 'darwin' || process.env.TAKT_SLOW_CI === '1';
    const deadline = Date.now() + (longSuite ? 1800000 : 300000);
    // macOS renders 93 sticker screenshots and dozens of independent browser
    // contexts in these suites. Run them without competing with four browsers.
    const heavy = new Set(process.platform === 'darwin' ? [
      'tests/test_admin_client.mjs', 'tests/test_hots_packs_client.mjs',
      'tests/test_long_names_client.mjs', 'tests/test_theme_geometry_client.mjs',
    ] : []);
    const run = async (files, concurrency, extended = false) => {
      if (!files.length) return;
      const timeout = deadline - Date.now();
      if (timeout <= 0) throw new Error('Client regression deadline reached');
      await promisify(execFile)(process.execPath, ['--test', '--test-concurrency=' + concurrency, extended || process.env.TAKT_SLOW_CI === '1' ? '--test-timeout=600000' : '--test-timeout=180000', ...files], {
        cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout, killSignal: 'SIGKILL', windowsHide: true,
      });
    };
    await run(tests.filter(file => timings.has(file)), 1);
    console.log('Isolated client timing checks passed. Running remaining client tests.');
    await run(tests.filter(file => heavy.has(file)), 2, true);
    await run(tests.filter(file => !timings.has(file) && !heavy.has(file)), 4);
  } catch (error) {
    // Let the parent await its other checks. Keep the failing test in the CI log.
    // CI can truncate a large TAP dump before later failures appear.
    const failures = error.stdout?.match(/^[ \t]*(?:not ok |✖ ).+(?:\n[^\n]{0,500}){0,14}/gm);
    if (failures?.length) writeSync(2, failures.join('\n') + '\n');
    writeSync(2, error.stdout || '');
    writeSync(2, error.stderr || '');
    throw new Error('Client regression checks failed: ' + (error.signal || error.code || error.message));
  }
  console.log('Client regression checks passed (' + tests.length + ' test files).');
}
