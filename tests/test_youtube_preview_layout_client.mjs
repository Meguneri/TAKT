import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { resolveAuditBrowser } from '../scripts/audit-python.mjs';

test('YouTube card fills its message symmetrically with the linked title above the video', async () => {
  const executablePath = resolveAuditBrowser();
  assert.ok(executablePath, 'A Chromium browser is required for the layout audit.');
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const css = readFileSync(new URL('../static/css/messenger.css', import.meta.url), 'utf8');
    for (const width of [390, 1280]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      await page.setContent(`<style>${css}</style><style>
        html,body { width: 100%; height: 100%; margin: 0; }
        .message-row { width: ${width < 500 ? '100%' : '760px'}; max-width: 100%; margin: 24px auto; }
      </style><div class="message-row outgoing"><div class="message-content"><div class="message-bubble-line"><div class="message-bubble-stack"><div class="message-bubble">
        <p class="message-body">https://www.youtube.com/watch?v=IpFX2vq8HKw</p>
        <a class="message-link-preview youtube-preview" href="https://www.youtube.com/watch?v=IpFX2vq8HKw">
          <span class="message-link-preview-copy"><strong class="youtube-preview-title">yung kai - blue (official music video)</strong><small>youtube.com/watch</small></span>
          <span class="youtube-preview-media"><span class="youtube-preview-play"></span></span>
        </a>
      </div></div></div></div></div>`);
      const boxes = await page.evaluate(() => {
        const rect = (selector) => {
          const { left, right, top, bottom, width } = document.querySelector(selector).getBoundingClientRect();
          return { left, right, top, bottom, width };
        };
        return { bubble: rect('.message-bubble'), card: rect('.youtube-preview'),
          title: rect('.youtube-preview-title'), media: rect('.youtube-preview-media'),
          viewportOverflow: document.documentElement.scrollWidth > innerWidth };
      });
      assert.ok(boxes.title.bottom <= boxes.media.top, JSON.stringify({ width, boxes }));
      assert.ok(Math.abs(boxes.card.left - boxes.media.left) <= 1.5, JSON.stringify({ width, boxes }));
      assert.ok(Math.abs(boxes.card.right - boxes.media.right) <= 1.5, JSON.stringify({ width, boxes }));
      assert.ok(boxes.bubble.right - boxes.card.right < 18, JSON.stringify({ width, boxes }));
      assert.ok(boxes.card.width > (width < 500 ? 260 : 350), JSON.stringify({ width, boxes }));
      assert.equal(boxes.viewportOverflow, false);
      await page.close();
    }
  } finally { await browser.close(); }
});
