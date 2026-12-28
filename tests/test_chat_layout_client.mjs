import {setAppearanceMedia} from '../scripts/audit-appearance-media.mjs';
// Exercise the generated stylesheet, including the touch/desktop breakpoint.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const css = readFileSync(new URL('../static/css/messenger.css', import.meta.url), 'utf8');
const row = side => `
<article class="message-row has-reactions ${side}">
  <button class="message-author-avatar"></button>
  <div class="message-content"><div class="message-bubble-line">
    <div class="message-bubble-stack">
      <div class="message-bubble"><p>Вечером?</p></div>
      <div class="message-footer"><div class="message-reactions">
        <button class="message-reaction is-single ${side === 'incoming' ? 'is-mine' : ''}"><span class="reaction-emoji">🔥</span></button>
      </div></div>
      <div class="message-quick-actions"><button>…</button></div>
    </div>
  </div></div>
</article>`;

test('messages split on mobile, share a left edge on desktop and preserve reaction touch targets', async t => {
  const browser = await chromium.launch({executablePath: resolveAuditBrowser()});
  t.after(() => browser.close());
  for (const [width, touch] of [[1440, false], [900, false], [768, true], [390, true], [320, true]]) {
    await t.test(String(width), async () => {
      const page = await browser.newPage({reducedMotion:'reduce', hasTouch:touch, viewport:{width, height:820}});
      // Match the application: CSS is already present when rows are added.
      await page.setContent('<!doctype html><html data-theme="dark" data-theme-variant="aurora"><head><style>' +
        css + '</style></head><body><section class="message-area">' + row('incoming') + row('outgoing') + '</section></body></html>');
      await page.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all(document.getAnimations().map(animation=>animation.finished.catch(()=>{})));
      });
      const boxes = await page.locator('.message-row').evaluateAll(rows => rows.map(row => {
        const button = row.querySelector('.message-reaction');
        const target = button.getBoundingClientRect();
        const pseudo = getComputedStyle(button, '::before');
        const inset = side => Number.parseFloat(pseudo[side]) || 0;
        const bubble = row.querySelector('.message-bubble').getBoundingClientRect();
        const diameter = target.width - inset('left') - inset('right');
        const height = target.height - inset('top') - inset('bottom');
        const x = target.x + inset('left') + diameter / 2, y = target.y + inset('top') + height / 2;
        const icon = button.querySelector('.reaction-emoji').getBoundingClientRect();
        return {target:target.width, diameter, height, depth:bubble.bottom-target.top,
          centered:Math.abs(x-icon.x-icon.width/2)<1 && Math.abs(y-icon.y-icon.height/2)<1,
          fill:inset('left') ? pseudo.backgroundColor : getComputedStyle(button).backgroundColor,
          left:bubble.left, right:bubble.right, edge:row.getBoundingClientRect().right, bottom:bubble.bottom, x, y,
          hit:button.contains(document.elementFromPoint(x, y))};
      }));
      const [left, right] = boxes;
      if (touch) assert.ok(left.left < right.left && Math.abs(right.right - right.edge)<1, JSON.stringify(boxes));
      else assert.ok(Math.abs(left.left - right.left) < 1, JSON.stringify(boxes));
      assert.ok(Math.abs(left.x - left.right) <= 7 && Math.abs(right.x - right.right) <= 7, JSON.stringify(boxes));
      for (const box of boxes) {
        assert.ok(box.y - box.bottom >= 1 && box.y - box.bottom <= 9, JSON.stringify(boxes));
        assert.equal(box.diameter, 28);
        assert.equal(box.height, 28);
        assert.ok(box.hit);
        assert.ok(box.centered && box.depth <= 12, JSON.stringify(box));
        if (touch) assert.ok(box.target >= 44);
      }
      assert.equal(left.fill, 'rgb(0, 174, 246)');
      assert.equal(right.fill, 'rgb(188, 177, 255)');
      const scrolled = await page.evaluate(async () => {
        const area = document.querySelector('.message-area');
        const row = area.querySelector('.outgoing');
        area.style.cssText='height:600px;overflow:auto;display:block';
        row.insertAdjacentHTML('beforebegin','<div style="height:5000px"></div>');
        row.insertAdjacentHTML('afterend','<div style="height:900px"></div>');
        area.scrollTop=area.scrollHeight;
        await new Promise(requestAnimationFrame);
        area.scrollTop=row.getBoundingClientRect().top-area.getBoundingClientRect().top+area.scrollTop-8;
        await new Promise(requestAnimationFrame);
        const badge = row.querySelector('.message-reaction');
        const style = getComputedStyle(badge, getComputedStyle(badge,'::before').content==='none'?null:'::before');
        const result = {fill:style.backgroundColor, shadow:style.boxShadow, scroll:area.scrollTop};
        row.previousElementSibling.remove();row.nextElementSibling.remove();
        area.style.cssText='';
        return result;
      });
      assert.ok(scrolled.scroll>4500);
      assert.equal(scrolled.fill,right.fill);
      assert.doesNotMatch(scrolled.shadow,/rgba?\(0, 0, 0/);
      // The fade-out layer lives outside the row. It must keep the side's
      // colour and the mobile hit target's offset as the badge disappears.
      await page.addScriptTag({content:readFileSync(new URL('../static/js/message-reactions.js', import.meta.url),'utf8')});
      const layer = await page.evaluate(() => {
        const app = document.body, original = document.querySelector('.message-row.incoming .message-reaction');
        const {animateReactionRemoval} = window.TaktMessageReactions({app, messageArea:app, motionPreference:{matches:false}});
        const inspect = node => {
          const box = node.querySelector('.reaction-emoji').getBoundingClientRect();
          const pseudo = getComputedStyle(node,'::before');
          return [box.x,box.y,pseudo.content==='none'?getComputedStyle(node).backgroundColor:pseudo.backgroundColor];
        };
        const start = inspect(original);
        animateReactionRemoval(original);
        const copy = app.querySelector(':scope > .message-reaction');
        return {start, end:inspect(copy), interactive:getComputedStyle(copy).pointerEvents};
      });
      assert.deepEqual(layer.end, layer.start);
      assert.equal(layer.interactive, 'none');
      const glyphs = await page.locator('.message-row').evaluateAll(async rows=>{
        for(const row of rows){
          row.classList.add('is-single-emoji', 'is-direct');
          const bubble=row.querySelector('.message-bubble');
          bubble.innerHTML='<p class="message-body"><span class="inline-emoji">🏀</span></p><span class="message-meta">18:32</span>';
        }
        await Promise.all(document.getAnimations().map(animation=>animation.finished.catch(()=>{})));
        return rows.map(row => {
          const target=row.querySelector('.message-reaction'), hit=target.getBoundingClientRect();
          const pseudo=getComputedStyle(target,'::before');
          const x=hit.x+(parseFloat(pseudo.left)||0)+14, y=hit.y+(parseFloat(pseudo.top)||0)+14;
          const glyph=row.querySelector('.inline-emoji').getBoundingClientRect();
          const meta=row.querySelector('.message-meta');
          return {gap:Math.hypot(x-glyph.x-glyph.width/2,y-glyph.y-glyph.height/2),
            contrast:getComputedStyle(meta).backgroundColor,below:meta.getBoundingClientRect().top>hit.bottom,
            enlarged:parseFloat(getComputedStyle(row.querySelector('.message-body')).fontSize)>=54};
        });
      });
      for(const glyph of glyphs) {
        assert.ok(glyph.enlarged && glyph.below && glyph.gap <= 44, JSON.stringify(glyphs));
        assert.notEqual(glyph.contrast,'rgba(0, 0, 0, 0)');
      }
      // A popular one-word reply or standalone emoji must not grow into a
      // column of ten buttons. Keep each target inside the conversation.
      for (const count of [2, 10]) {
        const layout = await page.locator('.message-row').evaluateAll(async (rows, count) => {
          const widths = rows.map(row => row.querySelector('.message-bubble').offsetWidth);
          for (const row of rows) {
            const group = row.querySelector('.message-reactions');
            while (group.childElementCount < count) group.append(group.firstElementChild.cloneNode(true));
          }
          await Promise.all(document.getAnimations().map(a => a.finished.catch(() => {})));
          return rows.map((row, index) => {
            const buttons = [...row.querySelectorAll('.message-reaction')];
            const tops = buttons.map(node => Math.round(node.getBoundingClientRect().top));
            return {
              unchanged: row.querySelector('.message-bubble').offsetWidth === widths[index],
              lines: new Set(tops).size,
              usable: buttons.every(node => {
                const {left, right, top, width, height} = node.getBoundingClientRect();
                return left >= 0 && right <= innerWidth && node.contains(document.elementFromPoint(left + width/2, top + height/2));
              })
            };
          });
        }, count);
        for (const result of layout) {
          assert.ok(result.unchanged && result.usable && result.lines <= (count === 2 ? 1 : 3), JSON.stringify(layout));
        }
      }
      await page.close();
    });
  }
});

