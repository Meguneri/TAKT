import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const root = new URL('../',import.meta.url);
const css = readFileSync(new URL('static/css/messenger.css', root), 'utf8');
const template = readFileSync(new URL('templates/messenger.html', root), 'utf8');
const colors = [...template.matchAll(/data-message-color-choice="([^"]+)"/g)].map(match => match[1]);
const themes = ['dark','light','graphite','cosmos','aurora','kda-firestar','aestryon'];
// Personal themes mount on the dark art shell even for pale surfaces. Use
// the real palette picker logic, including its legibility fallback.
async function customThemes(browser) {
  const page=await browser.newPage();
  await page.route('http://takt.test/',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html></html>'}));
  await page.goto('http://takt.test/');
  const profiles={};
  const pairs=[
    ['#101318','#8edcff'], ['#371d25','#bc6569'], ['#101318','#171514'],
    ['#f2edf9','#5f37b1'], ['#fafafa','#f1f4fc'], ['#969696','#d3542e'],
    ['#000000','#ffffff'], ['#ffffff','#000000'], ['#777777','#767676'],
  ];
  for(const [background,accent] of pairs) {
    const id=background+'-'+accent;
    await page.evaluate(theme=>{
      delete globalThis.TaktCustomAppearance;
      localStorage.setItem('takt.custom-appearance.v1',JSON.stringify({theme:theme.id,themes:[theme]}));
    },{background,accent,id,name:'Test'});
    await page.addScriptTag({content:readFileSync(new URL('static/js/custom-appearance.js',root),'utf8')});
    profiles[id]=await page.evaluate(()=>({style:document.documentElement.style.cssText,attrs:{...document.documentElement.dataset}}));
    assert.equal(profiles[id].attrs.customTheme,id);
  }
  await page.close();
  return profiles;
}

const luminance = rgb => rgb.map(n => n/255).map(n => n <= .04045 ? n/12.92 : ((n+.055)/1.055)**2.4)
  .reduce((sum,n,i) => sum + n * [.2126,.7152,.0722][i], 0);
function contrast(a,b) {
  const [light,dark] = [luminance(a), luminance(b)].sort((a,b) => b-a);
  return (light+.05)/(dark+.05);
}

test('quote contrast follows the owner of the reply in every theme and outgoing colour', async t => {
  assert.ok(colors.length >= 14 && colors.includes('auto'));
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(() => browser.close());
  const personal=await customThemes(browser);
  const page = await browser.newPage({viewport:{width:1280, height:760}, reducedMotion:'reduce'});
  await page.setContent(`<!doctype html><style>${css}
    * {transition:none!important; animation:none!important}
    #sample {position:fixed;inset:0 auto auto 0;display:grid;grid-template-columns:repeat(11,24px);z-index:99999}
    #sample i {display:block;width:24px;height:1px}
    </style><main class="messenger-app"><section class="message-area">
    <div class="message-row is-dialogue"><div class="message-bubble">
    <div class="message-quote-wrap"><button class="message-quote"><span class="message-quote-copy">
    <strong class="message-quote-heading"><span class="message-quote-author">Мира</span></strong><span class="message-quote-text">К озеру?</span></span></button></div>Идём!
    <div class="message-meta"><time>14:55</time><span class="message-receipt" data-status="read"></span></div>
    </div></div></section></main><div id="sample"></div>`);
  // Composite each CSS gradient and translucent paint on the theme's surface
  // in the actual browser. The source of the quoted text never changes.
  const keys = await page.evaluate(({colors,themes,personal}) => {
    const el = document.documentElement, sample = document.createDocumentFragment();
    const row = document.querySelector('.message-row');
    const pick = selector => getComputedStyle(document.querySelector(selector));
    const keys=[];
    for (const theme of [...themes,...Object.keys(personal)]) {
      el.dataset.theme = theme==='light'?'light':'dark';
      if (['light','dark'].includes(theme)) delete el.dataset.themeVariant;
      else el.dataset.themeVariant=theme;
      if(personal[theme]) {
        const {style,attrs}=personal[theme];
        delete el.dataset.customLight;
        el.style.cssText=style;
        Object.assign(el.dataset,attrs);
      }
      for (const color of colors) {
        if(color==='auto') delete el.dataset.messageColor;
        else el.dataset.messageColor=color;
        for(const side of ['incoming','outgoing']) {
          row.className='message-row is-dialogue '+side;
          const bubble=pick('.message-bubble'), quote=pick('.message-quote-wrap');
          const shade=quote.backgroundColor, source=pick('.message-quote-text').color;
          const heading=pick('.message-quote strong').color;
          const frame=row.querySelector('.message-quote-wrap');
          const authors=['mint','peach','sky','lilac'].map(tone=>{
            frame.dataset.authorTone=tone;
            return pick('.message-quote strong').color;
          });
          delete frame.dataset.authorTone;
          const base=pick('html').getPropertyValue(personal[theme]?'--wallpaper-surface':'--surface-solid').trim();
          const parent=document.createElement('div');
          parent.style.cssText='display:contents';
          for(const [index,paint] of [bubble.background,shade,source,heading,pick('.message-meta time').color,pick('.message-receipt').color,bubble.color,...authors].entries()) {
            const tile=document.createElement('i');
            tile.style.background=paint;
            const layer=document.createElement('div');
            layer.style.backgroundColor=index===0?base:shade;
            layer.append(tile);parent.append(layer);
          }
          sample.append(parent);
          keys.push([theme,color,side]);
        }
      }
    }
    document.querySelector('#sample').append(sample);
    return keys;
  },{colors,themes,personal});
  const pixels = await page.locator('#sample').screenshot({animations:'disabled'});
  const rows = await page.evaluate(async data => {
    const image = new Image();
    image.src='data:image/png;base64,'+data;
    await image.decode();
    const canvas=document.createElement('canvas');
    canvas.width=image.width;canvas.height=image.height;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    ctx.drawImage(image,0,0);
    return Array.from({length:image.height},(_,y) =>
      Array.from({length:11},(_,x)=>Array.from(ctx.getImageData(x*24+12,y,1,1).data).slice(0,3)));
  },pixels.toString('base64'));
  assert.equal(rows.length,keys.length);
  const measurements=keys.map(([theme,color,side],index)=>{
    const [card,shade,source,heading,stamp,status,body,...authors]=rows[index];
    return {theme,color,side,card,shade,source,heading,
      body:contrast(body,card),time:contrast(stamp,card),read:side==='outgoing'?contrast(status,card):21,
      text:Math.min(contrast(source,shade),contrast(heading,shade),...authors.map(ink=>contrast(ink,shade))),panel:contrast(card,shade)};
  });
  const min = key => measurements.reduce((a,b)=>a[key]<b[key]?a:b);
  t.diagnostic('Min text '+min('text').text.toFixed(2)+' · min panel '+min('panel').panel.toFixed(2)+' · time '+min('time').time.toFixed(2)+' · read '+min('read').read.toFixed(2)+' · '+measurements.length+' cases');
  if(process.env.TAKT_QUOTE_REPORT) (await import('node:fs')).writeFileSync(process.env.TAKT_QUOTE_REPORT,JSON.stringify(measurements));
  assert.ok(min('text').text>=4.5,JSON.stringify(min('text')));
  assert.ok(min('panel').panel>=1.25,JSON.stringify(min('panel')));
  assert.ok(min('time').time>=4.5,JSON.stringify(min('time')));
  assert.ok(min('read').read>=3,JSON.stringify(min('read')));
  assert.ok(min('body').body>=4.5,JSON.stringify(min('body')));
  for (const theme of [...themes,...Object.keys(personal)]) {
    const bySide = side=>measurements.filter(x=>x.theme===theme&&x.side===side).map(x=>String(x.shade));
    assert.equal(new Set(bySide('incoming')).size,1);
    assert.equal(new Set(bySide('outgoing')).size,colors.length);
    assert.ok(!bySide('outgoing').includes(bySide('incoming')[0]));
  }
});
