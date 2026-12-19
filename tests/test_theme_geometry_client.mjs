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
          return boxes;
        },theme);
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

// Sample the rendered background, not just declarations. An extra translucent
// layer, a different crop or a selector on has-no-chat all change these pixels.
test('wallpaper keeps its shade when entering and leaving a conversation', async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(() => browser.close());
  for (const [platform,width,height] of [['android',390,844],['windows',1440,900]]) {
    const mobile = platform === 'android';
    const page = await browser.newPage({viewport:{width,height},hasTouch:mobile,reducedMotion:'reduce'});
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
        return points.flatMap(([x,y]) => Array.from(ctx.getImageData(x,y,1,1).data.slice(0,3)));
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
        assert.deepEqual(await pixels(true),list,'changed when opening');
        assert.deepEqual(await pixels(false),list,'changed when closing');
        if (name !== 'aurora') {
          await page.evaluate(()=>document.documentElement.style.setProperty('--sample','linear-gradient(black,black)'));
          assert.notDeepEqual(await pixels(false),list,'wallpaper must still show through');
        }
      });
    }
    await page.close();
  }
});
