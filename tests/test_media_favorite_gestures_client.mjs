import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { resolveAuditBrowser } from '../scripts/audit-python.mjs';

const source = readFileSync(new URL('../static/js/media-picker.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../static/css/messenger.css', import.meta.url), 'utf8');

test('picker favorites use context menu or hold, preserving selection, scrolling, cancellation and account isolation', async () => {
  const start = source.indexOf('  const bindMediaFavoriteGestures =');
  assert.ok(start >= 0, 'Picker needs explicit accessible context/hold handling instead of permanent star buttons');
  const code = source.slice(start, source.indexOf('  const loadGiphyResults =', start));
  const browser = await chromium.launch({ executablePath: resolveAuditBrowser(), headless: true });
  try {
    for (const mobile of [false, true]) {
      const context = await browser.newContext({ viewport: { width: mobile ? 320 : 1280, height: 720 }, hasTouch: mobile, isMobile: mobile });
      const page = await context.newPage();
      const errors = []; page.on('pageerror', error => errors.push(error.message));
      await page.setContent(`<style>${css}</style><style>#picker{position:fixed;left:8px;bottom:8px;width:280px;height:280px;background:#fff}#results{height:240px;overflow:auto}#results button{width:64px;height:64px}</style>
        <main id="app"><section id="picker"><div id="results"><button data-media-favorite-key="emoji:heart">❤️</button><button data-media-favorite-key="takt:hero">Стикер</button><div style="height:1000px"></div></div></section></main>`);
      await page.addScriptTag({ content: `const app=document.querySelector('#app'), mediaPicker=document.querySelector('#picker'), mediaResults=document.querySelector('#results');
        const tr=(ru,en)=>ru, favoriteMedia=new Map(); let favoritesAccountVersion=1;
        const favoriteItemFromControl=control=>({id:control.dataset.favoriteId,title:'Item'});
        const toggleMediaFavorite=async item=>{if(favoriteMedia.has(item.id))favoriteMedia.delete(item.id);else favoriteMedia.set(item.id,item);};
        const make=(tag,cls,text)=>{const node=document.createElement(tag);node.className=cls||'';if(text)node.textContent=text;return node;};
        const iconMarkup=()=>'';
        window.audit={selected:0,getFavorites:()=>[...favoriteMedia.keys()],switchAccount:()=>{++favoritesAccountVersion;favoriteMedia.clear();}};
        app.addEventListener('click',event=>{if(event.target.closest('[data-media-favorite-key]'))window.audit.selected++;});
        ${code}
        bindMediaFavoriteGestures();` });
      const tile = page.locator('[data-media-favorite-key]').first();
      if (mobile) {
        await tile.dispatchEvent('pointerdown', { pointerType: 'touch', pointerId: 1, isPrimary: true, button: 0, clientX: 30, clientY: 450 });
        await page.locator('.media-favorite-menu').waitFor();
        await tile.dispatchEvent('pointerup', { pointerType: 'touch', pointerId: 1 });
        await tile.dispatchEvent('click');
        assert.equal(await page.evaluate(() => window.audit.selected), 0, 'Holding must never insert/send an emoji or sticker');
      } else await tile.click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'В избранное' }).click();
      assert.deepEqual(await page.evaluate(() => window.audit.getFavorites()), ['emoji:heart']);
      await tile.focus(); await page.keyboard.press('Shift+F10');
      await page.getByRole('menuitem', { name: 'Убрать из избранного' }).click();
      assert.deepEqual(await page.evaluate(() => window.audit.getFavorites()), []);
      await tile.focus(); await page.keyboard.press('Shift+F10');
      await page.keyboard.press('Escape');
      assert.equal(await tile.evaluate(node => document.activeElement === node), true);
      await tile.click();
      assert.equal(await page.evaluate(() => window.audit.selected), 1, 'Ordinary selection is unchanged');
      await tile.dispatchEvent('pointerdown', { pointerType: 'touch', pointerId: 2, isPrimary: true, button: 0, clientX: 30, clientY: 450 });
      await tile.dispatchEvent('pointermove', { pointerType: 'touch', pointerId: 2, clientX: 30, clientY: 475 });
      await page.waitForTimeout(560);
      assert.equal(await page.locator('.media-favorite-menu').count(), 0, 'Scrolling cancels long-press');
      await tile.dispatchEvent('pointerup', { pointerType: 'touch', pointerId: 2 });
      await tile.click({ button: 'right' });
      await page.evaluate(() => window.audit.switchAccount());
      await page.getByRole('menuitem').click();
      assert.deepEqual(await page.evaluate(() => window.audit.getFavorites()), [], 'An old menu cannot modify the next account');
      await tile.click({ button: 'right' });
      await page.evaluate(() => document.querySelector('#picker').hidden=true);
      await page.waitForFunction(() => !document.querySelector('.media-favorite-menu'));
      assert.deepEqual(errors, []);
      await context.close();
    }
  } finally { await browser.close(); }
});
