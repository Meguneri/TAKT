import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(root, 'dist');
const templatePath = resolve(root, 'templates', 'messenger.html');
const workerPath = resolve(root, 'worker', 'index.mjs');
const stylesheetPath = resolve(root, 'static', 'css', 'messenger.css');
const clientScriptPath = resolve(root, 'static', 'js', 'messenger.js');
const faviconPath = resolve(root, 'static', 'icons', 'favicon.svg');

await rm(dist, { recursive: true, force: true });
await mkdir(resolve(dist, 'server'), { recursive: true });
await mkdir(resolve(dist, 'assets'), { recursive: true });

let html = await readFile(templatePath, 'utf8');
html = html
  .replaceAll("{{ url_for('messenger') }}", '/')
  .replace(/\{\{ url_for\('static', filename='css\/messenger\.css'\) \}\}\?v=([^\"']+)/g, '/assets/messenger.css?v=$1')
  .replace(/\{\{ url_for\('static', filename='js\/messenger\.js'\) \}\}\?v=([^\"']+)/g, '/assets/messenger.js?v=$1')
  .replace(/\{\{ url_for\('static', filename='icons\/favicon\.svg'\) \}\}\?v=([^\"']+)/g, '/assets/favicon.svg?v=$1');

const [stylesheet, clientScript, favicon] = await Promise.all([
  readFile(stylesheetPath, 'utf8'),
  readFile(clientScriptPath, 'utf8'),
  readFile(faviconPath, 'utf8'),
]);

await cp(stylesheetPath, resolve(dist, 'assets', 'messenger.css'));
await cp(clientScriptPath, resolve(dist, 'assets', 'messenger.js'));
await cp(faviconPath, resolve(dist, 'assets', 'favicon.svg'));

const headers = {
  'cache-control': 'no-store',
  'content-type': 'text/html; charset=utf-8',
  'content-security-policy': "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'",
  'permissions-policy': 'geolocation=(), camera=(self), microphone=(self), payment=(), usb=()',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff'
};

const worker = (await readFile(workerPath, 'utf8'))
  .replace('__PAGE_JSON__', JSON.stringify(html))
  .replace('__HEADERS_JSON__', JSON.stringify(headers))
  .replace('__STYLESHEET_JSON__', JSON.stringify(stylesheet))
  .replace('__CLIENT_SCRIPT_JSON__', JSON.stringify(clientScript))
  .replace('__FAVICON_JSON__', JSON.stringify(favicon));

await writeFile(resolve(dist, 'server', 'index.js'), worker, 'utf8');
console.log('Built Takt site into dist/');
