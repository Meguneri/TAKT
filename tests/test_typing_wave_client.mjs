import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { resolveAuditBrowser } from '../scripts/audit-python.mjs';

test('typing wave preserves layout, selection, input and reduced motion', async () => {
  const css = readFileSync(new URL('../static/css/messenger.css', import.meta.url), 'utf8');
  const browser = await chromium.launch({ executablePath: resolveAuditBrowser(), headless: true });
  try {
    for (const width of [390, 1280]) for (const theme of ['light', 'dark']) {
      const page = await browser.newPage({ viewport: { width, height: 844 } });
      await page.setContent(`<style>${css}</style><div data-theme="${theme}" style="--primary:#9874ea"><article class="view-card is-active" style="width:280px;height:100px"><button>Открыть</button></article></div>`);
      const result = await page.evaluate(() => {
        const card = document.querySelector('.view-card');
        const rect = () => { const r = card.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; };
        const before = rect();
        card.classList.add('is-peer-composing');
        const style = getComputedStyle(card, '::after');
        const animation = card.getAnimations({ subtree: true }).find(item => item.animationName === 'takt-composing-light-wave');
        animation.pause(); animation.currentTime = 800;
        const start = getComputedStyle(card, '::after').backgroundPosition;
        animation.currentTime = 2600;
        const end = getComputedStyle(card, '::after').backgroundPosition;
        return { before, after: rect(), duration: style.animationDuration, pointer: style.pointerEvents,
          selected: card.classList.contains('is-active'), start, end };
      });
      assert.deepEqual(result.before, result.after);
      assert.equal(result.duration, '4s');
      assert.equal(result.pointer, 'none');
      assert.equal(result.selected, true);
      assert.notEqual(result.start, result.end);
      await page.locator('button').click();
      await page.emulateMedia({ reducedMotion: 'reduce' });
      assert.equal(await page.locator('.view-card').evaluate(card => getComputedStyle(card, '::after').animationName), 'none');
      await page.locator('.view-card').evaluate(card => card.classList.remove('is-peer-composing'));
      assert.equal(await page.locator('.view-card').evaluate(card => getComputedStyle(card, '::after').animationName), 'none');
      await page.close();
    }
  } finally { await browser.close(); }
});
