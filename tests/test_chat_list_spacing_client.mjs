import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';
const css=readFileSync(new URL('../static/css/messenger.css',import.meta.url),'utf8');
test('selected dialogue fills the list with small symmetric gutters, with and without a scrollbar',async()=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  try {
    for(const width of [1280,900,390,320]) for(const theme of ['light','dark','cosmos','graphite','kda-firestar','aurora']) {
      const page=await browser.newPage({viewport:{width,height:844},isMobile:width<821,hasTouch:width<821});
      let previous;
      for(const count of [1,30]) {
        await page.setContent(`<html data-theme="${theme==='light'?'light':'dark'}" data-theme-variant="${theme}" data-mobile-wallpaper="akali"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>body{margin:0}.fixture{display:flex;width:${Math.min(width,420)}px;height:400px}.list-panel{width:100%}</style><div class="fixture messenger-app"><section class="list-panel"><div class="inbox-list">${Array.from({length:count},(_,i)=>`<div class="view-card ${i===0?'is-active':''}" tabindex="0"><div class="avatar avatar-blue">A</div><div class="view-card-copy"><div class="view-card-heading"><strong>Собеседник</strong><time>22:58</time><b class="view-card-count">12</b></div><span>Сообщение</span><small class="chat-card-status">был(а) в сети только что</small></div><button class="view-card-menu-button" aria-label="Действия">…</button></div>`).join('')}</div></section></div></html>`);
        const bounds=await page.locator('.inbox-list').evaluate(list=>{
          const outer=list.getBoundingClientRect(),card=list.firstElementChild.getBoundingClientRect();
          const style=getComputedStyle(list.firstElementChild);
          return {left:card.left-outer.left,right:outer.right-card.right,width:card.width,overflow:list.scrollWidth>list.clientWidth+1,
            height:card.height,paddingTop:parseFloat(style.paddingTop),shadow:style.boxShadow,radius:style.borderRadius,border:style.borderTopWidth};
        });
        assert.ok(Math.abs(bounds.left-bounds.right)<=1.5,JSON.stringify({width,theme,count,...bounds}));
        assert.ok(bounds.left>=8&&bounds.right>=8,'Chat cards need a visible inset even when macOS scrollbars reserve no space: '+JSON.stringify({width,theme,count,...bounds}));
        const maximumInset=width>=821?18:19;
        assert.ok(bounds.left<=maximumInset&&bounds.right<=maximumInset,JSON.stringify({width,theme,count,...bounds}));
        assert.equal(bounds.overflow,false);
        {
          assert.ok(bounds.height<=(width<821?70:92),JSON.stringify({width,theme,...bounds}));
          assert.ok(bounds.paddingTop<=8);
        }
        assert.match(bounds.shadow,/3px 0px 0px 0px inset/,JSON.stringify({width,theme,count,shadow:bounds.shadow}));
        assert.equal(bounds.radius,'18px');assert.equal(bounds.border,'1px');
        if(previous && width>=821) assert.ok(Math.abs(previous.width-bounds.width)<1,'The list must not jump when scrolling becomes necessary');
        previous=bounds;
        await page.locator('.view-card').first().focus();
        assert.equal(await page.locator('.view-card').first().evaluate(card=>document.activeElement===card),true);
        assert.equal(await page.locator('.view-card time').first().evaluate(n=>getComputedStyle(n).opacity),'1','Focus must not hide the last message time');
        const details=await page.locator('.view-card').first().evaluate(card=>{
          const time=card.querySelector('time').getBoundingClientRect(),badge=card.querySelector('.view-card-count').getBoundingClientRect(),menu=card.querySelector('button').getBoundingClientRect();
          const overlaps=(a,b)=>Math.min(a.right,b.right)>Math.max(a.left,b.left)&&Math.min(a.bottom,b.bottom)>Math.max(a.top,b.top);
          // Read the CSS channels directly. GPU canvas readback can return
          // transparent black during context loss on a busy headless Mac.
          const rgba=color=>{
            const srgb=color.startsWith('color(srgb ');
            if (!srgb && !/^rgba?\(/.test(color)) throw Error('Unsupported contrast colour: '+color);
            const channels=color.match(/-?\d*\.?\d+(?:e[+-]?\d+)?/gi).slice(0,3).map(Number);
            if (channels.length!==3) throw Error('Invalid contrast colour: '+color);
            return channels.map(value=>Math.round(value*(srgb?255:1)));
          };
          const lum=rgb=>rgb.map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);
          const contrast=(a,b)=>{const x=lum(rgba(a)),y=lum(rgba(b));return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);};
          const avatar=getComputedStyle(card.querySelector('.avatar'));
          const x=rect=>(rect.left+rect.right)/2;
          const bounds=card.getBoundingClientRect();
          return {verticalOffset:Math.abs((badge.top+badge.bottom-bounds.top-bounds.bottom)/2),columnOffset:Math.abs(x(time)-x(badge)), mobileAligned:Math.abs(time.right-badge.right)<=1&&time.bottom<=badge.top, menuHidden:getComputedStyle(card.querySelector('button')).display==='none',timeBadgeOverlap:overlaps(time,badge),badgeMenuOverlap:overlaps(badge,menu),timeMenuOverlap:overlaps(time,menu),
            avatarContrast:contrast(avatar.backgroundColor,getComputedStyle(card).backgroundColor),textContrast:contrast(avatar.color,avatar.backgroundColor)};
        });
        assert.equal(details.timeBadgeOverlap,false,JSON.stringify({width,theme,details}));
        if(width<821) assert.ok(details.mobileAligned&&details.menuHidden,JSON.stringify({width,theme,details}));
        else assert.ok(details.columnOffset<=1&&details.verticalOffset<=1&&details.menuHidden,JSON.stringify({width,theme,details}));
        const withoutBadge=await page.locator('.view-card').first().evaluate(card=>{
          const layout=()=>[card,card.querySelector('time'),card.querySelector('button'),card.querySelector('.view-card-copy')].map(node=>node.getBoundingClientRect().toJSON());
          const withBadge=layout();
          card.querySelector('.view-card-count').remove();
          return {withBadge,withoutBadge:layout()};
        });
        assert.deepEqual(withoutBadge.withoutBadge,withoutBadge.withBadge,'Unread badge must not move the card or its controls');
        assert.equal(details.badgeMenuOverlap,false,JSON.stringify({width,theme,details}));
        assert.equal(details.timeMenuOverlap,false,JSON.stringify({width,theme,details}));
        if(theme==='kda-firestar'||theme==='aurora') {
          assert.ok(details.avatarContrast>=1.4,JSON.stringify(details));
          assert.ok(details.textContrast>=4.5,JSON.stringify(details));
        }
      }
      await page.close();
    }
  }finally{await browser.close();}
});

