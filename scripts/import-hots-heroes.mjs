// Pinned, unmodified game artwork. Re-runs verify existing bytes before reusing them.
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const root = new URL('../docs/concepts/takt-hots-emotes/', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('original-manifest.json', root), 'utf8'));
const heroes = JSON.parse(await readFile(new URL('heroes-full.json', root), 'utf8'));
const response = await fetch(`https://api.github.com/repos/${manifest.sourceRepository}/git/trees/${manifest.sourceCommit}?recursive=1`);
if (!response.ok) throw Error(`Source tree: ${response.status}`);
const tree = (await response.json()).tree;
const files = new Map(tree.map(item => [item.path, item]));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const download = async item => {
  const url = `https://raw.githubusercontent.com/${manifest.sourceRepository}/${manifest.sourceCommit}/${item.path}`;
  const response = await fetch(url);
  if (!response.ok) throw Error(`${response.status}: ${item.path}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex') !== item.sha) throw Error(`Source hash mismatch: ${item.path}`);
  return {bytes, url};
};
await mkdir(new URL('assets/reference/', root), {recursive: true});
const jobs = heroes.map(([id, name]) => async () => {
  for (let index = 0; index < 10; index++) {
    const path = `heroesimages/emoticons/storm_emoji_${id}_sheet_${index}.png`;
    const source = files.get(path);
    if (!source) throw Error(`Missing game emoji: ${path}`);
    const existing = manifest.files.find(item => item.hero === id && item.textureIndex === index);
    if (existing) {
      try {if (hash(await readFile(new URL(existing.file, root))) === existing.sha256) continue;} catch {}
    }
    const {bytes, url} = await download(source);
    const file = `assets/original/${id}-${index}.png`;
    await writeFile(new URL(file, root), bytes);
    manifest.files = manifest.files.filter(item => !(item.hero === id && item.textureIndex === index));
    manifest.files.push({hero:id,name,textureIndex:index,file,sourcePath:path,sourceUrl:url,gitSha:source.sha,sha256:hash(bytes),width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20),bytes:bytes.length});
  }
  const portrait = files.get(`heroesimages/heroportraits/storm_ui_glues_draft_portrait_${id}.png`);
  if (portrait) {
    const {bytes, url} = await download(portrait);
    await writeFile(new URL(`assets/reference/${id}-portrait.png`, root), bytes);
    await writeFile(new URL(`assets/reference/${id}-portrait-source.json`, root), JSON.stringify({sourceUrl:url,gitSha:portrait.sha},null,2)+'\n');
  }
});
await Promise.all(Array.from({length: 6}, async () => {while (jobs.length) await jobs.shift()();}));
// Keep all previous entries and their order; append new heroes deterministically.
const previous = new Map(manifest.files.map(item => [`${item.hero}-${item.textureIndex}`, item]));
const legacy = ['abathur','arthas','diablo','illidan','lili','murky'];
manifest.files = [...legacy, ...heroes.map(([id]) => id).filter(id => !legacy.includes(id))]
  .flatMap(id => Array.from({length:10}, (_,index) => previous.get(`${id}-${index}`)));
if (manifest.files.some(item => !item) || manifest.files.length !== heroes.length*10) throw Error('Incomplete hero import');
await writeFile(new URL('original-manifest.json',root), JSON.stringify(manifest,null,2)+'\n');
console.log(JSON.stringify({heroes:heroes.length,originalEmojis:manifest.files.length}));
