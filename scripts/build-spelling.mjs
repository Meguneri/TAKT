import { readFile, writeFile, mkdir, cp } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import nspell from 'nspell';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const destination = resolve(root, 'static/data/spelling');
await mkdir(destination, {recursive: true});
// Minimal acyclic word graph: share identical suffix subtrees, rather than
// retaining millions of word strings/affix objects in a mobile JS heap.
function compile(words) {
  const makeNode = () => ({ final: false, edges: new Map(), id: -1 });
  const start = makeNode(), unchecked = [], registry = new Map(), nodes = [];
  let previous = '';
  const minimize = (keep) => {
    while (unchecked.length > keep) {
      const [parent, code, child] = unchecked.pop();
      const key = `${Number(child.final)}|${[...child.edges].map(([c, n]) => `${c}:${n.id}`).join(',')}`;
      const existing = registry.get(key);
      if (existing) parent.edges.set(code, existing);
      else { child.id = nodes.length; nodes.push(child); registry.set(key, child); }
    }
  };
  for (const word of words) {
    let common = 0;
    while (common < word.length && common < previous.length && word[common] === previous[common]) common++;
    minimize(common);
    let node = common ? unchecked[common - 1][2] : start;
    for (let i = common; i < word.length; i++) {
      const child = makeNode(), code = word.charCodeAt(i);
      node.edges.set(code, child); unchecked.push([node, code, child]); node = child;
    }
    node.final = true; previous = word;
  }
  minimize(0); start.id = nodes.length; nodes.push(start);
  const edgeCount = nodes.reduce((sum, node) => sum + node.edges.size, 0);
  const edgeBase = 20 + (nodes.length + 1) * 4;
  const output = Buffer.alloc(edgeBase + edgeCount * 6);
  [0x50534b54, 1, nodes.length, edgeCount, start.id].forEach((value, i) => output.writeUInt32LE(value, i * 4));
  let index = 0;
  for (const node of nodes) {
    output.writeUInt32LE(index * 2 + Number(node.final), 20 + node.id * 4);
    for (const [code, child] of node.edges) {
      output.writeUInt16LE(code, edgeBase + index * 6); output.writeUInt32LE(child.id, edgeBase + index * 6 + 2); index++;
    }
  }
  output.writeUInt32LE(index * 2, 20 + nodes.length * 4);
  return output;
}

const manifest = {};
for (const language of ['ru', 'en']) {
  const base = resolve(root, 'node_modules', `dictionary-${language}`);
  const [aff, dic, compiler] = await Promise.all([readFile(resolve(base, 'index.aff')), readFile(resolve(base, 'index.dic')), readFile(fileURLToPath(import.meta.url))]);
  const supplementBytes = language === 'ru' ? await readFile(resolve(destination, 'ru-supplement.json')) : Buffer.alloc(0);
  const fingerprint = createHash('sha256').update(aff).update(dic).update(compiler).update(supplementBytes).update('nspell-2.1.5').digest('hex');
  const target = resolve(destination, `${language}.bin`);
  let previous;
  try { previous = JSON.parse(await readFile(resolve(destination, 'manifest.json'), 'utf8'))[language]; } catch {}
  let existing;
  try { existing = await readFile(target); } catch {}
  if (previous?.fingerprint === fingerprint && existing && previous.sha256 === createHash('sha256').update(existing).digest('hex')) {
    manifest[language] = previous;
  } else {
    const spell = nspell({aff, dic});
    const supplement = language === 'ru' ? JSON.parse(supplementBytes.toString('utf8')) : null;
    const extraWords = supplement ? [
      ...supplement.words,
      ...supplement.particleBases.flatMap(base => ['то', 'нибудь', 'либо'].map(particle => `${base}-${particle}`)),
      ...supplement.koeBases.map(base => `кое-${base}`),
    ] : [];
    const words = [...new Set([...Object.keys(spell.data).filter(word => spell.correct(word)), ...extraWords].map(word => word.normalize('NFC').toLowerCase()))].sort();
    const output = compile(words);
    await writeFile(target, output);
    manifest[language] = {fingerprint, words: words.length, bytes: output.length, sha256: createHash('sha256').update(output).digest('hex')};
    console.log(`Spelling ${language}: ${words.length} forms, ${output.length} bytes`);
  }
  await cp(resolve(base, 'license'), resolve(destination, `LICENSE-${language}.txt`));
}
await cp(resolve(root, 'node_modules/nspell/license'), resolve(destination, 'LICENSE-nspell.txt'));
await writeFile(resolve(destination, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
await build({entryPoints: [resolve(root, 'static/js/spelling-worker-source.mjs')], outfile: resolve(root, 'static/js/spelling-worker.js'), bundle: true, format: 'iife', platform: 'browser', target: ['es2020'], minify: true, legalComments: 'inline'});
