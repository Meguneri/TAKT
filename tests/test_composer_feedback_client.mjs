import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { resolveAuditBrowser } from '../scripts/audit-python.mjs';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const html = read('templates/messenger.html');
const icons = html.match(/<svg class="icon-sprite"[\s\S]*?<\/svg>/)[0];
const feedback = html.match(/<div class="composer-feedback"[^>]*>[\s\S]*?<\/div>/)[0];
const row = html.match(/<div class="composer-row">[\s\S]*?<\/div>/)[0];
const css = read('static/css/messenger.css');

// The real draft, button, command and send code runs up to the outbox. No server or account.
function wireComposer() {
  const app = document.querySelector('.messenger-app'), q = s => app.querySelector(s);
  const navigation = { activeChatId: 7 };
  const getChatId = () => navigation.activeChatId;
  const messageInput = q('[data-message-input]'), noop = () => {};
  const photos = ['a', 'b'].map(id => ({ id, kind: 'image', file: new File([id], id + '.jpg', {type: 'image/jpeg'}) }));
  const composerDraftAttachments = (id = getChatId()) => id === 7 ? photos : [];
  const queue = new Map(), attempts = [];
  let sends = 0, write = async () => {};
  const deps = {
    app, navigation, getChatId, messageInput, composerDraftAttachments, tr: ru => ru,
    getState: () => ({current_user: {id: 1}, chats: [{id: 7}, {id: 8}]}), isReady: () => true, isLocalReady: () => true,
    composerSendLocks: new Set(), localComposerDrafts: new Map(), draftSyncChains: new Map(), composerImagePreparations: new Map(),
    composerPreparationStates: new Map(), conversationCache: new Map(), outboxMemory: queue, messageTextLimit: 12000,
    composerRow: q('.composer-row'), composerCharacterCount: q('output'), sendButton: q('.send-button'),
    mobileLayoutPreference: matchMedia('(max-width: 820px)'), getReply: noop, getReplyTarget: () => null, clearReply: noop,
    getCompressUploads: noop, renderComposerAttachments: noop, clearComposerAttachments: () => { photos.length = 0; },
    stopTyping: noop, closeFloatingMenus: noop, scheduleOutboxFlush: noop, prepareOutboxPreviewFrames: noop,
    renderOutboxItem: noop, attachmentStorageUnavailable: () => false, waitForClientOperation: task => task,
    writeComposerRecord: record => write(record), listOutboxItems: async () => [...queue.values()],
    prepareAttachmentForUpload: async (file, kind) => {
      if (sends === 1 && file === photos[1].file) throw new DOMException('private-path', 'NotReadableError');
      return {file, kind};
    },
    outboxStoreOperation: async (_, operation) => {
      const ids = [];
      operation({put: item => ids.push(item.clientId)});
      attempts.push(ids);
      if (sends === 2) throw new Error('private-path');
    },
  };
  const drafts = window.TaktComposerDrafts(deps);
  const controls = window.TaktComposerControls({...deps, ...drafts});
  const {sendMessage} = window.TaktComposerSend({...deps, ...drafts, ...controls, focusComposer: noop});
  const commands = window.TaktConversationCommands({...deps, ...drafts, sendMessage: () => { sends++; return sendMessage(); }});
  app.addEventListener('click', event => {
    const button = event.target.closest('[data-action]');
    if (button) commands[button.dataset.action](button);
  });
  messageInput.value = 'Вечер у моря';
  controls.syncComposerState();
  window.captionHints = () => {
    const hints = [messageInput.placeholder], second = photos.pop();
    controls.syncComposerState();
    hints.push(messageInput.placeholder);
    photos.push({kind:'file'});
    controls.syncComposerState();
    hints.push(messageInput.placeholder);
    photos[1] = second;
    controls.syncComposerState();
    return hints;
  };
  window.snapshot = () => [sends, messageInput.value, photos.map(p => p.file.name), queue.size];
  window.result = () => [attempts, [...queue.values()].filter(i => i.type === 'album').map(a => [a.body, a.attachments.map(p => p.file.name)])];
  window.lateSave = async switchChat => {
    if (!photos.length) photos.push({id:'c', kind:'image', file:new File(['c'],'c.jpg')});
    let reject;
    write = () => new Promise((_, fail) => { reject = fail; });
    messageInput.value = 'Предыдущее';
    const pending = drafts.persistDraft().catch(noop);
    if (switchChat) {
      drafts.showComposerSaveError(new Error(), true);
      navigation.activeChatId = 8;
      drafts.applyDraft(8);
    } else {
      messageInput.value = 'Новое';
      drafts.captureLocalComposer();
    }
    controls.syncComposerState();
    reject(new Error('late'));
    await pending;
  };
}

