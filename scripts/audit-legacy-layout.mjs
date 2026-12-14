import assert from 'node:assert/strict';
import {resolve} from 'node:path';

// Simulate missing capabilities in an up-to-date engine. This is intentionally
// a regression check for individual fallbacks, not an Android version claim.
export async function auditLegacyLayout({browser, base, output, report, width}) {
  const phone = width < 821;
  const context = await browser.newContext({viewport:{width,height:phone ? 680 : 850}, reducedMotion:'reduce',
    hasTouch:phone, isMobile:phone, serviceWorkers:'block'});
  assert.equal((await context.request.post(base+'/api/auth/demo')).status(), 200);
  const page = await context.newPage();
  page.setDefaultTimeout(9000);
  page.on('pageerror', e => report.errors.push(String(e)));
  await page.addInitScript(() => {
    delete Crypto.prototype.randomUUID;
    delete Array.prototype.at;
    delete String.prototype.at;
    delete String.prototype.replaceAll;
    delete Object.hasOwn;
    delete window.structuredClone;
    delete Element.prototype.replaceChildren;
    delete DocumentFragment.prototype.replaceChildren;
    delete URLSearchParams.prototype.size;
    delete Intl.Segmenter;
    delete HTMLElement.prototype.showPopover;
    delete HTMLElement.prototype.hidePopover;
    delete Animation.prototype.finished;
    delete Element.prototype.getAnimations;
  });
  if (process.argv.includes('--native-assets')) {
    // Keep the simulated web transport, exercise the minified code actually
    // shipped to WebView instead of the development sources.
    await page.route('**/static/js/bundle-*.js?*', route => {
      const file = new URL(route.request().url()).pathname.split('/').pop();
      assert.match(file, /^bundle-[a-z0-9-]+\.js$/);
      return route.fulfill({path:resolve('native-client-dist/static/js', file), contentType:'text/javascript'});
    });
  }
  await page.route('**/static/css/messenger.css?*', async route => {
    const response = await route.fetch();
    const body = (await response.text())
      .replace(/:(is|has|where)\(/g, ':unsupported(')
      .replace(/\binset:/g, 'unsupported-inset:')
      .replace(/\baspect-ratio:/g, 'unsupported-ratio:')
      .replace(/\bcolor-mix\(/g, 'unsupported-color(')
      .replace(/(\d)[dl]vh/g, '$1oldvh');
    await route.fulfill({contentType:'text/css', body});
  });
  try {
    await page.goto(base);
    const card = page.locator('.view-card[data-chat-id="1"]');
    await card.waitFor();
    const navigation = await page.locator('.nav-rail').boundingBox();
    await page.screenshot({path:resolve(output, 'legacy-list-' + width + '.png')});
    await card.click();
    await page.locator('.message-row[data-message-id]').first().waitFor();
    const input = page.locator('[data-message-input]');
    if (phone) await page.waitForFunction(() =>
      parseFloat(document.documentElement.style.getPropertyValue('--takt-viewport-height')) === innerHeight);
    await input.click();
    assert.ok(await input.evaluate(node => node === document.activeElement || node.contains(document.activeElement)));
    if (phone) await page.setViewportSize({width,height:440});
    if (phone) await page.waitForSelector('html[data-composer-keyboard]');
    await page.screenshot({path:resolve(output, 'legacy-chat-' + width + '.png')});
    const sizes = await page.evaluate(() => {
      const rect = selector => document.querySelector(selector).getBoundingClientRect();
      return {chatWidth:rect('.chat-panel').width, inputWidth:rect('[data-message-input]').width, header:rect('.chat-header').top,
        history:rect('.message-area').height, bottom:rect('.composer').bottom, height:innerHeight,
        overflow:document.documentElement.scrollWidth > innerWidth};
    });
    report.compatibility.push({width, navigation, sizes});
    assert.ok(!sizes.overflow && sizes.header >= -1 && sizes.inputWidth > 80 && sizes.history > 120 && sizes.bottom <= sizes.height + 1, JSON.stringify(sizes));
    if (phone) {
      assert.ok(navigation.y + navigation.height >= 678, 'Navigation must stay at the bottom');
      assert.ok(sizes.chatWidth >= width - 2 && sizes.bottom >= sizes.height - 2);
    }
    const text = 'Проверка отправки ' + width + ' ' + Date.now();
    await input.fill(text);
    await page.locator('.composer [data-action="send"]').click();
    await page.waitForFunction(value => [...document.querySelectorAll('.message-row[data-message-id]')]
      .some(row => Number(row.dataset.messageId) > 0 && row.textContent.includes(value)), text);
    const palette = await page.evaluate(() => {
      const root = document.documentElement;
      const previous = {...root.dataset};
      Object.assign(root.dataset, {theme:'dark',themeVariant:'kda-firestar',messageColor:'mint'});
      const result = ['--surface','--soft','--line','--muted','--chosen-message-background'].map(key =>
        getComputedStyle(root).getPropertyValue(key).trim());
      for (const key of ['theme','themeVariant','messageColor']) {
        if (previous[key] === undefined) delete root.dataset[key];
        else root.dataset[key] = previous[key];
      }
      return result;
    });
    assert.ok(palette.every(color => color && !color.includes('unsupported-color')), JSON.stringify(palette));
    if (phone) {
      await page.locator('[data-action="mobile-back"]').click();
      await card.waitFor();
      const settings = page.locator('.mobile-settings-button');
      await settings.click();
      const pane = page.locator('.settings-shell');
      await pane.waitFor();
      const box = await pane.boundingBox();
      assert.ok(box.y >= 0 && box.y + box.height <= 441 && box.width <= width);
      await page.screenshot({path:resolve(output, 'legacy-settings-' + width + '.png')});
      await page.keyboard.press('Escape');
      await pane.waitFor({state:'hidden'});
    }
  } catch (error) {
    report.errors.push({width, message:String(error), state:await page.evaluate(() => ({
      focus:document.activeElement?.className, height:innerHeight,
      layout:document.documentElement.style.getPropertyValue('--takt-viewport-height'),
      wallpaper:document.documentElement.style.getPropertyValue('--takt-wallpaper-height'),
    }))});
    await page.screenshot({path:resolve(output, 'legacy-failure-' + width + '.png')});
    throw error;
  } finally { await context.close(); }
}
