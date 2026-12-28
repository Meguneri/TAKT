import {setAppearanceMedia} from '../scripts/audit-appearance-media.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const html = read('templates/messenger.html');
const body = html.slice(html.indexOf('<body>'), html.lastIndexOf('</body>')).replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
const css = read('static/css/messenger.css');
const themes = ['aestryon', 'aurora', 'kda-firestar', 'cosmos', 'light', 'graphite', 'dark'];

test('theme changes preserve Aestryon panel, navigation and list geometry', async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(() => browser.close());
  for (const [platform,width,height] of [['windows',2560,1344],['macos',1440,900],['android',720,1024],['android',390,844],['android',320,670],['android',844,390]]) {
    await t.test(platform + width, async t => {
      const phone = platform === 'android';
      const page = await browser.newPage({viewport:{width,height},hasTouch:phone,reducedMotion:'reduce'});
      await setAppearanceMedia(page, {reducedMotion:'reduce'});
      t.after(() => page.close());
      await page.setContent(`<!doctype html><html data-app-shell="native" data-native-platform="${platform}"
        data-mobile-wallpaper="akali" data-desktop-wallpaper="akali"
        style="--takt-native-safe-top:34px;--takt-native-safe-bottom:16px;--takt-native-safe-left:0px;--takt-native-safe-right:0px">
        <style>${css} * {transition:none!important;animation:none!important}</style>${body}</body></html>`);
      await page.evaluate(phone => {
        document.querySelector('.messenger-app').classList.remove('is-booting');
        document.querySelector('.chat-panel').classList.remove('has-no-chat');
        if (!phone) {
          document.documentElement.classList.add('has-glass-fog');
          const glass = document.createElement('div');
          glass.className = 'glass-fog';
          document.querySelector('.app-shell').prepend(glass);
        }
        document.querySelector('.inbox-list').innerHTML =
          '<div class="view-card is-saved"><div class="avatar">★</div><strong>Избранное</strong></div>' +
          '<div class="view-card"><div class="avatar">А</div><div class="view-card-copy"><div class="view-card-heading"><strong>Антон</strong><time>14:24</time></div><span>Привет</span><small class="chat-card-status">в сети</small></div></div>'.repeat(2);
      },phone);
      let reference;
      for (const theme of themes) {
        const layout = await page.evaluate(theme => {
          const root = document.documentElement;
          root.dataset.theme = theme === 'light' ? 'light' : 'dark';
          if (theme === 'dark' || theme === 'light') delete root.dataset.themeVariant;
          else root.dataset.themeVariant = theme;
          const boxes = {};
          for (const sel of ['.app-shell','.nav-rail','.rail-nav','.rail-button','.rail-bottom','.list-panel','.list-header',
            '.list-header-actions .icon-button','.inbox-list','.view-card.is-saved','.view-card:last-child','.chat-header','.composer-row']) {
            const r = document.querySelector(sel).getBoundingClientRect();
            boxes[sel] = [r.x,r.y,r.width,r.height].map(Math.round);
          }
          for (const sel of ['.list-header-actions .icon-button', '.chat-actions .icon-button', '.composer-row .emoji-button']) {
            const button = document.querySelector(sel), b = button.getBoundingClientRect();
            const icon = button.querySelector('svg').getBoundingClientRect();
            boxes[sel+' icon'] = [icon.width, icon.height, icon.x+icon.width/2-b.x-b.width/2,
              icon.y+icon.height/2-b.y-b.height/2].map(n => Math.round(Math.abs(n)));
          }
          if (root.dataset.nativePlatform !== 'android') {
            const ctx = document.createElement('canvas').getContext('2d', {willReadFrequently:true});
            boxes.tint = ['.list-panel','.chat-header','.composer','.nav-rail'].map(sel=>{
              ctx.clearRect(0,0,1,1);
              ctx.fillStyle = getComputedStyle(document.querySelector(sel)).backgroundColor;
              ctx.fillRect(0,0,1,1);
              return ctx.getImageData(0,0,1,1).data[3];
            });
          }
          return boxes;
        },theme);
        if (!phone) assert.deepEqual(layout.tint,[56,179,179,56],theme+' frosted sidebar / bar opacity');
        reference ??= layout;
        assert.deepEqual(layout,reference,theme);
        if (phone) {
          const edges = await page.evaluate(() => {
            const find = s => document.querySelector(s);
            const app = find('.messenger-app');
            const check = (selector, side) => {
              const el = find(selector);
              const edge = getComputedStyle(el, side === 'top' ? '::before' : '::after');
              return edge.height === (side === 'top' ? '34px' : '16px') &&
                edge.backgroundColor === getComputedStyle(el).backgroundColor &&
                edge.pointerEvents === 'none' && edge.content !== 'none';
            };
            const nav = find('.nav-rail');
            const tint = getComputedStyle(nav).backgroundColor;
            const sharedTint = ['.list-panel','.chat-header','.composer'].every(s => getComputedStyle(find(s)).backgroundColor === tint);
            const vertical = getComputedStyle(nav).flexDirection === 'column';
            const listSafe = check('.list-panel','top') && check('.nav-rail','bottom') &&
              (!vertical || (check('.nav-rail','top') && check('.list-panel','bottom')));
            const aligned = vertical || Math.abs(find('.list-panel').getBoundingClientRect().bottom - nav.getBoundingClientRect().top) < 1;
            const headerTop = find('.list-header').getBoundingClientRect().top;
            const navBottom = nav.getBoundingClientRect().bottom;
            app.classList.add('chat-open');
            const chatSafe = check('.chat-header','top') && check('.composer','bottom');
            const chatTop = find('.chat-header').getBoundingClientRect().top;
            const chatBottom = find('.composer').getBoundingClientRect().bottom;
            app.classList.remove('chat-open');
            return [listSafe,aligned,chatSafe,sharedTint,getComputedStyle(find('.app-shell')).overflowY,
              headerTop,navBottom,chatTop,chatBottom];
          });
          assert.deepEqual(edges,[true,true,true,true,'visible',34,height-16,34,height-16],theme);
        }
      }
      // A light wallpaper reveals shadows that otherwise masquerade as extra
      // tint only in the system bars, even when the computed colors agree.
      if (phone && width === 390) {
        await page.evaluate(() => {
          document.documentElement.dataset.themeVariant = 'aestryon';
          document.querySelector('.aestryon-wallpaper').style.background = '#fff';
        });
        for (const open of [false,true]) {
          await page.evaluate(open => document.querySelector('.messenger-app').classList.toggle('chat-open',open),open);
          const png = await page.screenshot();
          const seam = await page.evaluate(async data => {
            const img = new Image();
            img.src = 'data:image/png;base64,' + data;
            await img.decode();
            const canvas = document.createElement('canvas');
            canvas.width = img.width;
            canvas.height = img.height;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img,0,0);
            const delta = y => {
              const pair = ctx.getImageData(156,y,1,2).data;
              return Math.max(...[0,1,2].map(i => Math.abs(pair[i] - pair[i+4])));
            };
            return [delta(33),delta(innerHeight-17)];
          },png.toString('base64'));
          assert.ok(seam.every(delta => delta <= 2), 'Inset color jump ' + seam + ' chat open ' + open);
        }
      }
      const rows = await page.evaluate(() => {
        const group = document.querySelector('.mobile-theme-options');
        group.closest('dialog').showModal();
        return [...group.querySelectorAll('[role=radio]')].map(button => {
          const r = button.getBoundingClientRect();
          return [r.width,r.height,button.querySelector('.theme-swatch').getBoundingClientRect().left-r.left,
            r.width === button.parentElement.clientWidth,button.scrollWidth <= button.clientWidth];
        });
      });
      assert.equal(rows.length,themes.length);
      for (const row of rows) {
        assert.deepEqual(row,rows[0]);
        assert.ok(row[1]>=44 && row[3] && row[4],JSON.stringify(row));
      }
    });
  }
});

