import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const read = path => readFileSync(new URL('../'+path, import.meta.url),'utf8');
const html = read('templates/messenger.html');
const icons = html.match(/<svg class="icon-sprite"[\s\S]*?<\/svg>/)[0];
const row = html.match(/<div class="composer-row">[\s\S]*?<\/div>/)[0];
const themes = ['aestryon','aurora','kda-firestar','cosmos','graphite','dark','light','#161427','#777777','#fcfdff','#f00000'];
const css = read('static/css/messenger.css');

// Isolate the real layout on a bright photo and on a black one without
// borrowing any contrast from the wallpaper, dimmer or blurred backdrop.
test('composer contrast, rendered icons and touch targets survive focus and theme changes', async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(() => browser.close());
  for (const width of [1280,390]) {
    const phone = width < 821;
    const page = await browser.newPage({viewport:{width,height:760},hasTouch:phone,reducedMotion:'reduce'});
    await page.route('**/*',route => route.request().isNavigationRequest()
      ? route.fulfill({contentType:'text/html',body:'<!doctype html><html><body></body></html>'}) : route.abort());
    await page.goto('https://fixture.test/');
    await page.setContent(`<!doctype html><html data-app-shell="native" data-native-platform="${phone?'android':'windows'}"
      data-mobile-wallpaper="akali" data-desktop-wallpaper="akali"><style>${css}
      * {transition:none!important;animation:none!important}
      .messenger-app .app-shell .chat-panel .composer {position:fixed;inset:20px 0 auto; background:linear-gradient(90deg,#fff,#000)!important}
      </style><body>${icons}<main class="messenger-app chat-open"><div class="app-shell">
      <section class="chat-panel"><footer class="composer">${row}</footer></section></div></main></body></html>`);
    await page.evaluate(() => {
      const send = document.querySelector('.send-button');
      send.disabled = false;
      send.setAttribute('aria-disabled','false');
      send.parentElement.classList.add('has-content');
      const editor = document.createElement('div');
      editor.className = 'takt-rich-editor'; editor.dataset.empty = 'true';
      editor.dataset.richEditor = ''; editor.dataset.placeholder = 'Сообщение';
      editor.contentEditable = 'true'; editor.hidden = true;
      document.querySelector('textarea').after(editor);
    });
    let reference;
    for (const theme of themes) {
      const id = width + '/' + theme;
      await page.evaluate(theme => {
        const root = document.documentElement, custom = theme.startsWith('#');
        root.dataset.theme = theme === 'light' ? 'light' : 'dark';
        if (['dark','light'].includes(theme)) delete root.dataset.themeVariant;
        else root.dataset.themeVariant = theme;
        if (custom) {
          delete window.TaktCustomAppearance;
          const palette = {id:'test',name:'Test',background:theme,accent:theme};
          localStorage.setItem('takt.custom-appearance.v1', JSON.stringify({themes:[palette],theme:palette.id}));
        }
      }, theme);
      if (theme.startsWith('#')) await page.addScriptTag({content:read('static/js/custom-appearance.js')});
      const info = await page.evaluate(() => {
        const row = document.querySelector('.composer-row');
        const controls = [...row.querySelectorAll('button')];
        const plain = row.querySelector('textarea'), rich = row.querySelector('[data-rich-editor]');
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d',{willReadFrequently:true});
        const rgb = (...layers) => {
          ctx.clearRect(0,0,1,1);
          for (const color of layers) {ctx.fillStyle = color;ctx.fillRect(0,0,1,1);}
          return [...ctx.getImageData(0,0,1,1).data];
        };
        const lum = rgb => rgb.slice(0,3).reduce((sum,v,i) => {
          v /= 255;
          return sum + [0.2126,0.7152,0.0722][i] * (v <= .04045 ? v/12.92 : ((v+.055)/1.055)**2.4);
        },.05);
        window.ratio = (a,b) => Math.max(lum(a),lum(b))/Math.min(lum(a),lum(b));
        const surface = () => getComputedStyle(row).backgroundColor;
        const background = surface(), ratios = [];
        for (const input of [plain,rich]) {
          plain.hidden = input !== plain; rich.hidden = input !== rich;
          input.focus();
          const style = getComputedStyle(input);
          const hint = getComputedStyle(input,input===plain?'::placeholder':'::before');
          const colors = [style.color,style.caretColor,hint.color,...controls.slice(0,2).map(el=>getComputedStyle(el).color)];
          if (surface() !== background) throw Error('Focus changed the composer surface');
          for (const wallpaper of ['white','black']) {
            ratios.push(...colors.map(color=>window.ratio(rgb(wallpaper,background),rgb(wallpaper,background,color))));
          }
          input.blur();
        }
        const r = row.getBoundingClientRect();
        const cells = controls.map(button => {
          const b=button.getBoundingClientRect(), i=button.querySelector('svg').getBoundingClientRect();
          return {w:b.width,h:b.height,radius:getComputedStyle(button).borderRadius,
            x:i.x-r.x,y:i.y-r.y,iw:i.width,ih:i.height,dx:i.x+i.width/2-b.x-b.width/2,dy:i.y+i.height/2-b.y-b.height/2};
        });
        return {ratios,geometry:[r.width,r.height,getComputedStyle(row).borderRadius,cells],cells};
      });
      reference ??= info.geometry;
      assert.deepEqual(info.geometry,reference,id);
      assert.ok(Math.min(...info.ratios)>=4.5,id+' '+JSON.stringify(info.ratios));
      const screenshot = await page.locator('.composer-row').screenshot({timeout:8000});
      const painted = await page.evaluate(async ({data,cells})=>{
        const img = new Image(); img.src='data:image/png;base64,'+data; await img.decode();
        const canvas=document.createElement('canvas'); canvas.width=img.width;canvas.height=img.height;
        const ctx=canvas.getContext('2d');ctx.drawImage(img,0,0);
        const rgba=ctx.getImageData(0,0,img.width,img.height).data;
        const pixel=(x,y)=>{const index=(Math.floor(y)*img.width+Math.floor(x))*4;return rgba.slice(index,index+3);};
        return cells.map(({x,y,iw,ih})=>{
          const base=pixel(x,y+ih/2);let count=0;
          for(let i=1;i<iw;i++)for(let j=1;j<ih;j++)if(window.ratio(base,pixel(x+i,y+j))>=3) count++;
          return count;
        });
      },{data:screenshot.toString('base64'),cells:info.cells});
      for (const [index,cell] of info.cells.entries()) {
        assert.ok(Math.abs(cell.dx)<=.5 && Math.abs(cell.dy)<=.5,id+' icon alignment');
        assert.ok(painted[index]>=18,id+' visible icon '+index+' '+JSON.stringify(painted));
        if (phone) assert.ok(cell.w>=44 && cell.h>=44,id+' touch target');
      }
    }
    await page.close();
  }
});
