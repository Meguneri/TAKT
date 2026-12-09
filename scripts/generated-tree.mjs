import {lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync} from 'node:fs';
import {dirname, isAbsolute, relative, resolve, sep} from 'node:path';

function walk(directory, onFile, onDirectory, include = () => true) {
  for (const entry of readdirSync(directory, {withFileTypes: true})) {
    const path = resolve(directory, entry.name);
    if (!include(path)) continue;
    if (entry.isDirectory()) {
      walk(path, onFile, onDirectory, include);
      onDirectory(path);
    } else if (entry.isFile()) onFile(path);
    else throw new Error(`Unexpected entry in generated assets: ${path}`);
  }
}

// Only use for dedicated, fully reproducible output directories. Each build
// enumerates its inputs and removes obsolete output files by exact pathname.
export async function syncGeneratedTree(directory, produce) {
  const lock = `${directory}.build-lock`;
  mkdirSync(lock);
  try {
    mkdirSync(directory, {recursive: true});
    if (!lstatSync(directory).isDirectory()) throw new Error(`Invalid build directory: ${directory}`);
    const obsolete = new Set();
    const folders = [];
    walk(directory, path => obsolete.add(path), path => folders.push(path));

    const write = (target, data, encoding) => {
      const path = resolve(target);
      const rel = relative(directory, path);
      if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error(`Output escaped ${directory}`);
      const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data, encoding);
      if (obsolete.delete(path) && bytes.equals(readFileSync(path))) return;
      mkdirSync(dirname(path), {recursive: true});
      const temporaryPath = `${path}.build-${process.pid}`;
      writeFileSync(temporaryPath, bytes, {flag: 'wx'});
      try { renameSync(temporaryPath, path); }
      catch (error) { unlinkSync(temporaryPath); throw error; }
    };
    const copy = (source, target, {recursive = false, filter} = {}) => {
      if (recursive) walk(source, path => write(resolve(target, relative(source, path)), readFileSync(path)), () => {}, filter);
      else write(target, readFileSync(source));
    };

    await produce({copy, write});
    for (const path of obsolete) unlinkSync(path);
    for (const path of folders) if (!readdirSync(path).length) rmdirSync(path);
  } finally { rmdirSync(lock); }
}