test('the mobile Saved toast leaves the original bubble tappable at both ends of the chat', async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:390,height:844},hasTouch:true,reducedMotion:'reduce'});
  await page.setContent(`<html data-theme="dark"><body>
    <main class="messenger-app chat-open">
      <button id="saved" style="position:fixed;left:20px;width:350px;top:74px;height:52px">Избранное</button>
      <section class="chat-panel" style="display:block;position:fixed;inset:0;transform:none">
        <header class="chat-header"></header>
        <section class="message-area" style="position:absolute;inset:54px 0 74px;padding:0">
          <div class="message-row" data-message-id="8" style="position:absolute;inset:8px 50px auto;height:40px"></div>
          <div class="message-row" data-message-id="9" style="position:absolute;inset:auto 50px 8px;height:40px"></div>
        </section>
        <footer class="composer" style="position:absolute;inset:auto 0 0;height:74px"></footer>
      </section>
      <div class="toast" popover="manual"><span data-toast-icon></span><span class="toast-copy" data-toast-copy></span><button class="toast-dismiss" data-toast-dismiss></button></div>
    </main></body></html>`);
  await page.addStyleTag({content:css});
  await page.addScriptTag({content:readFileSync(new URL('../static/js/status-toast.js',import.meta.url),'utf8')});
  const results = await page.evaluate(() => {
    const app = document.querySelector('main'), toast=app.querySelector('.toast');
    const {showToast} = TaktStatusToast({app,toast,motionPreference:{matches:true},topAppDialog:()=>null,
      motionValue:()=>0, playMotion:()=>{}, cancelMotion:()=>{}, tr:ru=>ru, iconMarkup:()=>''});
    window.showSaved = showToast;
    return [9,8,9].map(id => {
      showToast('Сохранено в «Избранное»',{tone:'saved',avoidMessageId:id});
      const row = document.querySelector('[data-message-id="'+id+'"]'), box=row.getBoundingClientRect();
      const visible=toast.getBoundingClientRect();
      return {clear:visible.bottom <= box.top || visible.top >= box.bottom, canTap:row.contains(document.elementFromPoint(box.left+box.width/2, box.top+box.height/2)),
        top:visible.top, bottom:visible.bottom, dock:toast.dataset.dock};
    });
  });
  for(const result of results)assert.ok(result.clear && result.canTap && result.top>=54 && result.bottom<=770, JSON.stringify(results));
  // The same top dock that clears the last bubble would cover the first
  // card after pressing Back. Users should not need to wait out a toast.
  const canOpen = await page.evaluate(async () => {
    const panel = document.querySelector('.chat-panel');
    document.querySelector('main').classList.remove('chat-open');
    panel.inert = true;
    panel.hidden = true;
    const saved = document.getElementById('saved');
    await new Promise(requestAnimationFrame);
    const r = saved.getBoundingClientRect();
    return [8,r.height/2,r.height-8].every(y=>document.elementFromPoint(r.left+r.width/2,r.top+y) === saved);
  });
  assert.equal(canOpen,true);
  const delayed = await page.evaluate(() => {
    window.showSaved('Удалено из «Избранного»',{avoidMessageId:9});
    const toast=document.querySelector('.toast');
    return [toast.classList.contains('is-visible'),toast.getBoundingClientRect().top>126];
  });
  assert.deepEqual(delayed,[true,true]);
});

