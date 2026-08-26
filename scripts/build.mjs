import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(root, 'dist');
const templatePath = resolve(root, 'templates', 'messenger.html');

await rm(dist, { recursive: true, force: true });
await mkdir(resolve(dist, 'server'), { recursive: true });
await mkdir(resolve(dist, 'assets'), { recursive: true });

let html = await readFile(templatePath, 'utf8');
html = html
  .replaceAll("{{ url_for('messenger') }}", '/')
  .replace(/\{\{ url_for\('static', filename='css\/messenger\.css'\) \}\}\?v=[^\"']+/g, '/assets/messenger.css')
  .replace(/\{\{ url_for\('static', filename='js\/messenger\.js'\) \}\}\?v=[^\"']+/g, '/assets/messenger.js');

await cp(resolve(root, 'static', 'css', 'messenger.css'), resolve(dist, 'assets', 'messenger.css'));
await cp(resolve(root, 'static', 'js', 'messenger.js'), resolve(dist, 'assets', 'messenger.js'));

const headers = {
  'cache-control': 'no-store',
  'content-security-policy': "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'",
  'permissions-policy': 'geolocation=(), camera=(), microphone=(self), payment=(), usb=()',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff'
};

const worker = `const page = ${JSON.stringify(html)};
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/assets/')) {
      if (env.ASSETS) return env.ASSETS.fetch(request);
      return new Response('Not found', { status: 404 });
    }
    if (url.pathname !== '/' && url.pathname !== '/messenger') {
      return new Response('Not found', { status: 404 });
    }
    return new Response(page, { headers: ${JSON.stringify(headers)} });
  }
};
`;

await writeFile(resolve(dist, 'server', 'index.js'), worker, 'utf8');
console.log('Built Ticho site into dist/');
