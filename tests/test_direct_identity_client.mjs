import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const read = name => readFileSync(new URL('../static/'+name, import.meta.url), 'utf8');
test('dialogues identify both sides once per run and move the portrait without replacing earlier content', async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(()=>browser.close());
  for (const width of [320,390,1280]) {
    const page = await browser.newPage({viewport:{width,height:850}, hasTouch:width<800, reducedMotion:'reduce'});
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
      window.refresh();
    });
    const ids = selector=>page.locator(selector).evaluateAll(nodes=>nodes.map(n=>n.closest('article').dataset.messageId));
    assert.deepEqual(await ids('.message-author:visible'),['1','3']);
    assert.deepEqual(await ids('.message-author-avatar:visible'),['2','4']);
    assert.deepEqual(await page.locator('.message-author-avatar').allTextContents(),['А','М']);
    assert.equal(await page.locator('.incoming .message-author-avatar').getAttribute('data-profile-message-id'),'2');
    assert.equal(await page.locator('.outgoing .message-author-avatar').getAttribute('data-action'),'open-own-profile');
    const boxes=await page.locator('.message-bubble').evaluateAll(nodes=>nodes.map(n=>n.getBoundingClientRect().toJSON()));
    assert.ok(Math.abs(boxes[0].left-boxes[1].left)<1 && Math.abs(boxes[2].right-boxes[3].right)<1);
    assert.ok(boxes[0].left<boxes[2].left && boxes[3].right<=width && boxes[0].left>=0, JSON.stringify(boxes));
    const section=await page.locator('.is-dialogue').first().boundingBox();
    const available=await page.locator('.message-area').evaluate(el=>el.clientWidth);
    assert.ok(Math.abs(section.x+section.width/2-available/2)<1,JSON.stringify(section));
    const previous=await page.locator('.outgoing .message-bubble').last().elementHandle();
    await page.evaluate(()=>window.send());
    assert.deepEqual(await ids('.message-author-avatar:visible'),['2','pending-one']);
    await page.evaluate(()=>window.refresh());
    assert.deepEqual(await ids('.message-author-avatar:visible'),['2','4']);
    assert.ok(await previous.evaluate(n=>n.isConnected));
    await page.close();
  }
});
