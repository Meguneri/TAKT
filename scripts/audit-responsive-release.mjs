import { closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = resolve(process.env.TAKT_AUDIT_OUTPUT
  || resolve(root, 'output/ui-audit', `responsive-${new Date().toISOString().replaceAll(':', '-')}`));
mkdirSync(output, { recursive: true });
const python = process.env.TAKT_PYTHON
  || resolve(root, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python');
if (!existsSync(python)) throw new Error(`Python environment is unavailable: ${python}`);

const port = await new Promise((resolvePort) => {
  const socket = createServer();
  socket.listen(0, '127.0.0.1', () => {
    const selected = socket.address().port;
    socket.close(() => resolvePort(selected));
  });
});
const env = {
  ...process.env,
  TAKT_AUDIT_FIXTURE: output,
  TAKT_AUDIT_OUTPUT: output,
  TAKT_AUDIT_URL: `http://127.0.0.1:${port}/`,
  TAKT_DATABASE: resolve(output, 'audit.sqlite3'),
  TAKT_UPLOAD_FOLDER: resolve(output, 'uploads'),
  TAKT_BACKUP_FOLDER: resolve(output, 'backups'),
  TAKT_HOST: '127.0.0.1',
  PORT: String(port),
  TAKT_DEMO_MODE: '1',
  TAKT_PRODUCTION: '0',
  TAKT_COOKIE_SECURE: '0',
};
const seed = spawnSync(python, [resolve(root, 'scripts/seed-performance.py')], {
  cwd: root, env, encoding: 'utf8', windowsHide: true,
});
if (seed.status !== 0) throw new Error(seed.stderr || seed.stdout || 'Could not seed responsive audit data.');

const log = openSync(resolve(output, 'server.log'), 'w');
const server = spawn(python, [resolve(root, 'scripts/run-audit-server.py')], {
  cwd: root, env, stdio: ['pipe', log, log], windowsHide: true,
});
closeSync(log);
let failure = null;
try {
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      if ((await fetch(`${env.TAKT_AUDIT_URL}api/version`)).ok) { ready = true; break; }
    } catch {}
    if (server.exitCode !== null) throw new Error('Responsive audit server exited during startup.');
    await new Promise((done) => setTimeout(done, 100));
  }
  if (!ready) throw new Error('Responsive audit server did not become ready.');
  const audit = spawnSync(process.execPath, [resolve(root, 'scripts/audit-responsive.mjs')], {
    cwd: root, env, stdio: 'inherit', windowsHide: true,
  });
  if (audit.error || audit.status !== 0) throw audit.error || new Error('Responsive audit failed.');
} catch (error) {
  failure = error;
} finally {
  server.stdin.end();
  await new Promise((done) => server.exitCode !== null ? done() : server.once('exit', done));
}
if (failure) throw failure;
