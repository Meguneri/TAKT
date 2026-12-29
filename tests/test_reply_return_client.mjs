import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { resolveAuditBrowser } from '../scripts/audit-python.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const controls = read('templates/messenger.html').match(/<div class="history-actions"[^]*?<\/div>/)[0];
const navigation = read('static/js/message-navigation.js');

test('inline quote jumps offer one exact return in the same chat and session', async t => {
  const browser = await chromium.launch({executablePath: resolveAuditBrowser()});
  t.after(() => browser.close());
  for (const width of [320, 1280]) {
    const page = await browser.newPage({viewport: {width, height: 650}, reducedMotion: 'reduce', hasTouch: width === 320});
    await page.setContent(`<style>${read('static/css/messenger.css')}
      main {height:450px;overflow:auto} article {min-height:250px}</style>${controls}<main></main>`);
    await page.addScriptTag({content: navigation});
    await page.evaluate(() => {
      const area = document.querySelector('main');
      const row = (id, target) => {
        const article = document.createElement('article');
        article.className = 'message-row';
        article.dataset.messageId = id;
        if (target) article.innerHTML = `<button class="message-quote" data-reply-id="${target}">Quote</button>`;
        if (id === 99) {
          const quote = article.firstChild;
          quote.classList.add('is-fragment');
          quote.innerHTML = '<span class="message-quote-copy"><span class="message-quote-text">у маяка</span></span>';
        }
        if (id === 10) article.insertAdjacentHTML('beforeend', '<p class="message-body">Встречаемся у <b>маяка</b> в семь</p>');
        return article;
      };
      window.state = {chat: 7, generation: 1, epoch: 0, focus: 0, requests: [], errors: []};
      window.nav = TaktMessageNavigation({
        app: document, messageArea: area, tr: ru => ru, motionPreference: {matches: true},
        getActiveChatId: () => state.chat, getRenderedChatId: () => state.chat,
        getSessionGeneration: () => state.generation, getNavigationEpoch: () => state.epoch,
        getCachedFocus: () => state.focus, isNavigating: () => false, releaseConversationEnd() {},
        showToast: text => state.errors.push(text),
        async openChat(chat, preserve, reveal, manual, focus) {
          state.requests.push([chat, focus]);
          state.epoch++;
          if (state.defer) await new Promise(resolve => { state.resume = resolve; });
          if (state.fail) return null;
          state.focus = focus;
          area.replaceChildren(row(focus, focus === 99 ? 10 : null));
          nav.syncHistoryActions(chat, focus);
          return {focus_message_id: focus};
        },
      });
      area.addEventListener('click', e => nav.jumpToReplySource(e.target.closest('button')?.dataset.replyId, e.target.closest('button')));
      area.append(row(1), row(10, 1), row(99, 10));
    });
    const back = page.getByRole('button', {name: 'К ответу', exact: true});
    const quote = id => page.locator(`[data-message-id="${id}"] button`);
    const focused = id => page.locator(`[data-message-id="${id}"].is-reply-focus`);
    const phrase = () => page.evaluate(() => CSS.highlights?.get('takt-reply')?.values().next().value?.toString() || '');
    const body = page.locator('[data-message-id="10"] .message-body');
    const before = await body.innerHTML();
    await quote(99).press('Enter');
    assert.equal(await phrase(), 'у маяка');
    assert.equal(await body.innerHTML(), before);
    assert.ok(await focused(10).count());
    assert.equal(await back.count(), 1);
    assert.ok(await back.evaluate(el => el === document.activeElement));
    await page.keyboard.press('Enter');
    assert.ok(await quote(99).evaluate(el => el === document.activeElement));
    assert.ok(await focused(99).count());
    assert.equal(await back.count(), 0);
    assert.ok(await page.locator('[data-history-actions]').isHidden());
    assert.equal(await phrase(), '');
    for (const markup of ['у маяка или у маяка', 'в парке', '<span class="text-format-spoiler" aria-expanded="false">у маяка</span>']) {
      await body.evaluate((el, markup) => { el.innerHTML = markup; }, markup);
      await quote(99).click();
      assert.equal(await phrase(), '');
      await back.click();
    }
    await quote(99).click();
    await quote(10).click();
    assert.equal(await back.count(), 1);
    await page.locator('[data-message-id="10"]').evaluate(el => el.classList.remove('is-reply-focus'));
    await back.click();
    assert.ok(await focused(10).count());
    assert.equal(await back.count(), 0);
    assert.deepEqual(await page.evaluate(() => state.requests), []);
    await quote(99).click();
    await page.evaluate(() => { state.chat++; nav.syncHistoryActions(state.chat, 0); });
    assert.equal(await back.count(), 0);
    await page.evaluate(() => { state.chat--; nav.syncHistoryActions(state.chat, 0); });
    await quote(99).click();
    await page.evaluate(() => { state.generation++; });
    await back.click();
    assert.equal(await back.count(), 0);
    assert.deepEqual(await page.evaluate(() => state.requests), []);

    // A retained row is offscreen for selection or editing, not a valid jump destination.
    await page.locator('[data-message-id="10"]').evaluate(el => el.classList.add('is-window-retained'));
    await quote(99)[width === 320 ? 'tap' : 'click']();
    await back.waitFor({timeout: 1500});
    assert.ok(await page.locator('[data-history-return]').isVisible());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.evaluate(() => { state.fail = true; });
    await back.click();
    assert.equal(await back.count(), 1);
    await page.evaluate(() => { state.fail = false; });
    await back.press('Enter');
    assert.deepEqual(await page.evaluate(() => state.requests), [[7, 10], [7, 99], [7, 99]]);
    assert.ok(await focused(99).count());
    assert.ok(await quote(99).evaluate(el => el === document.activeElement));
    assert.equal(await back.count(), 0);
    await page.evaluate(() => nav.jumpToReplySource(99)); // pin
    assert.equal(await back.count(), 0);

    await page.evaluate(() => { state.fail = true; });
    await quote(99).click();
    assert.equal(await back.count(), 0);
    await page.evaluate(() => { state.fail = false; state.defer = true; });
    await quote(99).click();
    await page.evaluate(() => { state.generation++; state.resume(); });
    assert.equal(await back.count(), 0);
    assert.deepEqual(await page.evaluate(() => state.errors), []);
    await page.close();
  }
});
