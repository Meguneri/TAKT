import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { resolveAuditBrowser } from '../scripts/audit-python.mjs';

test('older WebViews finish viewer close, reaction removal and reconnection without Animation.finished', async () => {
  const browser = await chromium.launch({executablePath: resolveAuditBrowser(), headless: true});
  try {
    const template = readFileSync(new URL('../templates/messenger.html', import.meta.url), 'utf8');
    const dialog = template.match(/<dialog class="media-viewer"[\s\S]*?<\/dialog>/)[0];
    const scripts = ['video-playback', 'native-video-source', 'viewer-fullscreen', 'media-download',
      'media-viewer-gestures', 'media-viewer', 'message-reactions', 'client-connection']
      .map(name => readFileSync(new URL(`../static/js/${name}.js`, import.meta.url), 'utf8')).join('\n;\n');
    for (const width of [320, 1280]) {
      const page = await browser.newPage({viewport: {width, height: 680}});
      const errors = [];
      page.on('pageerror', error => errors.push(String(error)));
      await page.setContent('<button data-message-reaction>OK</button><div class="brand-icon"></div>' + dialog);
      await page.evaluate(() => {
        delete Animation.prototype.finished;
        delete Element.prototype.getAnimations;
      });
      await page.addScriptTag({content: scripts});
      await page.evaluate(cancel => {
        const app = document.body, motionPreference = {matches: false}, mediaViewer = document.querySelector('dialog');
        let closing;
        const viewer = TaktMediaViewer({
          mediaViewer, motionPreference, mobileLayoutPreference: matchMedia('(max-width: 820px)'),
          tr: text => text, motionValue: () => 60, easingValue: () => 'linear', syncCosmosAnimation() {},
          playMotion: (el, frames, options) => (closing = el.animate(frames, options)),
        });
        mediaViewer.showModal();
        viewer.closeMediaViewer();
        if (cancel) closing.cancel();
        const reactions = TaktMessageReactions({app, messageArea: app, motionPreference});
        reactions.animateReactionRemoval(document.querySelector('[data-message-reaction]'));
        const connection = TaktClientConnection({app, motionPreference});
        connection.syncConnectionBrandAnimation(true);
        connection.syncConnectionBrandAnimation(false);
      }, width === 320);
      await page.waitForFunction(() => !document.querySelector('dialog').open && document.querySelectorAll('button:not(dialog button)').length === 1,
        null, {timeout: 3000});
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally { await browser.close(); }
});

test('video quality and speed keyboard focus stays inside their own settings', async () => {
  const executablePath = resolveAuditBrowser();
  assert.ok(executablePath, 'A Chromium browser is required for the layout regression');
  const browser = await chromium.launch({ executablePath, headless: true });
  try {
    const css = readFileSync(new URL('../static/css/messenger.css', import.meta.url), 'utf8');
    for (const width of [1280, 390, 320]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      await page.setContent(`<style>${css}</style><style>body{margin:0}.media-viewer{display:block;width:100%;height:100%}</style>
        <div class="media-viewer is-video-viewer"><div class="media-viewer-video-controls" data-media-viewer-video-controls>
          <div class="media-viewer-timeline"><input type="range"><time>0:45 / 1:30</time></div>
          <button class="media-viewer-transport">▶</button><span class="media-viewer-controls-spacer"></span>
          <label class="media-viewer-setting"><span>Качество</span><select data-setting="quality"><option>1080p</option><option>720p</option></select></label>
          <label class="media-viewer-setting"><span>Скорость</span><select data-setting="speed"><option>1×</option><option>1.5×</option></select></label>
          <button data-action="viewer-toggle-mute">♪</button><button data-action="viewer-video-fullscreen">⛶</button>
        </div></div>`);
      for (const setting of ['quality', 'speed']) {
        const select = page.locator(`[data-setting="${setting}"]`);
        await select.focus();
        const shape = await select.evaluate(element => {
          const style = getComputedStyle(element), label = element.closest('label'), title = label.querySelector('span');
          const box = node => { const r = node.getBoundingClientRect(); return { top:r.top, bottom:r.bottom, left:r.left, right:r.right }; };
          return { outline:style.outlineStyle, ring:getComputedStyle(label).boxShadow,
            select:box(element), title:box(title), label:box(label), overflow:document.documentElement.scrollWidth > innerWidth };
        });
        assert.equal(shape.outline, 'none', JSON.stringify({width,setting,shape}));
        assert.match(shape.ring, /inset/, 'Keyboard focus must remain visible inside the setting');
        assert.ok(shape.title.bottom <= shape.select.top + .5, JSON.stringify({width,setting,shape}));
        assert.ok(shape.select.left >= shape.label.left && shape.select.right <= shape.label.right + .5);
        assert.equal(shape.overflow, false);
      }
      await page.close();
    }
  } finally { await browser.close(); }
});