test('artwork palettes keep the editor hint and time readable on light and dark backgrounds', async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(() => browser.close());
  const page = await browser.newPage({reducedMotion:'reduce'});
  await page.setContent(`<!doctype html><html data-theme="dark"><head><style>${css}</style></head><body>
    <main class="messenger-app">
      <article class="message-row outgoing"><div class="message-bubble"><span class="message-meta">20:41</span></div></article>
      <section class="composer"><div class="composer-row">
        <textarea placeholder="Текст"></textarea>
        <div class="takt-rich-editor" data-rich-editor data-empty="true" data-placeholder="Текст"></div>
      </div></section>
      <dialog class="later-dialog" open><label class="private-note"><textarea placeholder="Например"></textarea></label></dialog>
    </main></body></html>`);
  for (const width of [390, 1440]) {
    await page.setViewportSize({width,height:845});
    const samples = await page.evaluate(() => {
      const root = document.documentElement;
      const ctx = document.createElement('canvas').getContext('2d',{willReadFrequently:true});
      const luminance = colors => {
        for (const color of colors) {
          if (!CSS.supports('color',color)) throw Error('Invalid colour '+color);
          ctx.fillStyle = color; ctx.fillRect(0,0,1,1);
        }
        const [r,g,b] = [...ctx.getImageData(0,0,1,1).data].map(n => n<=10 ? n/3294.6 : ((n/255+.055)/1.055)**2.4);
        return r*.2126 + g*.7152 + b*.0722;
      };
      const contrast = (bg,ink) => (luminance([...bg,ink])+.05)/(luminance(bg)+.05);
      const style = (selector,pseudo) => getComputedStyle(document.querySelector(selector),pseudo);
      const wallpapers = ['evelynn','kaisa','ahri','akali','akali-metro','ahri-baddest','evelynn-allout'];
      if (innerWidth>820) wallpapers.push('kda-allout','kda-rooftop','firestar');
      else wallpapers.push('kaisa-portrait');
      return ['standalone',...wallpapers].map(name => {
        root.dataset.themeVariant = name==='standalone' ? 'aurora' : 'kda-firestar';
        root.dataset.desktopWallpaper = root.dataset.mobileWallpaper = name;
        for (const effect of document.getAnimations()) if (effect.effect.getTiming().iterations !== Infinity) effect.finish();
        const bg = ['white',style('.composer').backgroundColor,style('.composer-row').backgroundColor];
        const ink = style('.takt-rich-editor','::before').color;
        const plain = style('textarea','::placeholder').color;
        const note = style('.private-note textarea');
        const noteHint = contrast(['white',style('.later-dialog').backgroundColor,note.backgroundColor],
          style('.private-note textarea','::placeholder').color);
        const stamp = style('.message-meta').color;
        const tone = key => style('.message-bubble').getPropertyValue('--outgoing-'+key);
        return {name, width:innerWidth, noteHint, hint:contrast(bg,ink), sameHint:plain===ink,
          time:Math.min(contrast([tone('start')],stamp),contrast([tone('end')],stamp))};
      });
    });
    for (const sample of samples) {
      assert.ok(sample.sameHint && sample.noteHint >= 4.5 && sample.hint >= 4.5 && sample.time >= 4.5, JSON.stringify(sample));
    }
  }
});