// Even the software compositor can round a blended channel differently when
// the layer tree changes. Never average a real shift away across sample sites.
function shadeDelta(before, after) {
  assert.equal(after.length, before.length);
  assert.ok(before.length && before.length % 3 === 0);
  return Math.max(...before.map((v,i) => Math.abs(v-after[i])));
}

test('wallpaper comparison tolerates one RGB step but detects a shift at any site', () => {
  const list = [174,167,150,94,57,142];
  assert.equal(shadeDelta(list,[174,167,150,94,56,143]),1);
  assert.equal(shadeDelta(list,[174,167,148,94,57,142]),2);
  assert.throws(() => shadeDelta(list, list.slice(3)));
});

// Sample the rendered background, not just declarations. An extra translucent
// layer, a different crop or a selector on has-no-chat all change these pixels.
test('wallpaper keeps its shade when entering and leaving a conversation', async t => {
  const browser = await chromium.launch({
    executablePath:resolveAuditBrowser(),
    args:['--disable-gpu','--disable-gpu-compositing','--force-color-profile=srgb'],
  });
  t.after(() => browser.close());
  for (const [platform,width,height] of [['android',390,844],['windows',1440,900]]) {
    const mobile = platform === 'android';
    const page = await browser.newPage({viewport:{width,height},hasTouch:mobile,reducedMotion:'reduce'});
    await setAppearanceMedia(page, {reducedMotion:'reduce'});
    await page.setContent(`<!doctype html><html data-app-shell="native" data-native-platform="${platform}"
      data-mobile-wallpaper="akali" data-desktop-wallpaper="akali"
      style="--takt-native-safe-top:34px;--takt-native-safe-bottom:16px">
      <style>${css}
        * {transition:none!important; animation:none!important}
        html {--wallpaper-image:var(--sample)!important; --personal-wallpaper:var(--sample); --personal-wallpaper-dim:.35}
        .aestryon-wallpaper, .cosmos-parallax { background-image:var(--sample)!important }
      </style>${body}</body></html>`);
    await page.evaluate(mobile => {
      if (!mobile) document.documentElement.classList.add('has-glass-fog');
      document.querySelector('.messenger-app').classList.remove('is-booting');
      document.querySelector('.inbox-list').replaceChildren();
      document.querySelector('.message-area').replaceChildren();
    },mobile);
    const pixels = async open => {
      await page.evaluate(open => {
        document.querySelector('.chat-panel').classList.toggle('has-no-chat', !open);
        document.querySelector('.messenger-app').classList.toggle('chat-open', open);
      },open);
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      const png = await page.screenshot();
      return page.evaluate(async ({data,mobile}) => {
        const image = new Image();
        image.src = 'data:image/png;base64,' + data;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(image,0,0);
        const points = mobile ? [[156,12],[156,225],[156,530],[156,835]] : [[710,240],[1240,670],[305,635]];
        // A local median ignores an isolated dithered pixel. Each point and
        // each channel is still checked independently in both directions.
        return points.flatMap(([x,y]) => {
          const patch = ctx.getImageData(x-2,y-2,5,5).data;
          return [0,1,2].map(c => patch.filter((_,i) => i%4 === c).sort()[12]);
        });
      },{data:png.toString('base64'),mobile});
    };
    const artwork = ['aestryon','aurora','kda-firestar','cosmos'];
    for (const name of [...artwork, ...themes.map(theme => 'personal ' + theme), 'custom']) {
      await t.test(platform + ' ' + name, async () => {
        await page.evaluate(name => {
          const root = document.documentElement;
          const theme = name.replace(/^personal /, '');
          root.dataset.theme = theme === 'light' ? 'light' : 'dark';
          delete root.dataset.personalWallpaper;
          delete root.dataset.customTheme;
          if (theme === 'dark' || theme === 'light') delete root.dataset.themeVariant;
          else root.dataset.themeVariant = theme === 'custom' ? 'kda-firestar' : theme;
          if (theme === 'custom') root.dataset.customTheme = 'test';
          if (name.startsWith('personal ') || theme === 'custom') root.dataset.personalWallpaper = 'true';
          root.style.setProperty('--sample','linear-gradient(#fff3d0,#6385db)');
        },name);
        const list = await pixels(false);
        for (const open of [true,false]) {
          const actual = await pixels(open);
          const delta = shadeDelta(list,actual);
          assert.ok(delta <= 1, `${platform} ${name} ${open?'opening':'closing'} RGB delta ${delta}: [${list}] -> [${actual}]`);
        }
        if (name !== 'aurora') {
          await page.evaluate(()=>document.documentElement.style.setProperty('--sample','linear-gradient(black,black)'));
          assert.ok(shadeDelta(list,await pixels(false)) > 1,'wallpaper must still show through');
        }
      });
    }
    await page.close();
  }
});