test('Aurora and KDA keep visible, separate frames around chats and navigation controls',async()=>{
  const template=readFileSync(new URL('../templates/messenger.html',import.meta.url),'utf8');
  const sidebar=template.slice(template.indexOf('<aside class="nav-rail"'),template.indexOf('<div class="inbox-list"'));
  const browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  try {
    for(const [platform,width] of [['windows',900],['windows',1440],['windows',1920],['macos',1350],['android',390],['android',320]]) {
      const mobile=platform==='android';
      const page=await browser.newPage({viewport:{width,height:width>=1800?1080:844},isMobile:mobile,hasTouch:mobile,reducedMotion:'reduce'});
      for(const theme of ['aurora','kda-firestar']) {
        await page.setContent(`<!doctype html><html data-app-shell="native" data-native-platform="${platform}"
          data-theme="dark" data-theme-variant="${theme}" data-mobile-wallpaper="ahri" data-desktop-wallpaper="evelynn">
          <meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style>
          <div class="messenger-app"><div class="app-shell">${sidebar}
            <div class="inbox-list">
              <div class="view-card is-saved">Избранное</div>
              <div class="view-card is-active">Антон</div>
              <div class="view-card">Илья</div>
              <div class="view-card has-unread">Мира</div>
              <div class="view-card has-unread has-quiet-unread">Без звука</div>
            </div>
          </section></div></div></html>`);
        const {cards,buttons,rail,cleared}=await page.evaluate(()=>{
          // Canvas also understands color(srgb ...) generated by color-mix.
          const ctx=document.createElement('canvas').getContext('2d',{willReadFrequently:true});
          const opacity=value=>{
            ctx.clearRect(0,0,1,1);
            ctx.fillStyle=value;
            ctx.fillRect(0,0,1,1);
            return ctx.getImageData(0,0,1,1).data[3]/255;
          };
          const frames=selector=>Array.from(document.querySelectorAll(selector),node=>{
            const {top,left,right,bottom}=node.getBoundingClientRect();
            const style=getComputedStyle(node);
            return {top,bottom,left,right,width:style.borderTopWidth,style:style.borderTopStyle,
              opacity:opacity(style.borderTopColor),radius:parseFloat(style.borderTopLeftRadius),
              fill:style.backgroundColor,fillOpacity:opacity(style.backgroundColor),art:style.backgroundImage,
              light:getComputedStyle(node,'::before').backgroundImage,animation:style.animationName};
          });
          const cards=frames('.inbox-list .view-card');
          document.querySelector('.view-card.has-unread').classList.remove('has-unread');
          const cleared=frames('.inbox-list .view-card')[3];
          return {cards,cleared,buttons:frames('.list-header-actions .icon-button'),
            rail:frames('.nav-rail :is(.brand-mark,.rail-nav,.rail-bottom)')};
        });
        const label=`${theme} ${platform} ${width}px`;
        assert.equal(cards.length,5);
        const [,selected,ordinary,unread,muted]=cards;
        assert.notEqual(unread.art,ordinary.art,label+' highlight the card itself, even before the count is read');
        assert.notEqual(unread.art,selected.art,label+' a selected chat is a different state');
        assert.equal(muted.art,ordinary.art,label+' a silent chat must stay quiet');
        assert.equal(unread.animation,'none',label);
        assert.match(unread.light,/gradient/,label);
        assert.equal(cleared.art,ordinary.art,label+' remove the highlight as soon as read');
        for(const key of ['left','right','top','bottom']) assert.equal(unread[key],cleared[key],label+' '+key);
        assert.equal(buttons.length,3);
        assert.equal(rail.length,3);
        for(const frame of [...cards,...buttons,...(mobile?[]:rail)]) {
          const painted=frame===unread
            ? frame.art.includes('linear-gradient') && frame.art.includes('radial-gradient')
            : frame.opacity>=0.15 && frame.fillOpacity>0;
          assert.ok(frame.width==='1px' && frame.style==='solid' && painted &&
            frame.radius>=8 && frame.right>frame.left,label+' '+JSON.stringify(frame));
        }
        assert.notEqual(cards[1].fill,cards[2].fill,label);
        for(const [i,card] of cards.slice(1).entries()) {
          const gap=card.top-cards[i].bottom;
          assert.ok(gap>=4 && gap<=9,`${label} chat gap ${gap}px`);
        }
        for(const [i,button] of buttons.slice(1).entries()) {
          assert.ok(button.left-buttons[i].right>=3 && button.right<=width,label);
        }
      }
      await page.close();
    }
  }finally{await browser.close();}
});
