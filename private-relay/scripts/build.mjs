import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = resolve(root, 'dist');
await rm(output, { recursive: true, force: true });
await mkdir(resolve(output, 'server'), { recursive: true });
await mkdir(resolve(output, '.openai'), { recursive: true });
await writeFile(resolve(output, 'server', 'index.js'), await readFile(resolve(root, 'index.mjs')));
await cp(resolve(root, 'drizzle'), resolve(output, '.openai', 'drizzle'), { recursive: true });
await cp(resolve(root, '.openai', 'hosting.json'), resolve(output, '.openai', 'hosting.json'));

const worker = await import(`file:///${resolve(output, 'server', 'index.js').replaceAll('\\', '/')}`);
if (typeof worker.default?.fetch !== 'function') throw new Error('Relay Worker must export default.fetch');
console.log('Built isolated Takt private relay into private-relay/dist/');