test('desktop history avoids blur on flat bubbles and hidden actions, retains frosted dates and wallpaper contrast', async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(() => browser.close());
  const page = await browser.newPage();
  await setAppearanceMedia(page, {reducedMotion:'reduce'});
  await page.setContent(`<html data-theme="dark" class="has-glass-fog"><style>${css}</style>
    <div class="messenger-app"><div class="message-area"><time class="date-divider">Сегодня</time>
    <article class="message-row outgoing"><div class="message-bubble">Текст
    <div class="message-quick-actions"><button>Меню</button></div></div></article></div></div></html>`);
  const filters = () => page.evaluate(() => ['.message-bubble','.message-quick-actions button','.date-divider']
    .map(q=>getComputedStyle(document.querySelector(q)).backdropFilter));
  const [plain,button,date] = await filters();
  assert.equal(plain, 'none');
  assert.equal(button, 'none');
  assert.match(date, /blur/);
  await page.evaluate(()=>document.documentElement.dataset.themeVariant='aurora');
  assert.equal((await filters())[0], 'none');
  await page.evaluate(()=>document.documentElement.dataset.themeVariant='aestryon');
  assert.match((await filters())[0], /blur/);
});

test('scrolling does not repaint the glass highlight on every bubble passing under the pointer', async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1280,height:800}});
  await setAppearanceMedia(page, {reducedMotion:'no-preference'});
  await page.setContent('<div id="messenger-app"><div class="app-shell"><div class="message-area"><div class="message-row"><div class="message-bubble">Привет</div></div></div></div></div>');
  await page.addScriptTag({content: read('static/js/glass-pointer.js')});
  const light = await page.evaluate(async () => {
    const area = document.querySelector('.message-area'), bubble = area.querySelector('.message-bubble');
    const move = async () => {
      bubble.dispatchEvent(new PointerEvent('pointermove',{bubbles:true, pointerType:'mouse',clientX:34,clientY:11}));
      await new Promise(requestAnimationFrame);
      return bubble.hasAttribute('data-glass-active');
    };
    const initial = await move();
    area.dispatchEvent(new Event('scroll'));
    const during = await move();
    await new Promise(done => setTimeout(done, 240));
    return [initial, during, await move()];
  });
  assert.deepEqual(light, [true,false,true]);
});

test('desktop list hover stays aligned while scrolling over the Aurora background', async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(() => browser.close());
  const page = await browser.newPage({viewport:{width:1280,height:800}});
  await setAppearanceMedia(page, {reducedMotion:'no-preference'});
  await page.setContent(`<html class="has-glass-fog" data-theme="dark" data-theme-variant="aurora"><style>${css}</style>
    <div class="messenger-app"><div class="app-shell"><div class="glass-fog"></div><div class="list-panel">
    <div class="inbox-list"><div class="view-card">Чат</div></div></div></div></div></html>`);
  // app-enter scales the shell from .997, independently of card hover.
  await page.locator('.app-shell').evaluate(el => Promise.all(el.getAnimations()
    .filter(animation => animation.animationName === 'app-enter').map(animation => animation.finished)));
  const card = page.locator('.view-card');
  const left = (await card.boundingBox()).x;
  await card.hover();
  await card.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
  assert.ok(Math.abs((await card.boundingBox()).x - left) < 0.1);
  assert.equal(await page.locator('.glass-fog').evaluate(el=>getComputedStyle(el).backdropFilter), 'none');
});
