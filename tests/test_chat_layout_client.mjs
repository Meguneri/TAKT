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

test('messages share a left edge and reaction circles stay on the top right and keep their touch area at every size', async t => {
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
        return {target:target.width, diameter, height, depth:target.bottom-bubble.top,
          centered:Math.abs(x-icon.x-icon.width/2)<1 && Math.abs(y-icon.y-icon.height/2)<1,
          fill:inset('left') ? pseudo.backgroundColor : getComputedStyle(button).backgroundColor,
          left:bubble.left, right:bubble.right, top:bubble.top, x, y,
          hit:button.contains(document.elementFromPoint(x, y))};
      }));
      const [left, right] = boxes;
      assert.ok(Math.abs(left.left - right.left) < 1, JSON.stringify(boxes));
      assert.ok(Math.abs(left.x - left.right) <= 7 && Math.abs(right.x - right.right) <= 7, JSON.stringify(boxes));
      for (const box of boxes) {
        assert.ok(box.top - box.y >= 1 && box.top - box.y <= 8);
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

test('ten quick reactions stay reachable without covering menu actions in portrait and landscape', async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(() => browser.close());
  const source = readFileSync(new URL('../templates/messenger.html',import.meta.url),'utf8');
  const menu = source.slice(source.indexOf('<div class="message-menu"'),source.indexOf('<div class="toast"'));
  for (const [width,height,touch] of [[320,568,true],[390,844,true],[785,360,true],[1024,768,true],[1360,760,false]]) {
    const page = await browser.newPage({viewport:{width,height},hasTouch:touch,reducedMotion:'reduce'});
    await page.setContent(`<!doctype html><html data-theme="dark"><head><style>${css}</style></head>
      <body><main class="messenger-app">${menu}</main></body></html>`);
    const result = await page.evaluate(() => {
      const menu = document.querySelector('[data-message-menu]');
      menu.hidden=false;
      if (innerWidth>820) { menu.style.left = '12px'; menu.style.top = '8px'; }
      for (const effect of document.getAnimations()) if (effect.effect.getTiming().iterations !== Infinity) effect.finish();
      const buttons = [...menu.querySelectorAll('[data-message-reaction]')];
      const reachable = node => {
        const r = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
      };
      const accessible = buttons.every(reachable);
      const target = Math.min(...buttons.map(button => {
        const rect = button.getBoundingClientRect();
        return Math.min(rect.width,rect.height);
      }));
      const overflow = menu.scrollWidth>menu.clientWidth || document.body.scrollWidth>innerWidth;
      const reply = reachable(menu.querySelector('[data-action="menu-reply"]'));
      const last = menu.querySelector('[data-action="menu-delete"]');
      last.hidden=false;
      menu.scrollTop=menu.scrollHeight;
      return {width:innerWidth, height:innerHeight, count:buttons.length, target, accessible, overflow, reply, end:reachable(last)};
    });
    assert.equal(result.count,10);
    assert.ok(result.target >= (touch?44:32) && result.accessible && !result.overflow && result.reply && result.end,JSON.stringify(result));
    await page.close();
  }
});

test('the Aestryon pointer light is visible on both sides with and without backdrop blur', async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1280,height:800}});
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
        // The real scroll handler deliberately suppresses pointer lighting
        // for 120 ms. Let that interval end before testing the next bubble.
        await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 120)));
      }
    });
  }
});
