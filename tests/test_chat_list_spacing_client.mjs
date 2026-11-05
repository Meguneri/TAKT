import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';
const css=readFileSync(new URL('../static/css/messenger.css',import.meta.url),'utf8');
test('selected dialogue fills the list with small symmetric gutters, with and without a scrollbar',async()=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  try {
    for(const width of [1280,900,390,320]) for(const theme of ['light','dark','cosmos','graphite','kda-firestar']) {
      const page=await browser.newPage({viewport:{width,height:844},isMobile:width<821,hasTouch:width<821});
      let previous;
      for(const count of [1,30]) {
        await page.setContent(`<html data-theme="${theme==='light'?'light':'dark'}" data-theme-variant="${theme}" data-mobile-wallpaper="akali"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>body{margin:0}.fixture{display:flex;width:${Math.min(width,420)}px;height:400px}.list-panel{width:100%}</style><div class="fixture messenger-app"><section class="list-panel"><div class="inbox-list">${Array.from({length:count},(_,i)=>`<div class="view-card ${i===0?'is-active':''}" tabindex="0"><div class="avatar">A</div><div class="view-card-copy"><div class="view-card-heading"><strong>Собеседник</strong><time>22:58</time></div><span>Сообщение</span><small class="chat-card-status">был(а) в сети только что</small></div></div>`).join('')}</div></section></div></html>`);
        const bounds=await page.locator('.inbox-list').evaluate(list=>{
          const outer=list.getBoundingClientRect(),card=list.firstElementChild.getBoundingClientRect();
          const style=getComputedStyle(list.firstElementChild);
          return {left:card.left-outer.left,right:outer.right-card.right,width:card.width,overflow:list.scrollWidth>list.clientWidth+1,
            shadow:style.boxShadow,radius:style.borderRadius,border:style.borderTopWidth};
        });
        assert.ok(Math.abs(bounds.left-bounds.right)<=1.5,JSON.stringify({width,theme,count,...bounds}));
        const maximumInset=width>=821?10:19;
        assert.ok(bounds.left<=maximumInset&&bounds.right<=maximumInset,JSON.stringify({width,theme,count,...bounds}));
        assert.equal(bounds.overflow,false);
        assert.match(bounds.shadow,/3px 0px 0px 0px inset/,JSON.stringify({width,theme,count,shadow:bounds.shadow}));
        if(width<821){assert.equal(bounds.radius,'18px');assert.equal(bounds.border,'1px');}
        if(previous && width>=821) assert.ok(Math.abs(previous.width-bounds.width)<1,'The list must not jump when scrolling becomes necessary');
        previous=bounds;
        await page.locator('.view-card').first().focus();
        assert.equal(await page.locator('.view-card').first().evaluate(card=>document.activeElement===card),true);
      }
      await page.close();
    }
  }finally{await browser.close();}
});