test('photo feedback can be dismissed and retried without losing the selection or leaking to another chat', {timeout:45000}, async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(() => browser.close());
  for (const width of [360,1280]) {
    const phone = width === 360;
    const page = await browser.newPage({viewport: {width, height: 720}, hasTouch: phone, reducedMotion: 'reduce'});
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => route.request().isNavigationRequest() ? route.fulfill({contentType:'text/html; charset=utf-8',body:`
      <!doctype html><html lang="ru" data-theme="dark" data-app-shell="native" data-native-platform="${phone?'android':'windows'}">
      <style>${css}</style><body>${icons}<main class="messenger-app chat-open"><div class="app-shell">
      <aside></aside><aside></aside><section class="chat-panel"><div style="flex:1"></div>
      <footer class="composer">${feedback}${row}</footer></section></div></main>`}) : route.abort());
    await page.goto('https://fixture.test/');
    page.setDefaultTimeout(5000);
    for (const name of ['composer-drafts','composer-controls','composer-send','conversation-commands']) {
      await page.addScriptTag({content:read('static/js/' + name + '.js')});
    }
    await page.evaluate(wireComposer);
    const standard = 'Напишите сообщение...';
    assert.deepEqual(await page.evaluate(() => captionHints()),
      phone ? ['Подпись к альбому…','Подпись к фото…',standard] : [standard,standard,standard]);
    const press = button => phone ? button.tap() : button.click();
    const send = page.getByRole('button',{name:'Отправить',exact:true});
    const status = page.getByRole('status').filter({hasText:/фото/i});
    const close = page.getByRole('button',{name:'Скрыть уведомление'});
    const retry = page.getByRole('button',{name:'Повторить',exact:true});
    const panel = page.locator('[data-composer-feedback]');
    const kept = count => [count,'Вечер у моря',['a.jpg','b.jpg'],0];
    await press(send);
    const firstError = await status.innerText();
    assert.match(firstError, /прочитать фото №2\. Выберите его заново/i);
    assert.doesNotMatch(firstError, /черновик|альбом|из 2|private-path/i);
    assert.equal(await status.getAttribute('aria-atomic'),'true');
    const [text, repeat, x, input] = await Promise.all([status,retry,close,page.locator('.composer-row')].map(el => el.boundingBox()));
    assert.ok(x.width >= 44 && x.height >= 44 && repeat.height >= 44 && repeat.width >= 44);
    assert.ok(text.x >= 0 && text.x+text.width <= repeat.x && repeat.x+repeat.width <= x.x && x.x+x.width <= width);
    assert.ok([text,repeat,x].every(box => box.y+box.height <= input.y));
    assert.ok(await close.locator('svg').evaluate(svg => svg.getBBox().width > 0));
    if (phone) await close.tap(); else await close.press('Enter');
    assert.equal(await panel.isVisible(),false);
    assert.deepEqual(await page.evaluate(() => snapshot()), kept(1));
    await press(send);
    assert.doesNotMatch(await status.innerText(), /черновик|private-path/i);
    const resume = page.getByRole('button',{name:'Повторить отправку'});
    assert.equal(await resume.getAttribute('aria-disabled'),'false');
    assert.equal(await resume.locator('svg use').getAttribute('href'),'#icon-restore');
    assert.ok(await resume.locator('svg').evaluate(svg => svg.getBBox().width > 0));
    if (phone) {
      await close.tap();
      assert.deepEqual(await page.evaluate(() => snapshot()),kept(2));
      await resume.tap();
    } else await retry.click();
    await panel.waitFor({state:'hidden'});
    assert.deepEqual(await page.evaluate(() => snapshot()),[3,'',[],2]);
    assert.equal(await page.locator('[data-message-input]').evaluate(field => field.placeholder), standard);
    assert.ok(await send.isDisabled());
    assert.equal(await send.locator('svg use').getAttribute('href'),'#icon-send');
    const [attempts,albums] = await page.evaluate(() => result());
    assert.equal(attempts.length,2);
    assert.equal(new Set(attempts[0]).size,2);
    assert.deepEqual(attempts[0],attempts[1]);
    assert.deepEqual(albums,[['Вечер у моря',['a.jpg','b.jpg']]]);
    for (const changeChat of [false,true]) {
      await page.evaluate(switchChat => lateSave(switchChat),changeChat);
      assert.equal(await panel.isVisible(),false);
      assert.equal(await page.locator('textarea').inputValue(),changeChat?'':'Новое');
    }
    assert.deepEqual(errors,[]);
    await page.close();
  }
});
