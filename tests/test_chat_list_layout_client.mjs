import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const read = path => readFileSync(new URL('../'+path, import.meta.url),'utf8');
const nav = read('templates/messenger.html').match(/<nav class="rail-nav"[\s\S]*?<\/nav>/)[0];
const card = (title, group, photo) => `<article class="view-card" data-chat-id="1" data-kind="${group?'group':'direct'}">
  <div class="avatar${group?' is-group':''}">А</div><div class="view-card-copy">
  <div class="view-card-heading"><strong>${title}</strong><time>21:59</time></div>
  <span class="chat-card-preview">${photo?'<span class="chat-card-media-thumb"></span>':''}<span class="chat-card-preview-copy">${photo?'Вы: Фото':'Круто'}</span></span>
  <small class="chat-card-status">${group?'1 в сети · 2 участника':'в сети 18 мин назад'}</small></div><button class="view-card-menu-button">…</button></article>`;

test('direct, media and group chats share row geometry and the phone tabs have a shared outline', async t=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(()=>browser.close());
  const failures=[];
  for(const width of [1280,390,320]){
    const mobile=width<521;
    const page=await browser.newPage({viewport:{width,height:840},isMobile:mobile,hasTouch:mobile});
    await page.setContent(`<html data-app-shell="native" data-native-platform="${mobile?'android':'windows'}" class="has-glass-fog">
      <meta name="viewport" content="width=device-width, initial-scale=1"><style>${read('static/css/messenger.css')}</style>
      <body><main class="messenger-app"><div class="app-shell"><aside class="nav-rail">${nav}</aside>
      <aside class="list-panel"><header class="list-header" data-list-view="chats"></header><div class="inbox-list">
      ${card('🌾 Елена 🍂',false,false)}${card('6767',false,true)}${card('Амогус',true,false)}</div></aside></div></main></body></html>`);
    for(const theme of ['aurora','aestryon','light']){
      const result=await page.evaluate(async theme=>{
        Object.assign(document.documentElement.dataset,{theme:theme==='light'?'light':'dark',themeVariant:theme});
        await document.fonts.ready;
        const cards=[...document.querySelectorAll('.view-card')];
        const heights=cards.map(card=>card.getBoundingClientRect().height);
        const rail=document.querySelector('.rail-nav'), style=getComputedStyle(rail);
        const buttons=[...rail.querySelectorAll('button:not([hidden])')];
        return {heights,framed:parseFloat(style.borderTopWidth)>0 && parseFloat(style.borderRadius)>=14
          && style.backgroundColor!=='rgba(0, 0, 0, 0)' && style.borderTopColor!=='rgba(0, 0, 0, 0)',
          fits:rail.scrollWidth<=rail.clientWidth+1 && buttons.every(button=>button.offsetWidth>=44 && button.offsetHeight>=44)};
      },theme);
      if(!result.heights[0] || Math.max(...result.heights)-Math.min(...result.heights)>0.5 || (mobile && (!result.framed || !result.fits))) failures.push({width,theme,...result});
    }
    await page.close();
  }
  assert.deepEqual(failures,[]);
});
