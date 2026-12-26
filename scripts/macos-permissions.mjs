// Cargo records the build script's stdout, but does not track every file it
// generated in OUT_DIR. macOS can evict those files from ~/Library/Caches.
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, renameSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

const regular = path => lstatSync(path, {throwIfNoEntry:false})?.isFile();
const localDir = path => existsSync(path) && realpathSync(path) === path;

function missingManifest(output, unit) {
  for (const line of output.split(/\r?\n/)) {
    const match = /^cargo:{1,2}core(?::[\w-]+)?__CORE_PLUGIN___PERMISSION_FILES_PATH=(.+)$/.exec(line);
    if (!match) continue;
    const manifest = match[1];
    if (dirname(manifest) !== join(unit, 'out') ||
        !/^tauri-core(?:-[\w-]+)?-permission-files$/.test(basename(manifest))) continue;
    if (!regular(manifest)) return basename(manifest);
    try {
      const entries = JSON.parse(readFileSync(manifest, 'utf8'));
      if (!Array.isArray(entries) || entries.some(path => typeof path !== 'string' ||
          !resolve(path).startsWith(join(unit, 'out') + sep) || !regular(path))) return basename(manifest);
    } catch {
      return basename(manifest);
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
      const file = missingManifest(readFileSync(output, 'utf8'), unit);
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
