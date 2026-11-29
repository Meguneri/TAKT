import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

const css = readFileSync(new URL('../static/css/messenger.css', import.meta.url), 'utf8');
const source = readFileSync(new URL('../static/js/composer-attachments.js', import.meta.url), 'utf8');
const template = readFileSync(new URL('../templates/messenger.html', import.meta.url), 'utf8');
const closeSymbol = template.match(/<symbol id="icon-close"[^>]*>[\s\S]*?<\/symbol>/)?.[0];
assert.ok(closeSymbol, 'Use the application close icon.');
const executablePath = process.env.TAKT_BROWSER || [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium',
].find(existsSync);
assert.ok(executablePath, 'Set TAKT_BROWSER to a Chromium executable.');
const browser = await chromium.launch({ executablePath, headless: true });
try {
  for (const width of [390, 1280]) {
    for (const theme of ['light', 'dark']) {
      const page = await browser.newPage({ viewport: { width, height: 800 }, hasTouch: width < 820 });
      await page.setContent(`<style>${css}</style><svg style="display:none">${closeSymbol}</svg><div class="composer-attachments">
        <figure class="composer-attachment"><button class="composer-attachment-preview">Photo</button>
        <button class="composer-spoiler-toggle">Спойлер</button>
        <button type="button" class="composer-attachment-remove" data-remove-composer-attachment="photo" aria-label="Убрать вложение"><svg class="ui-icon" aria-hidden="true"><use href="#icon-close"></use></svg></button></figure></div>`);
      await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
      const button = page.locator('.composer-attachment-remove');
      const measure = () => button.evaluate(el => {
        const disk = getComputedStyle(el, '::before');
        const rect = el.getBoundingClientRect();
        return { width: rect.width, height: rect.height, diskWidth: disk.width, diskHeight: disk.height,
          transform: getComputedStyle(el).transform, background: getComputedStyle(el).backgroundColor,
          thumbnail: el.parentElement.getBoundingClientRect().width };
      });
      const before = await measure();
      assert.equal(before.width, 44, 'Keep the accessible touch target.');
      assert.equal(before.height, 44);
      assert.equal(before.thumbnail, 104, 'Do not resize attachment previews.');
      assert.equal(before.diskWidth, '26px', 'Use a compact visual disk, not the full touch target.');
      assert.equal(before.diskHeight, '26px');
      assert.equal(before.background, 'rgba(0, 0, 0, 0)');
      await button.hover();
      assert.deepEqual(await measure(), before, 'Hover must not expand the disk or thumbnail.');
      await button.focus();
      assert.deepEqual(await measure(), before, 'Keyboard focus must not change geometry.');
      if (process.env.TAKT_COMPOSER_SCREENSHOT && width === 1280 && theme === 'dark') {
        await button.blur();
        await page.locator('.composer-attachment').screenshot({ path: process.env.TAKT_COMPOSER_SCREENSHOT, scale: 'css' });
      }
      await page.evaluate(() => document.querySelector('.composer-attachments').addEventListener('click', e => {
        if (e.target.closest('[data-remove-composer-attachment]')) e.target.closest('.composer-attachment').remove();
      }));
      if (width < 820) await button.tap(); else await button.click();
      assert.equal(await page.locator('.composer-attachment').count(), 0, 'Nested icon keeps delegated removal working.');
      await page.close();
    }
  }
  assert.match(source, /remove\.innerHTML = iconMarkup\('close'\)/);
  assert.match(source, /remove\.dataset\.removeComposerAttachment = attachment\.id/);
  console.log('Composer remove: compact disk, stable hover/focus, 44px touch target; mobile/desktop, light/dark passed.');
} finally {
  await browser.close();
}
