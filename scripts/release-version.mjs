import {readFileSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = name => readFileSync(resolve(root, name), 'utf8');
const files = ['package.json', 'package-lock.json', 'src-tauri/tauri.conf.json', 'src-tauri/Cargo.toml', 'src-tauri/Cargo.lock'];
const cargoBlock = /(^name\s*=\s*"takt"\r?\nversion\s*=\s*")([^"]+)"/m;
const valid = /^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){2}$/;

// Enumerate individual paths, never a whole untracked directory. Only untracked
// draft notes and exported design previews outside all build inputs are inert.
export function isReleaseTreeClean(status) {
  return status.split(/\r?\n/).every(line => !line ||
    /^\?\? (?:docs\/[\w.-]+\.md|output\/(?:concepts|emoji-packs)\/[\w./-]+\.(?:html|png|txt|zip))$/.test(line));
}

export function assertReleaseMetadata(load = read) {
  const packageJson = JSON.parse(load('package.json'));
  const npmLock = JSON.parse(load('package-lock.json'));
  const tauriConfig = JSON.parse(load('src-tauri/tauri.conf.json'));
  const versions = [
    packageJson.version, npmLock.version, npmLock.packages?.['']?.version, tauriConfig.version,
    load('src-tauri/Cargo.toml').match(cargoBlock)?.[2],
    load('src-tauri/Cargo.lock').match(cargoBlock)?.[2],
  ];
  if (!versions.every(value => typeof value === 'string' && valid.test(value))) {
    throw new Error('Invalid release metadata version: ' + versions.join(', '));
  }
  if (!versions.every(value => value === versions[0])) {
    throw new Error('Release metadata versions differ: ' + versions.join(', '));
  }
  return versions[0];
}

export function planReleaseVersion(next, load = read) {
  const current = assertReleaseMetadata(load);
  const order = version => version.split('.').reduce((n, part) => n * 1000 + Number(part), 0);
  if (!valid.test(next) || order(next) <= order(current)) throw new Error('Expected a newer version than ' + current);
  const changes = {};
  for (const name of files) {
    let text = load(name);
    if (name.endsWith('.json')) {
      text = text.replace(/^(  "version":\s*")[^"]+"/m, (_, prefix) => prefix + next + '"');
      if (name === 'package-lock.json') {
        text = text.replace(/("packages":\s*\{\s*"":\s*\{[^{}]*?"version":\s*")[^"]+"/, (_, prefix) => prefix + next + '"');
      }
    } else {
      text = text.replace(cargoBlock, (_, prefix) => prefix + next + '"');
    }
    changes[name] = text;
  }
  if (assertReleaseMetadata(name => changes[name]) !== next) throw new Error('Incomplete release metadata update');
  return changes;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [next, flag, ...rest] = process.argv.slice(2);
  if (!next || (flag !== undefined && flag !== '--dry-run') || rest.length) {
    throw new Error('Usage: node scripts/release-version.mjs X.Y.Z [--dry-run]');
  }
  const before = Object.fromEntries(files.map(name => [name, read(name)]));
  const changes = planReleaseVersion(next, name => before[name]);
  if (!flag) {
    const written = [];
    try {
      for (const name of files) {
        if (read(name) !== before[name]) throw new Error('File changed during version update: ' + name);
        written.push(name);
        writeFileSync(resolve(root, name), changes[name]);
      }
      assertReleaseMetadata();
    } catch (error) {
      for (const name of written.reverse()) writeFileSync(resolve(root, name), before[name]);
      throw error;
    }
  }
  console.log((flag ? 'Dry run' : 'Prepared') + ' ' + next + ' in ' + files.join(', '));
}
