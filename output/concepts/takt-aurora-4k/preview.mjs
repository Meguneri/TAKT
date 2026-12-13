import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../../../scripts/audit-python.mjs';
import {readFile, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

const local = name => new URL(name, import.meta.url);
const path = name => fileURLToPath(local(name));
const template = await readFile(local('standalone.template.html'), 'utf8');
const source = await readFile(local('../../../static/js/aurora-scene.js'), 'utf8');
const file = local('Takt-Aurora-4K.html');
await writeFile(file, template.replace('/* AURORA_SCENE */', () => source));
if (process.argv.includes('build')) process.exit();
const browser = await chromium.launch({headless: true, executablePath:resolveAuditBrowser()});
const errors = [];
try {
  if (process.argv[2] !== 'inline') {
  const page = await browser.newPage({viewport:{width:1440,height:810}, reducedMotion:'reduce'});
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if(!r.url().startsWith('file:')) errors.push(r.url());});
  await page.goto(file.href);
  const shot = async (name, w, h) => {
    await page.setViewportSize({width:w,height:h});
    await page.waitForFunction(([w,h])=>{
      const c = document.querySelector('canvas');
      return c.width === w && c.height === h;
    },[w,h]);
    await page.screenshot({path:path(name+'.png')});
  };
  await shot('desktop',1440,810);
  await shot('phone',390,844);
  await shot('original-aspect',1480,1024);
  if (process.argv.includes('full')) {
    await shot('Takt-Aurora-3840x2160',3840,2160);
    const png = await readFile(local('Takt-Aurora-3840x2160.png'));
    assert.equal(png.readUInt32BE(16),3840);
    assert.equal(png.readUInt32BE(20),2160);
    console.log('PNG 3840x2160',png.length);
    await page.evaluate(() => {
      const original = CanvasRenderingContext2D.prototype.drawImage;
      window.times4k = [];
      CanvasRenderingContext2D.prototype.drawImage = function(...args) {
        if (this.canvas.isConnected && args[0].width === 3840 && args[0].height === 2160) times4k.push(performance.now());
        return original.apply(this,args);
      };
    });
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.mouse.move(200,80);
    await page.waitForTimeout(400);
    await page.mouse.move(3620,1410);
    await page.waitForTimeout(650);
    const stamps = await page.evaluate(()=>times4k);
    console.log('4K measured drawn frames/sec', (stamps.length-1)*1000/(stamps.at(-1)-stamps[0]));
    await page.emulateMedia({reducedMotion:'reduce'});
  }
  await page.setViewportSize({width:1280,height:720});
  await page.evaluate(() => {
    const {drawImage} = CanvasRenderingContext2D.prototype;
    window.stats = {times:[], stars:[]};
    CanvasRenderingContext2D.prototype.drawImage = function(...args) {
      if (this.canvas.isConnected) {
        if(args[0].width === 384 && args[0].height === 288) {
          const [, , , , , x,y,w,h] = args;
          stats.stars.push([x+w/2,y+h/2,w,this.globalAlpha]);
        } else if(args[0].width === this.canvas.width && args[0].height === this.canvas.height) {
          stats.stars = [];
          stats.times.push(performance.now());
        }
      }
      return drawImage.apply(this,args);
    };
  });
  await page.emulateMedia({reducedMotion:'no-preference'});
  await page.mouse.move(640,360);
  await page.waitForTimeout(550);
  const before = await page.evaluate(()=>stats.stars);
  await page.mouse.move(1255,677);
  await page.waitForTimeout(850);
  const after = await page.evaluate(()=>stats.stars);
  assert.ok(before.length > 1000);
  assert.equal(before.length,after.length);
  const fixed = [], moving = [];
  before.forEach(([x,y,,alpha],i)=>{
    const dx = x-after[i][0], dy = y-after[i][1];
    const entry = {dx,dy,twinkle:Math.abs(alpha-after[i][3])};
    (Math.hypot(dx,dy) < .001 ? fixed : moving).push(entry);
  });
  assert.ok(fixed.length > before.length*.65 && fixed.length < before.length*.85);
  assert.ok(moving.every(s=>s.dx>0 && s.dy>0));
  const offsets = moving.map(s=>s.dx);
  assert.ok(Math.max(...offsets)>25 && Math.min(...offsets)<5);
  for (const group of [fixed,moving]) assert.ok(group.some(s=>s.twinkle>.2));
  const times = await page.evaluate(()=>stats.times);
  console.log('Fixed stars',fixed.length,'moving stars',moving.length,'depth range',Math.min(...offsets),Math.max(...offsets),'fps',times.length*1000/(times.at(-1)-times[0]));
  await page.waitForTimeout(800);
  await page.screenshot({path:path('motion.png')});
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.waitForTimeout(200);
  const still = await page.evaluate(()=>stats.times.length);
  await page.mouse.move(12,100);
  await page.waitForTimeout(250);
  assert.equal(await page.evaluate(()=>stats.times.length),still);
  await page.close();
  }
  if (process.argv[3]) {
    const embed = await readFile(process.argv[3], 'utf8');
    for (const software of [false, true]) {
      const test = await browser.newPage({viewport:{width:software?320:736,height:450},hasTouch:true});
      test.on('pageerror',e=>errors.push(e.message));
      if(software) await test.addInitScript(()=>{window.OffscreenCanvas=undefined;});
      test.on('crash',()=>console.error('browser tab crashed'));
      await test.route('**/*',route=>route.fulfill({contentType:'text/html',body:
        route.request().url().endsWith('/sky') ? '<style>body{margin:0}</style>'+embed :
        '<style>body{margin:0}iframe{display:block;border:0;width:100%;height:100vh}</style><iframe sandbox="allow-scripts" src="/sky"></iframe>'}));
      await test.goto('http://127.0.0.1/preview');
      const area = test.frameLocator('iframe').locator('canvas');
      await area.waitFor();
      const inspect=()=>area.evaluate(c=>{
        const data = c.getContext('2d').getImageData(0,0,c.width,c.height).data;
        let bright = 0, sum = 0;
        for (let k=0;k<data.length;k+=4) {
          if(data[k+2]>215) bright++;
          sum+=data[k+1];
        }
        return [c.width,c.height,bright,sum,typeof OffscreenCanvas];
      });
      const t1=await inspect();
      await test.touchscreen.tap(286,88);
      await test.waitForTimeout(500);
      const t2=await inspect();
      assert.ok(t1[2]>450 && t1[3]!==t2[3]);
      assert.equal(t1[4],software?'undefined':'function');
      console.log('Inline',t1,t2);
      await area.screenshot({path:path(software?'software.png':'inline.png')});
      await test.close();
    }
  }
  assert.deepEqual(errors,[]);
} finally {
  await browser.close();
}
