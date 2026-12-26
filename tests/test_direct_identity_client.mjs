import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const read = name => readFileSync(new URL('../static/'+name, import.meta.url), 'utf8');
test('dialogues identify both sides once per run and move the portrait without replacing earlier content', async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(()=>browser.close());
  for (const width of [320,390,820,821,1280,1920]) {
    const mobile=width<=820;
    const page = await browser.newPage({viewport:{width,height:850}, hasTouch:mobile, reducedMotion:'reduce'});
    await page.route('https://chat.invalid/', route=>route.fulfill({contentType:'text/html',body:
      '<!doctype html><html data-theme="dark" data-theme-variant="aurora"><style>'+read('css/messenger.css')+
      '.message-area{position:fixed;inset:0}</style><main class="message-area"></main></html>'}));
    await page.goto('https://chat.invalid/');
    for (const name of ['avatars','message-rows','conversation-render','outbox-messages']) {
      await page.addScriptTag({content:read('js/'+name+'.js')});
    }
    await page.evaluate(()=>{
      const noop=()=>{}, area=document.querySelector('main'), user={id:1, display_name:'Макс', avatar:'М'};
      const opts={
        messageArea:area, messagesById:new Map(), conversationRenderStart:new Map(), conversationWindows:new Map(),
        conversationRenderLimit:120, conversationRenderChunkSize:20, normalizeConversationWindowStart:()=>0,
        getRenderedChatId:()=>7, getChatId:()=>7, getLastMessageId:()=>0, getCurrentUser:()=>user,
        getState:()=>({current_user:user,chats:[{id:7,kind:'direct'}]}),
        make:(tag,className='',text='')=>Object.assign(document.createElement(tag),{className,textContent:text}),
        tr:text=>text,getLocale:()=>'ru',formatTime:()=>'12:00',iconMarkup:()=>'',extractMessageLinks:()=>[],
        messageReactions:noop,messageLinkPreview:noop,hasHotsEmoji:()=>false,firstMessageUrl:noop,
        messageAttachment:noop,messageAttachmentAlbum:noop,providerMedia:noop,canReachServer:()=>true,
        calendarDateKey:s=>s.slice(0,10),isGeneratedAlbumBody:noop,conversationDirty:new Set(),
        setAvatar:TaktAvatars({app:area,isAvatarImage:()=>false,avatarUserId:()=>0}).setAvatar,
        hasOutboxOperations:noop,combineConversationMessages:m=>m,optimisticMessagesByChat:new Map(),
        failedSendsByChat:new Map(),followsEnd:()=>true,scrollConversationToEnd:noop,animateMessages:noop,
        isLoadingEarlier:noop,syncHistoryActions:noop,syncPinnedMessages:noop,syncConversationDateDividers:noop,
        captureInlineMessageDraft:noop,readInlineMessageDraft:noop,restoreInlineMessageDraft:noop,
        releaseObservedMedia:noop,retainMessageMedia:noop,setRenderedChatId:noop,settleRemoteTyping:noop,
        setLastMessageId:noop,latestConfirmedMessageId:noop,restoreStoredConversationViewport:noop,
        observeConversationGeometry:noop,syncConversationJumpBottom:noop,mobileLayoutPreference:{matches:true},
        recordUiMetric:noop,measureConversationWindow:noop,syncEarlierMessagesControl:noop,
        syncLaterMessagesControl:noop,syncConversationWindowSpacers:noop,
      };
      Object.assign(opts,TaktMessageRows(opts));
      const {renderMessages}=TaktConversationRender(opts);
      const entries=[2,2,1,1].map((sender_id,i)=>({id:i+1,chat_id:7,sender_id,mine:sender_id===1,
        sender:'🌾 Алиса 🌱',avatar:sender_id===2?'🌾':'М',body:'Привет',kind:'text',created_at:'2026-12-01T12:00:00Z'}));
      window.refresh=(m=entries)=>renderMessages({chat:{id:7,kind:'direct'},messages:m});
      window.send=()=>TaktOutboxMessages(opts).renderOutboxItem({chatId:7,body:'Ещё',clientId:'one',createdAt:'2026-12-01T12:01:00Z'});
      window.group=()=>renderMessages({chat:{id:7,kind:'group'},messages:entries},false,true);
      window.refresh();
    });
    const ids = selector=>page.locator(selector).evaluateAll(nodes=>nodes.map(n=>n.closest('article').dataset.messageId));
    assert.deepEqual(await ids('.message-author:visible'),['1','3']);
    assert.deepEqual(await ids('.message-author-avatar:visible'),mobile ? [] : ['2','4']);
    assert.deepEqual(await page.locator('.message-author-avatar').allTextContents(),['А','М']);
    assert.equal(await page.locator('.incoming .message-author-avatar').getAttribute('data-profile-message-id'),'2');
    assert.equal(await page.locator('.outgoing .message-author-avatar').getAttribute('data-action'),'open-own-profile');
    const checkEdges=async (phone) => {
      const {left,right,overflow,rows}=await page.evaluate(()=>{
        const area=document.querySelector('.message-area'), style=getComputedStyle(area);
        const rows=[...area.querySelectorAll('.message-row')].map(row=>{
          const bubble=row.querySelector('.message-bubble').getBoundingClientRect();
          const avatar=row.querySelector('.message-author-avatar')?.getBoundingClientRect();
          return {left:bubble.left,right:bubble.right,avatarLeft:avatar?.left,avatarRight:avatar?.right,
            mine:row.classList.contains('outgoing')};
        });
        return {left:parseFloat(style.paddingLeft),right:area.clientWidth-parseFloat(style.paddingRight),
          overflow:area.scrollWidth-area.clientWidth,rows};
      });
      assert.equal(overflow,0,JSON.stringify(rows));
      for (const box of rows) {
        assert.ok(box.left>=left-1 && box.right<=right+1,JSON.stringify(box));
        if (phone) {
          assert.ok(Math.abs(box.mine ? right-box.right : box.left-left)<1,JSON.stringify(box));
        } else {
          assert.ok(Math.abs(box.left-rows[0].left)<1,JSON.stringify(rows));
          if (box.avatarLeft!==undefined) {
            assert.ok(Math.abs(box.avatarLeft-left)<1 && box.avatarRight<box.left,JSON.stringify(box));
          }
        }
      }
    };
    await checkEdges(mobile);
    const previous=await page.locator('.outgoing .message-bubble').last().elementHandle();
    await page.evaluate(()=>window.send());
    await checkEdges(mobile);
    assert.deepEqual(await ids('.message-author-avatar:visible'),mobile ? [] : ['2','pending-one']);
    await page.evaluate(()=>window.refresh());
    assert.deepEqual(await ids('.message-author-avatar:visible'),mobile ? [] : ['2','4']);
    assert.ok(await previous.evaluate(n=>n.isConnected));
    await page.evaluate(()=>window.group());
    assert.equal(await page.locator('.is-dialogue').count(),0);
    assert.deepEqual(await ids('.message-author:visible'),['1','3']);
    assert.deepEqual(await ids('.message-author-avatar:visible'),mobile ? [] : ['1','3']);
    await checkEdges(mobile);
    if (width===390) {
      await page.setViewportSize({width:915,height:412});
      await checkEdges(true);
      await page.setViewportSize({width:1024,height:700});
      await checkEdges(false);
      assert.deepEqual(await ids('.message-author-avatar:visible'),['1','3']);
    }
    await page.close();
  }
});