test('glass menu leaves the chat untouched and keeps every action and reaction reachable', async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser(), ignoreDefaultArgs:['--hide-scrollbars']});
  t.after(() => browser.close());
  const source = readFileSync(new URL('../templates/messenger.html',import.meta.url),'utf8');
  const menu = source.slice(source.indexOf('<div class="message-menu"'),source.indexOf('<div class="toast"'));
  const controls = readFileSync(new URL('../static/js/conversation-menus.js',import.meta.url),'utf8');
  for (const [width,height,touch] of [[320,568,true],[390,844,true],[785,360,true],[1024,768,true],[1360,760,false]]) {
    const page = await browser.newPage({viewport:{width,height},hasTouch:touch,reducedMotion:'reduce'});
    await page.setContent(`<!doctype html><html data-theme="dark" data-theme-variant="aurora"><head><style>${css}</style></head>
      <body><main class="messenger-app"><div id="area"><div class="message-row outgoing is-direct" data-message-id="1">
      <div class="message-bubble" style="position:fixed;right:12px;top:90px;width:149px;height:47px;">Test</div>
      </div></div>${menu}</main></body></html>`);
    await page.addScriptTag({content:controls});
    // The interaction timeout starts once the fixture is loaded. Parsing
    // the entire stylesheet can take longer on a busy browser worker.
    page.setDefaultTimeout(1800);
    await page.evaluate(()=>{
      const none=()=>{}, area=document.querySelector('#area');
      window.controls=TaktConversationMenus({
        app:document.body,messageArea:area,messageMenu:document.querySelector('.message-menu'),
        messagesById:new Map([['1',{id:1,mine:true,reactions:[{emoji:'😢',mine:true}]}]]),
        pinnedMessageIds:new Set(),getState:()=>({chats:[]}),getActiveChatId:()=>1,onMessageMenu:none,
        showPopover:n=>n.hidden=false,hidePopover:n=>n.hidden=true,
        isEditableOwnMessage:()=>true,canSaveMessage:()=>true,syncSavedAction:none,
        mobileLayoutPreference:matchMedia('(max-width:820px)'),clearMobileMessageSelection:none,
        dismissMobileKeyboard:none,tr:ru=>ru,
      });
    });
    const mobile=width<=820 || (touch && height<=520);
    const list=page.locator('.reaction-picker'), actions=page.locator('.message-menu-actions');
    const options=list.locator('[data-message-reaction]:visible');
    const trigger=actions.locator('[data-message-action="more-reactions"]');
    const more=actions.locator('[data-menu-more]');
    const inside=async locator=>locator.evaluate(node=>{
      const r=node.getBoundingClientRect();
      return r.left>=0 && r.top>=0 && r.bottom<=innerHeight && r.right<=innerWidth && node.scrollWidth<=node.clientWidth;
    });
    const edges = ['center','bottom','top','long'];
    if (width === 390 && height === 844) edges.unshift('android-reply');
    for (const edge of edges) {
      const unchanged=await page.evaluate(edge=>{
        const b=document.querySelector('.message-bubble'), mm=document.querySelector('.message-menu');
        controls.closeMessageMenu();
        document.documentElement.style.setProperty('--takt-native-safe-top',edge==='android-reply'?'28px':'0px');
        b.style.top=({center:Math.round(innerHeight/2-24)+'px',bottom:(innerHeight-56)+'px',top:'9px',long:'-90px','android-reply':'470px'})[edge];
        b.style.height=edge==='long'?'180vh':edge==='android-reply'?'105px':'47px';
        const before=b.getBoundingClientRect();
        controls.openMessageMenu(b,{x:edge==='bottom'?innerWidth-3:60,y:Math.max(10,before.y+8)});
        const style=getComputedStyle(mm);
        return before.y===b.getBoundingClientRect().y && before.x===b.getBoundingClientRect().x &&
          document.querySelectorAll('.message-bubble').length===1 && style.backdropFilter==='none'
          && style.backgroundColor==='rgba(0, 0, 0, 0)' && getComputedStyle(b).filter==='none';
      },edge);
      assert.ok(unchanged && await inside(actions),JSON.stringify({width,edge}));
      const a=await actions.boundingBox();
      if (height>500 && ['top','bottom'].includes(edge)) assert.ok(await actions.evaluate(a=>a.scrollHeight===a.clientHeight));
      if (mobile) {
        const p=await list.boundingBox();
        assert.ok(await inside(list) && p.y+p.height<=a.y && a.y-p.y-p.height<=12,JSON.stringify({a,p,edge}));
        assert.ok(Math.abs(p.x+p.width/2-a.x-a.width/2)<1);
        assert.equal(await options.count(),width===320?5:7);
        assert.ok(await trigger.isHidden());
        if (edge==='android-reply') {
          const bounds = await actions.evaluate(panel => {
            const visible = [...panel.querySelectorAll('button')].filter(button=>button.getClientRects().length);
            const last = panel.querySelector('[data-action="menu-delete"]').getBoundingClientRect();
            return {
              overflow:panel.scrollHeight-panel.clientHeight, clearance:panel.getBoundingClientRect().bottom-last.bottom,
              minHeight:Math.min(...visible.map(button=>button.getBoundingClientRect().height)),
            };
          });
          assert.ok(bounds.overflow===0 && bounds.clearance>=3 && bounds.minHeight>=44,JSON.stringify(bounds));
          assert.ok(p.y>=36 && a.y+a.height<=462,JSON.stringify({a,p}));
        }
        if (edge!=='long' && height>500) {
          const bubble=await page.locator('.message-bubble').boundingBox();
          assert.ok(a.y+a.height<=bubble.y || p.y>=bubble.y+bubble.height,JSON.stringify({a,p,bubble}));
          await list.locator('[data-menu-reactions]').click();
          const expanded=await list.boundingBox();
          assert.ok(Math.abs(expanded.y-p.y)<1 && await inside(actions));
          assert.ok(expanded.y+expanded.height<=(await actions.boundingBox()).y);
          await page.keyboard.press('Escape');
          await more.click();
          assert.ok(Math.abs((await list.boundingBox()).y-p.y)<1);
          await page.locator('[data-menu-back]').click();
        }
      } else {
        assert.ok(await list.isHidden());
        assert.equal(await actions.locator('[data-quick-reaction]:visible').count(),4);
        assert.ok(await trigger.isVisible());
        if(touch) await trigger.tap(); else await trigger.hover();
        await list.waitFor();
        const p=await list.boundingBox();
        assert.ok(await inside(list),JSON.stringify({width,edge,p,dim:await list.evaluate(l=>[l.clientWidth,l.scrollWidth,l.clientHeight,l.scrollHeight])}));
        assert.ok(edge==='bottom'?p.x+p.width<=a.x+1:p.x>=a.x+a.width-1,JSON.stringify({a,p,edge}));
        if(!touch) await options.first().hover();
        assert.equal(await options.count(),15);
        assert.equal(await trigger.getAttribute('aria-expanded'),'true');
        await page.keyboard.press('Escape');
        assert.ok(await list.isHidden());
        await page.mouse.move(0,0);
      }
    }
    assert.equal(await page.locator('[data-action="menu-save"] use').getAttribute('href'),'#icon-star');
    for(const action of ['edit','pin'])assert.ok(await page.locator('[data-action="menu-'+action+'"]').isVisible());
    if(mobile)await more.click();
    for(const action of ['later','dispute-analysis'])assert.ok(await page.locator('[data-action="menu-'+action+'"]').isVisible());
    if(mobile){
      await page.locator('[data-menu-back]').click();
      await list.locator('[data-menu-reactions]').click();
      assert.ok(await inside(list));
    }else{
      await trigger.focus();
      await page.keyboard.press('ArrowRight');
      assert.ok(await options.first().evaluate(n=>n===document.activeElement));
    }
    assert.equal(await options.count(),15);
    assert.equal(await page.locator('[data-message-reaction="😢"]').getAttribute('aria-pressed'),'true');
    const targets=await options.evaluateAll(nodes=>nodes.map(button=>{
      button.scrollIntoView({block:'nearest'});
      const r=button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))?Math.min(r.width,r.height):0;
    }));
    assert.ok(Math.min(...targets)>=(touch?44:32),JSON.stringify({width,targets}));
    await page.keyboard.press('Escape');
    if(mobile){
      assert.ok(await more.isVisible());
      await more.focus();
      await page.keyboard.press('ArrowRight');
      assert.ok(await page.locator('[data-menu-back]').isVisible());
      await page.keyboard.press('Escape');
      assert.ok(await more.evaluate(b=>b===document.activeElement));
    }else{
      assert.ok(await trigger.evaluate(b=>b===document.activeElement));
      assert.ok(await list.isHidden());
    }
    await page.keyboard.press('End');
    assert.equal(await page.evaluate(()=>document.activeElement.dataset.action),'menu-delete');
    await page.close();
  }
});

