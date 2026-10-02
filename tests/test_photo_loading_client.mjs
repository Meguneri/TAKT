import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { resolveAuditBrowser } from '../scripts/audit-python.mjs';

test('photos fade into a stable tile without a moving loading stripe', async () => {
  const css = readFileSync(new URL('../static/css/messenger.css', import.meta.url), 'utf8');
  const executablePath = resolveAuditBrowser();
  assert.ok(executablePath, 'A Chromium browser is required for the photo audit.');
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    for (const width of [390, 1280]) for (const theme of ['light', 'dark']) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      await page.setContent(`<html data-theme="${theme}"><style>${css}</style><div class="message-row has-media"><div class="message-content"><div class="message-bubble"><figure class="message-media attachment-image is-loading" style="--media-aspect-ratio:1"><button class="message-media-open"><img data-preview-quality="thumb" alt="" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='200'%3E%3Crect width='200' height='200' fill='skyblue'/%3E%3C/svg%3E"></button></figure></div></div></div></html>`);
      const measure = () => page.locator('figure').evaluate(el => ({ width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height }));
      const before = await measure();
      const state = await page.locator('figure').evaluate(el => ({ background: getComputedStyle(el, '::after').backgroundImage, opacity: getComputedStyle(el.querySelector('img')).opacity }));
      assert.equal(state.opacity, '0');
      assert.ok(!state.background.includes('105deg'), 'No travelling band over photos.');
      // Seek the real CSS transition instead of assuming a headless browser
      // paints within 70ms while other regression files compete for CPU.
      const transition = await page.locator('figure').evaluate(el => {
        const img = el.querySelector('img');
        getComputedStyle(img).opacity;
        el.classList.remove('is-loading');
        getComputedStyle(img).opacity;
        const animation = img.getAnimations().find(item => item.transitionProperty === 'opacity');
        if (!animation) return {opacity: Number(getComputedStyle(img).opacity), duration: 0};
        const duration = animation.effect.getComputedTiming().duration;
        animation.pause(); animation.currentTime = duration / 2;
        return {opacity: Number(getComputedStyle(img).opacity), duration};
      });
      const opacity = transition.opacity;
      assert.equal(transition.duration, 260, 'The agreed photo fade remains enabled.');
      assert.ok(opacity > 0 && opacity < 1, `Photo fades rather than appearing abruptly: ${opacity}`);
      await page.locator('img').evaluate(el => el.getAnimations().filter(item => item.transitionProperty === 'opacity').forEach(item => item.finish()));
      assert.equal(await page.locator('img').evaluate(el => getComputedStyle(el).opacity), '1');
      assert.deepEqual(await measure(), before, 'Loading does not move surrounding messages.');
      assert.equal(await page.locator('img').evaluate(el => getComputedStyle(el).filter), 'blur(3px)', 'Tiny thumbnail retains its soft preview.');
      assert.equal(await page.locator('img').evaluate(el => getComputedStyle(el).backfaceVisibility), 'hidden', 'Blurred preview retains a stable compositing surface.');
      assert.notEqual(await page.locator('img').evaluate(el => getComputedStyle(el).transform), 'none');
      await page.locator('figure').evaluate(el => el.classList.add('is-spoiler'));
      assert.equal(await page.locator('.message-media-open').evaluate(el => getComputedStyle(el).filter), 'blur(32px)', 'Loading must not reveal spoiler photos.');
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const durations = await page.locator('img').evaluate(el => getComputedStyle(el).transitionDuration);
      assert.ok(durations.split(',').every(value => parseFloat(value) < .001), 'Reduced motion disables the visible fade.');
      await page.close();
    }
  } finally { await browser.close(); }
});
