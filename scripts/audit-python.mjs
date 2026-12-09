import { accessSync, constants, existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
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
  const browser = candidates.find(existsSync);
  if (browser || process.platform !== 'darwin') return browser;
  const cache = resolve(homedir(), 'Library/Caches/Takt-build/browser');
  if (!existsSync(cache)) return undefined;
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const versions = readdirSync(cache, {withFileTypes: true})
    .filter(entry => entry.isDirectory() && /^chrome-for-testing-(\d+\.){3}\d+$/.test(entry.name))
    .map(entry => entry.name).sort((a, b) => b.localeCompare(a, undefined, {numeric: true}));
  for (const version of versions) {
    const executable = resolve(cache, version, `chrome-mac-${arch}`, 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');
    try { accessSync(executable, constants.X_OK); return executable; }
    catch { /* Skip incomplete browser installations. */ }
  }
}