test('the Aestryon pointer light is visible on both sides with and without backdrop blur', async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1280,height:800}});
  await setAppearanceMedia(page, {reducedMotion:'no-preference'});
  await page.setContent(`<!doctype html><html data-theme="dark" data-native-platform="windows">
    <style>${css}
      * {animation:none!important;transition:none!important}
      .message-area {position:absolute;inset:80px;background:#444;grid-column:1/-1;grid-row:1/-1}
      .message-bubble {min-width:230px;min-height:75px}
    </style>
    <div class="messenger-app" id="messenger-app"><div class="app-shell"><section class="message-area">
      ${row('incoming')}${row('outgoing')}
    </section></div></div></html>`);
  await page.addScriptTag({content:readFileSync(new URL('../static/js/glass-pointer.js', import.meta.url),'utf8')});
  const sample = async (x,y) => {
    const png=await page.screenshot({clip:{x,y,width:2,height:2}});
    return page.evaluate(async src=>{
      const image=new Image();
      image.src='data:image/png;base64,'+src;
      await image.decode();
      const ctx=document.createElement('canvas').getContext('2d');
      ctx.drawImage(image,0,0);
      return [...ctx.getImageData(0,0,1,1).data].slice(0,3);
    },png.toString('base64'));
  };
  for (const name of ['aestryon','kda-firestar','aurora','dark','light','graphite','cosmos']) {
    await t.test(name,async()=>{
      await page.evaluate(name=>{
        const data=document.documentElement.dataset;
        data.theme=name==='light'?'light':'dark';
        if (['light','dark'].includes(name)) delete data.themeVariant;
        else data.themeVariant=name;
      },name);
      for (const side of ['incoming','outgoing']) {
        await page.mouse.move(5,5);
        const bubble=page.locator('.'+side+' .message-bubble');
        const box=await bubble.boundingBox();
        const x=Math.floor(box.x+18), y=Math.floor(box.y+box.height-12);
        const before=await sample(x,y);
        await page.mouse.move(x,y);
        await page.waitForSelector('.'+side+' [data-glass-active]',{timeout:1500});
        const lit=await sample(x,y);
        assert.ok(lit.some((v,i)=>Math.abs(v-before[i])>5),side+' '+before+' → '+lit);
        assert.deepEqual(await bubble.boundingBox(),box);
        await page.locator('.message-area').dispatchEvent('scroll');
        assert.equal(await page.locator('[data-glass-active]').count(),0);
        assert.deepEqual(await sample(x,y),before);
      }
    });
  }
});

