import {createHash} from 'node:crypto';
import {lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';

// Never rely on mtimes. Include names, boundaries, and empty directories so a
// removed or additional file cannot hide in a previously built application.
export function assetFingerprint(root, paths, profile) {
  const hash = createHash('sha256').update(JSON.stringify(profile));
  function visit(name) {
    const path = resolve(root, name);
    const stat = lstatSync(path);
    if (stat.isDirectory()) {
      hash.update(JSON.stringify(['dir', name]));
      for (const child of readdirSync(path).sort()) visit(name + '/' + child);
    } else if (stat.isFile()) {
      const bytes = readFileSync(path);
      hash.update(JSON.stringify(['file', name, bytes.length])).update(bytes);
    } else {
      throw new Error('Unexpected link or special native asset: ' + path);
    }
  }
  paths.forEach(visit);
  return hash.digest('hex');
}

export function reusableOutput(output, manifest, inputs) {
  try {
    const cached = JSON.parse(readFileSync(manifest, 'utf8'));
    return cached.inputs === inputs && cached.output === assetFingerprint(output, ['.'], 'output');
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return false;
    throw error;
  }
}

export function saveOutput(output, manifest, inputs) {
  const record = {inputs, output: assetFingerprint(output, ['.'], 'output')};
  mkdirSync(dirname(manifest), {recursive: true});
  const staged = manifest + '.' + process.pid;
  writeFileSync(staged, JSON.stringify(record));
  renameSync(staged, manifest);
}
