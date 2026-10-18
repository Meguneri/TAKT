import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from './audit-python.mjs';
const root = new URL('../docs/concepts/takt-hots-emotes/', import.meta.url);
const heroes = JSON.parse(await readFile(new URL('heroes-full.json', root), 'utf8'));
const legacy = new Set(['murky','abathur','lili','arthas','diablo','illidan']);
const added = [heroes.find(([id])=>id==='fenix'), ...heroes.filter(([id])=>id!=='fenix'&&!legacy.has(id))];
await mkdir(new URL('assets/reference/boards/',root),{recursive:true});
const browser = await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
try {
  const page = await browser.newPage({viewport:{width:1200,height:900},deviceScaleFactor:1});
  const groups=[];
  for(let offset=0;offset<added.length;offset+=12){
    const group=added.slice(offset,offset+12);
    const number=String(groups.length+1).padStart(2,'0');
    if(process.argv[2] && process.argv[2]!==number) {groups.push({number,heroes:group});continue;}
    const cells=await Promise.all(group.map(async ([id,ru,en],index)=>{
      let bytes;
      try {bytes=await readFile(new URL(`assets/reference/${id}-portrait.png`,root));}
      catch {bytes=await readFile(new URL(`assets/original/${id}-0.png`,root));}
      return `<article><img src="data:image/png;base64,${bytes.toString('base64')}"><b>${index+1}. ${en}</b><small>${ru}</small></article>`;
    }));
    await page.setContent(`<style>*{box-sizing:border-box}body{margin:0;background:#211c32;color:#fff;font:20px Arial}main{display:grid;grid-template-columns:repeat(4,300px);grid-auto-rows:300px}article{display:grid;justify-items:center;align-content:center;gap:6px;border:1px solid #554968}img{width:220px;height:220px;object-fit:contain}small{font-size:14px;color:#c6b9da}</style><main>${cells.join('')}</main>`);
    await page.evaluate(()=>Promise.all([...document.images].map(image=>image.decode())));
    const file=new URL(`assets/reference/boards/heroes-${number}.png`,root);
    await page.screenshot({path:file.pathname.replace(/^\/(\w:)/,'$1')});
    groups.push({number,heroes:group});
  }
  await writeFile(new URL('sticker-groups.json',root),JSON.stringify(groups,null,2)+'\n');
  console.log(JSON.stringify({groups:groups.length,heroes:added.length}));
}finally{await browser.close();}
