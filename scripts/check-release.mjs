import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

if (process.env.TAKT_RELEASE_SKIP_BROWSER_GATE) {
  throw new Error('TAKT_RELEASE_SKIP_BROWSER_GATE is not supported: the P0 browser gate cannot be skipped for a stable package.');
}

const run = (label, script) => {
  console.log(`\n== ${label} ==`);
  const result = spawnSync(process.execPath, [resolve(root, 'scripts', script)], {
    cwd: root,
    env: process.env,
    stdio: 'inherit',
  });
  if (result.error || result.status !== 0) {
    const detail = result.error ? `: ${result.error.message}` : '';
    throw new Error(`Release gate stopped at "${label}"${detail}.`);
  }
};

run('Shared stability checks', 'check-stability.mjs');
run('P0 browser delivery, avatar and resource audit', 'audit-performance.mjs');
run('Responsive, theme and 200 percent text audit', 'audit-responsive-release.mjs');
run('Motion, offline queue and connection recovery audit', 'audit-motion.mjs');
run('Mobile swipe feedback and immediate reopening audit', 'audit-swipe-reopen.mjs');
run('Status card placement, modal and dismissal audit', 'audit-toasts.mjs');
console.log('\nRelease gate passed.');
