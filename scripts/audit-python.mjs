import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

export function resolveAuditPython(root) {
  if (process.env.TAKT_PYTHON) return process.env.TAKT_PYTHON;
  const virtualPython = resolve(root, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python');
  if (existsSync(virtualPython)) return virtualPython;
  return process.platform === 'win32' ? 'python' : 'python3';
}

export function resolveAuditBrowser() {
  if (process.env.TAKT_BROWSER) return process.env.TAKT_BROWSER;
  const candidates = process.platform === 'win32'
    ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe']
    : process.platform === 'darwin'
      ? ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
      : ['/usr/bin/microsoft-edge', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
  return candidates.find(existsSync);
}
