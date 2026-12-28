// Cargo records the build script's stdout, but does not track every file it
// generated in OUT_DIR. macOS can evict those files from ~/Library/Caches.
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, renameSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const regular = path => lstatSync(path, {throwIfNoEntry:false})?.isFile();
const localDir = path => existsSync(path) && realpathSync(path) === path;

// Cargo may record /var/... while the caller passes /private/var/...
// Resolve only the target root. The unit layout below it must match exactly,
// even when the entire out directory has gone missing.
function matchesOut(dir, root, profile, name) {
  const target = resolve(dir, '../../../..');
  if (dir !== join(target, profile, 'build', name, 'out')) return false;
  try {
    return target === root || realpathSync(target) === root;
  } catch {
    return false;
  }
}

function missingManifest(output, root, profile, name) {
  const out = join(root, profile, 'build', name, 'out');
  for (const line of output.split(/\r?\n/)) {
    const match = /^cargo:{1,2}core(?::[\w-]+)?__CORE_PLUGIN___PERMISSION_FILES_PATH=(.+)$/.exec(line);
    if (!match) continue;
    const recordedOut = dirname(match[1]);
    const file = basename(match[1]);
    if (!/^tauri-core(?:-[\w-]+)?-permission-files$/.test(file) ||
        !matchesOut(recordedOut, root, profile, name)) continue;
    const manifest = join(out, file);
    if (!regular(manifest)) return file;
    try {
      const entries = JSON.parse(readFileSync(manifest, 'utf8'));
      if (!Array.isArray(entries)) return file;
      for (const path of entries) {
        if (typeof path !== 'string') return file;
        const absolute = resolve(path);
        const child = absolute.startsWith(recordedOut + sep) ? out + absolute.slice(recordedOut.length) : absolute;
        if (!child.startsWith(out + sep) || !localDir(dirname(child)) || !regular(child)) return file;
      }
    } catch {
      return file;
    }
  }
}

// Invalidate only the completion marker of a demonstrably broken Tauri unit.
// Keep its marker for diagnosis and let Cargo regenerate the permissions itself.
export function checkTauriPermissions(target, repair = false) {
  const issues = [];
  if (!existsSync(target)) return issues;
  const root = realpathSync(target);
  for (const profile of ['debug', 'release']) {
    const build = join(root, profile, 'build');
    if (!localDir(build)) continue;
    for (const name of readdirSync(build)) {
      if (!/^tauri-[a-f0-9]{16}$/.test(name)) continue;
      const unit = join(build, name);
      const output = join(unit, 'output');
      const fingerprint = join(root, profile, '.fingerprint', name);
      const marker = join(fingerprint, 'run-build-script-build-script-build');
      if (!localDir(unit) || !localDir(fingerprint) || !regular(marker) || !regular(output)) continue;
      if (lstatSync(join(unit, 'out'), {throwIfNoEntry:false})?.isSymbolicLink()) continue;
      const file = missingManifest(readFileSync(output, 'utf8'), root, profile, name);
      if (!file) continue;
      issues.push({profile, name, file});
      if (repair) renameSync(marker, marker + '.before-repair-' + randomUUID());
    }
  }
  return issues;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [flag, target] = process.argv.slice(2);
  if (!['--check', '--repair'].includes(flag) || !target) throw new Error('Expected --check or --repair and Cargo target directory');
  for (const {profile, name, file} of checkTauriPermissions(target, flag === '--repair')) {
    console.log('Tauri', profile, name, '·', file, flag === '--repair' ? '· Cargo пересоздаст файл' : '· требуется восстановление');
  }
}
