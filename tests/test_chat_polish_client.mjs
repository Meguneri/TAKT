import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { resolveAuditBrowser } from '../scripts/audit-python.mjs';
const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');

test('only confirmed saved messages get stars, including after receipt updates', () => {
  const source = read('static/js/message-rows.js');
  const context = { tr: ru => ru, isSavedChat: id => id === 8, iconMarkup: name => name };
  vm.runInNewContext(source.slice(source.indexOf('  const syncReceipt ='), source.indexOf('  const syncMessageRowState =')) + 'globalThis.sync = syncReceipt;', context);
  for (const [chat_id, flags, status, icon] of [
    [7, {}, 'sent', 'mail'], [7, {read_at:1}, 'read','mail-open'],
    [8, {}, 'saved','star'], [8, {read_at:1}, 'saved','star'],
    [8, {failed:true}, 'failed'], [8, {pending:true}, 'sending'], [8, {queued:true}, 'queued'],
  ]) {
    const node = {dataset:{},setAttribute(){}};
    context.sync(node, {chat_id, ...flags});
    assert.equal(node.dataset.status,status);
    assert.equal(node.innerHTML,icon);
  }
});

test('theme card, artwork tint, actions and narrow call rows', async () => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  try {
    for (const width of [1280,390]) {
      const page = await browser.newPage({viewport:{width,height:800}});
      await page.addStyleTag({content:read('static/css/messenger.css')});
      await page.addStyleTag({content:'* { transition: none !important; } .test-history { position: fixed; inset: 100px auto auto 100px; width: 500px; height: 200px; z-index: 20; }'});
      await page.evaluate(() => {
        document.body.innerHTML = `<div class="chat-panel has-no-chat"><div class="message-area"><div class="empty-conversation"><span></span><strong>Выберите чат</strong><p>Откройте переписку</p></div></div></div>
        <div class="message-area test-history"><div class="message-row outgoing"><div class="message-bubble">Test<span class="message-receipt" data-status="read"></span><div class="message-quick-actions"><button class="message-menu-trigger">...</button></div></div></div></div>
        <article class="call-card" style="width:240px"><div class="avatar avatar-blue" data-avatar-state="fallback">A</div><div class="call-card-copy"><strong>ОченьДлинноеИмяБезПробеловДляПроверки</strong><span>Аудио · Завершён · 20:48</span></div><button aria-label="Открыть чат"><svg class="ui-icon"></svg></button></article>`;
      });
      const paint = (theme, color) => page.evaluate(([theme,color]) => {
        const root = document.documentElement;
        root.dataset.theme = theme === 'light' ? 'light' : 'dark';
        root.dataset.themeVariant = theme;
        root.dataset.messageColor = 'rose';
        root.style.transition = 'none';
        for (const key of ['outgoing','detail','accent','incoming']) root.style.setProperty('--aestryon-'+key,color);
        const style = s => getComputedStyle(document.querySelector(s));
        const card = document.querySelector('.call-card');
        return [style('.empty-conversation').borderTopWidth, style('.message-bubble').background,
          style('.message-receipt').color, style('.message-quick-actions button').background,
          style('.avatar').backgroundImage, style('.avatar').borderColor,
          card.scrollWidth <= card.clientWidth, style('.call-card-copy strong').textOverflow];
      },[theme,color]);
      for (const theme of ['light','dark','cosmos','kda-firestar','graphite','aestryon']) {
        const result = await paint(theme,'#4286ac');
        assert.equal(result[0],'1px',theme);
        assert.deepEqual(result.slice(6), [true,'ellipsis']);
        if (theme === 'aestryon') {
          const next = await paint(theme,'#85a764');
          for (const index of [1,2,3,4,5]) assert.notEqual(result[index],next[index]);
          assert.match(next[4],/linear-gradient/);
          // Touch layouts use the long-press menu instead of hover controls.
          if (width < 820) continue;
          await page.locator('.message-bubble').hover();
          const menu = page.locator('.message-menu-trigger');
          await menu.hover();
          await page.waitForSelector('.message-menu-trigger:hover', {timeout:3000});
          const hovered = await paint(theme,'#85a764');
          assert.notEqual(hovered[3],next[3], 'Hover should remain visible');
          assert.notEqual((await paint(theme,'#4286ac'))[3],hovered[3], 'Hover should track the artwork');
        }
      }
      await page.close();
    }
  } finally { await browser.close(); }
});

