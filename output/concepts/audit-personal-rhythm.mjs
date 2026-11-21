import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveAuditBrowser } from '../../scripts/audit-python.mjs';

const fragment = '/Users/meguneri/.codex/visualizations/2026/09/11/01a08efa-155f-7811-b1d3-75781ad87361/takt-personal-rhythm.html';
const html = readFileSync(fragment, 'utf8');
assert(!/<!doctype|<html|<head>|<body>/i.test(html));
assert(!/\bfetch\s*\(|XMLHttpRequest|WebSocket/.test(html));
assert(Buffer.byteLength(html) < 1_000_000);
const browser = await chromium.launch({ executablePath: resolveAuditBrowser(), headless: true });
const results = [];
try {
  for (const colorScheme of ['dark', 'light']) {
    for (const width of [1024, 736, 360, 320]) {
      const page = await browser.newPage({ viewport: { width: width + 32, height: 1100 }, colorScheme });
      page.setDefaultTimeout(5000);
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.goto(pathToFileURL(resolve('output/concepts/takt-personal-rhythm-preview.html')).href);
      const frame = page.frameLocator('iframe');
      await frame.locator('#tk-rhythm .tk-bubble').first().waitFor();
      for (const variant of ['#tk-rhythm', '#tk-closer']) {
        if (variant === '#tk-closer') await frame.locator('.viz-carousel-next').click();
        const app = frame.locator(variant);
        console.log(colorScheme, width, variant, await frame.locator('.viz-carousel').getAttribute('data-active-variant'));
        if (!(await app.locator('textarea').isVisible())) {
          console.log(await app.evaluate(el => ({hidden:el.closest('section').hidden,body:el.querySelector('.tk-body').textContent,composerHidden:el.querySelector('.tk-composer-wrap').hidden})));
        }
        const textarea = app.locator('textarea');
        await textarea.fill('Сохранённая мысль');
        await app.locator('[data-chat="olya"]').filter({ visible: true }).first().click();
        await textarea.fill('Другой черновик');
        await app.locator('[data-chat="mira"]').filter({ visible: true }).first().click();
        assert.equal(await textarea.inputValue(), 'Сохранённая мысль');
        await app.locator('[data-action="reply"][data-message="m1"]').click();
        await app.locator('[data-chat="olya"]').filter({ visible: true }).first().click();
        await app.locator('[data-chat="mira"]').filter({ visible: true }).first().click();
        assert(await app.locator('.tk-reply').isVisible());
        await app.locator('[data-action="return"]').filter({ visible: true }).first().click();
        await app.locator('[data-note="m3"]').fill('Не забыть карту');
        await app.locator('[data-action="source"]').click();
        assert(await app.locator('[data-message-row="m3"]').evaluate(el => el.classList.contains('is-source')));
        assert.equal(await textarea.inputValue(), 'Сохранённая мысль');
        await app.locator('[data-action="return"]').filter({ visible: true }).first().click();
        assert.equal(await app.locator('[data-note="m3"]').inputValue(), 'Не забыть карту');
        await app.locator('[data-action="remove"]').click();
        assert.equal(await app.locator('.tk-return-card').count(), 0);
        await app.locator('[data-action="undo"]').click();
        assert.equal(await app.locator('[data-note="m3"]').inputValue(), 'Не забыть карту');
        await app.locator('[data-action="source"]').click();
        await app.locator('[data-action="materials"]').first().click();
        await app.locator('[data-action="source"]').click();
        assert(await app.locator('[data-message-row="m3"]').evaluate(el => el.classList.contains('is-source')));
        await app.locator('[data-action="focus"]').click();
        assert(await app.evaluate(el => el.classList.contains('is-focus')));
        await app.locator('[data-action="focus"]').click();
        assert.equal(await textarea.inputValue(), 'Сохранённая мысль');
        await textarea.press('Shift+Enter');
        assert((await textarea.inputValue()).includes('\n'));
        await textarea.press('Enter');
        assert.equal(await textarea.inputValue(), '');
        assert.equal(await app.locator('[data-message-row="local-0"]').count(), 1);
        const overflow = await app.evaluate(el => {
          const bounds = el.getBoundingClientRect();
          return [...el.querySelectorAll('button,input,textarea,.tk-bubble')].filter(node => {
            const r = node.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && (r.right > bounds.right + 1 || r.left < bounds.left - 1);
          }).map(node => node.outerHTML.slice(0,160));
        });
        assert.deepEqual(overflow, [], `${colorScheme}/${width}/${variant}: overflow`);
        if (colorScheme === 'dark' && width === 1024) await app.screenshot({ path: resolve(`output/concepts/takt-rhythm-${variant.slice(4)}.png`) });
      }
      assert.deepEqual(errors, []);
      results.push({ colorScheme, width, checks: 'drafts/replies/source/notes/undo/materials/focus/keyboard/overflow', status: 'PASS' });
      await page.close();
    }
  }
  console.log(JSON.stringify({ results }, null, 2));
} finally { await browser.close(); }