test('a covered mobile list retains its reading position through a cancelled swipe and immediate Back', async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(() => browser.close());
  for (const [width,height,touch] of [[390,844,true],[844,390,true],[900,760,false]]) {
    const page = await browser.newPage({viewport:{width,height},hasTouch:touch,reducedMotion:'reduce'});
    await page.setContent(`<!doctype html><html data-theme="dark"><style>${css}</style>
      <main class="messenger-app"><div class="app-shell">
        <aside class="nav-rail"></aside>
        <section class="list-panel" style="height:320px"><div class="inbox-list">
          ${Array.from({length:30},(_,i)=>`<button class="view-card" style="font-size:1rem;min-height:72px;display:block;width:100%">Переписка номер ${i}</button>`).join('')}
        </div></section>
        <article class="chat-panel"><div class="message-area" style="font-size:1rem">Сообщение</div></article>
      </div></main></html>`);
    for (const name of ['mobile-layout','conversation-gestures']) {
      await page.addScriptTag({content:readFileSync(new URL(`../static/js/${name}.js`,import.meta.url),'utf8')});
    }
    const states = await page.evaluate(async () => {
      const app=document.querySelector('.messenger-app'), listPanel=document.querySelector('.list-panel');
      const chatPanel=app.querySelector('.chat-panel'), messageArea=app.querySelector('.message-area');
      const list=listPanel.querySelector('.inbox-list'), navRail=app.querySelector('.nav-rail');
      const mobileLayoutPreference=matchMedia('(max-width:820px), (pointer:coarse) and (max-height:520px)');
      const {setChatPanelOpen}=window.TaktMobileLayout({
        app, listPanel, chatPanel, navRail, list, mobileLayoutPreference, syncNativeVisibleConversation() {},
      });
      const closed=[];
      window.TaktConversationGestures({
        app, listPanel, chatPanel, messageArea, mobileLayoutPreference, getActiveChatId:()=>1,
        releaseConversationEnd() {}, cancelPendingMobileMessageTap() {},
        closeActiveConversation(offset) { closed.push(offset); setChatPanelOpen(false); },
      }).bindConversationGestures();
      const pointer=(type, dx=0)=>messageArea.dispatchEvent(new PointerEvent(type,{
        pointerId:1, pointerType:'touch', clientX:12+dx, clientY:150, isPrimary:true, bubbles:true, cancelable:true,
      }));
      const paint=()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)));
      const hidden=()=>getComputedStyle(listPanel).contentVisibility==='hidden';
      const clean=()=>!app.classList.contains('is-chat-back-swiping')
        && !listPanel.style.getPropertyValue('--chat-back-progress')
        && !chatPanel.style.getPropertyValue('--chat-back-swipe-x');
      const reveal=()=>{
        const style=getComputedStyle(listPanel);
        const right=style.clipPath.match(/^inset\(0px ([\d.]+)px/)?.[1];
        const transform=getComputedStyle(chatPanel).transform;
        return {
          visible:!hidden() && style.visibility==='visible', inert:listPanel.inert, top:list.scrollTop,
          clip:right ? Math.round(innerWidth-Number(right)) : 0,
          x:transform==='none' ? 0 : new DOMMatrixReadOnly(transform).m41,
          leaked:Boolean(getComputedStyle(messageArea).getPropertyValue('--chat-back-progress')),
        };
      };
      const result=[];
      for (const size of [16,28]) {
        document.documentElement.style.fontSize=size+'px';
        list.scrollTop=413;
        await paint();
        const before=list.scrollTop;
        setChatPanelOpen(true);
        await paint();
        const covered=hidden();
        pointer('pointerdown'); pointer('pointermove',24);
        const first=reveal();
        pointer('pointermove',96); pointer('pointercancel');
        await paint();
        const aborted=clean() && hidden()===covered;
        pointer('pointerdown'); pointer('pointermove',24); pointer('pointermove',96);
        await paint();
        const tracking=reveal();
        pointer('pointercancel');
        await paint();
        const cancelled=clean() && hidden()===covered;
        pointer('pointerdown'); pointer('pointermove',24); pointer('pointermove',104); pointer('pointerup',104);
        const offset=closed.shift() ?? null, immediate=clean() && !hidden() && !listPanel.inert;
        if (!mobileLayoutPreference.matches) setChatPanelOpen(false);
        await paint();
        result.push({size:parseFloat(getComputedStyle(list.firstElementChild).fontSize),before,covered,first,aborted,
          tracking,cancelled,offset,immediate,back:list.scrollTop,active:clean() && !listPanel.inert && !hidden()});
      }
      return result;
    });
    const reveal=dx=>({visible:true,inert:touch,top:413,clip:touch?dx:0,x:touch?dx:0,leaked:false});
    assert.deepEqual(states,[16,28].map(size=>({size,before:413,covered:touch,first:reveal(24),aborted:true,
      tracking:reveal(96),cancelled:true,offset:touch?104:null,immediate:true,back:413,active:true})),String(width));
    await page.close();
  }
});