test('Groups reuse chat cards, including unread counts and avatar nodes, and exclude feeds', () => {
  const window = {};
  vm.runInNewContext(read('static/js/conversation-cards.js'), {window});
  const make = (tag, className='', textContent='') => ({tag, className, textContent, dataset:{}, children:[],
    setAttribute(key,value){this[key]=value;},hasAttribute(){return false;},append(...nodes){this.children.push(...nodes);}});
  const list = {children:[], removeAttribute(){}, querySelectorAll(){return this.children;},
    insertBefore(node){this.children.push(node);}};
  const group = {kind:'group',id:1,title:'Team',member_count:3,unread_count:7};
  const state = {chats:[group,{kind:'direct',id:2},{kind:'group',id:3,feed_key:'news'}]};
  const ui = window.TaktConversationCards({list,make,getState:()=>state,getActiveChatId:()=>0,
    getLocale:()=> 'ru',tr:ru=>ru,iconMarkup:()=>'',formatTime:()=> '09:37',chatCardMediaPreview:()=>make('span'),
    captureListAvatars:()=>new Map(),reuseListAvatar:()=>make('span'),syncAttentionIndicator(){},
    chatShownInChats:chat=>chat.id===1,chatListStatus:()=>({text:'3 участника'}),
    renderChatCardStatus:(node,status)=>node.textContent=status.text});
  ui.renderChats();
  const original = list.children[0], avatar = original.children[0];
  ui.renderSpaces();
  assert.equal(list.children.length,1);
  assert.equal(list.children[0],original);
  assert.equal(original.children[0],avatar);
  const unread=original.children[1].children[0].children[2];
  assert.equal(unread.textContent,'7');
  assert.equal(unread.children.length,0);
  assert.equal(unread.role,'img');
  assert.equal(unread['aria-label'],'Непрочитанных сообщений: 7');
  assert.equal(unread.title,unread['aria-label']);
  assert.equal(original.children[1].children[2].textContent,'3 участника');
});

test('compact feeds retain their controls and unread counts on desktop and phones', async () => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  try {
    const page = await browser.newPage();
    await page.addStyleTag({content:read('static/css/messenger.css')});
    for (const file of ['conversation-cards','conversation-list']) {
      await page.addScriptTag({content:read('static/js/'+file+'.js')});
    }
    for (const width of [1280,390,320]) {
      await page.setViewportSize({width,height:800});
      const box = await page.evaluate(width => {
        document.documentElement.dataset.theme = 'dark';
        document.body.innerHTML = '<div class="messenger-app"><section class="list-panel" style="position:static;width:'+Math.min(280,width)+'px"><div class="inbox-list"></div></section></div>';
        const list = document.querySelector('.inbox-list');
        const make = (tag,cls='',text='') => Object.assign(document.createElement(tag),{className:cls,textContent:text});
        const feeds = [{key:'memes',title:'Мемы',source_name:'Пикабу',subscribed:true,chat_id:12},
          {key:'news',title:'Новости',source_name:'Коммерсантъ',subscribed:false}];
        window.TaktConversationList({list,make,tr:ru=>ru,iconMarkup:()=>'<svg class="ui-icon"></svg>',
          getState:()=>({feeds,chats:[{id:12,unread_count:1643,last_message:'Первый заголовок\n\nИсточник: Пикабу\nhttps://pikabu.ru/story/example_123'}]}),getActiveChatId:()=>0}).renderFeeds();
        const card = list.querySelector('.feed-card');
        return {height:card.offsetHeight,overflow:list.scrollWidth>list.clientWidth,summary:card.querySelector('.feed-card-summary')?.textContent,
          targets:[...list.querySelectorAll('.feed-chat-visibility, .feed-subscribe-button')].map(e=>e.offsetHeight),
          count:card.querySelector('.view-card-count').textContent};
      },width);
      assert.equal(box.count,'1643');
      assert.equal(box.summary,'Первый заголовок');
      assert.ok(box.height>0 && box.height<=110,JSON.stringify(box));
      assert.ok(!box.overflow && box.targets.length===3 && box.targets.every(h=>h>=44),JSON.stringify(box));
    }
  } finally { await browser.close(); }
});
