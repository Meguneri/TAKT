import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

export function resolveAuditPython(root) {
  if (process.env.TAKT_PYTHON) return process.env.TAKT_PYTHON;
  const virtualPython = resolve(root, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python');
  if (existsSync(virtualPython)) return virtualPython;
  return process.platform === 'win32' ? 'python' : 'python3';
}
