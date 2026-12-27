import { readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = new URL('../styles/messenger/', import.meta.url);
const output = new URL('../static/css/messenger.css', import.meta.url);

async function assembleMessengerStyles() {
  // File order preserves the existing cascade in the single shipped stylesheet.
  const files = (await readdir(source)).filter(name => name.endsWith('.css')).sort();
  if (!files.length) throw new Error('No messenger stylesheet modules found');
  return Buffer.concat(await Promise.all(files.map(file => readFile(new URL(file, source)))));
}

export async function verifyMessengerStyles() {
  const [assembled, shipped] = await Promise.all([assembleMessengerStyles(), readFile(output)]);
  if (!assembled.equals(shipped)) {
    throw new Error('Messenger stylesheet is out of date. Run npm run build:styles and commit the generated stylesheet.');
  }
  return assembled.toString('utf8');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length === 2) await writeFile(output, await assembleMessengerStyles());
  else if (process.argv.length === 3 && process.argv[2] === '--check') await verifyMessengerStyles();
  else throw new Error('Usage: node scripts/build-messenger-css.mjs [--check]');
}
