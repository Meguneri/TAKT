import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const read = name => readFileSync(new URL('../static/'+name, import.meta.url), 'utf8');
test('dialogues keep portraits on the first message of each run, with one accessible jump per quote', async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(()=>browser.close());
  for (const width of [320,390,820,821,1280,1920]) {
    const mobile=width<=820;
    const page = await browser.newPage({viewport:{width,height:850}, hasTouch:mobile, reducedMotion:'reduce'});
    await page.route('https://chat.invalid/', route=>route.fulfill({contentType:'text/html',body:
      '<!doctype html><html data-theme="dark" data-theme-variant="aurora"><style>'+read('css/messenger.css')+
      '.message-area{position:fixed;inset:0}</style><main class="message-area"></main></html>'}));
    await page.goto('https://chat.invalid/');
    for (const name of ['avatars','message-rows','conversation-dates','conversation-render','outbox-messages']) {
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
        compactMediaPreview:noop,compactMessagePreviewText:m=>m.body,replyLinkPresentation:noop,
        appendHotsText:(node,text)=>node.append(text),
        messageAttachment:noop,messageAttachmentAlbum:noop,providerMedia:noop,canReachServer:()=>true,
        calendarDateKey:s=>new Date(s).toISOString().slice(0,10),formatConversationDate:d=>d.toISOString(),isGeneratedAlbumBody:noop,conversationDirty:new Set(),
        setAvatar:TaktAvatars({app:area,isAvatarImage:()=>false,avatarUserId:()=>0}).setAvatar,
        hasOutboxOperations:noop,combineConversationMessages:m=>m,optimisticMessagesByChat:new Map(),
        failedSendsByChat:new Map(),followsEnd:()=>true,scrollConversationToEnd:noop,animateMessages:noop,
        isLoadingEarlier:noop,syncHistoryActions:noop,syncPinnedMessages:noop,dateScrollIndicator:document.createElement("time"),
        captureInlineMessageDraft:noop,readInlineMessageDraft:noop,restoreInlineMessageDraft:noop,
        releaseObservedMedia:noop,retainMessageMedia:noop,setRenderedChatId:noop,settleRemoteTyping:noop,
        setLastMessageId:noop,latestConfirmedMessageId:noop,restoreStoredConversationViewport:noop,
        observeConversationGeometry:noop,syncConversationJumpBottom:noop,mobileLayoutPreference:{matches:true},
        recordUiMetric:noop,measureConversationWindow:noop,syncEarlierMessagesControl:noop,
        syncLaterMessagesControl:noop,syncConversationWindowSpacers:noop,
      };
      Object.assign(opts,TaktMessageRows(opts),TaktConversationDates(opts));
      const {renderMessages}=TaktConversationRender(opts);
      const entries=[2,2,1,1].map((sender_id,i)=>({id:i+1,chat_id:7,sender_id,mine:sender_id===1,
        sender:'🌾 Алиса 🌱',avatar:sender_id===2?'🌾':'М',body:'Привет',kind:'text',created_at:'2026-12-01T12:00:00Z'}));
      entries[2].reply={id:1,sender:entries[0].sender,body:entries[0].body};
      window.refresh=(m=entries)=>renderMessages({chat:{id:7,kind:'direct'},messages:m});
      window.send=()=>TaktOutboxMessages(opts).renderOutboxItem({chatId:7,body:'Ещё',clientId:'one',createdAt:'2026-12-01T12:01:00Z'});
      window.confirmSend=()=>window.refresh([...entries,
        {...entries[3],id:5,client_id:'one',body:'Ещё',created_at:'2026-12-01T12:01:00Z'},
        {...entries[3],id:6,body:'После паузы',created_at:'2026-12-01T12:07:00Z'}]);
      window.dropFirst=()=>window.refresh(entries.slice(1));
      window.group=()=>renderMessages({chat:{id:7,kind:'group'},messages:entries},false,true);
      window.fragment=()=>renderMessages({chat:{id:7,kind:'group'},messages:[...entries,
        {...entries[3],id:5,reply:{id:1,sender:entries[0].sender,quote:'рив',body:'Привет'}},
        {...entries[3],id:6,reply:{id:100,sender:'Роман Лисов',body:'Встреча'}},
      ]},false,true);
      window.refresh();
    });
    const ids = selector=>page.locator(selector).evaluateAll(nodes=>nodes.map(n=>n.closest('article').dataset.messageId));
    assert.equal(await page.locator('.is-dialogue .message-author').count(),0);
    assert.equal(await page.locator('.message-quote-author').innerText(),'🌾 Алиса 🌱');
    const quote = page.locator('.message-quote');
    assert.equal(await quote.getAttribute('title'),null);
    assert.equal(await quote.locator('[title]').count(),0);
    assert.match(await quote.getAttribute('aria-label'),/Перейти к исходному сообщению.*🌾 Алиса 🌱: Привет/);
    assert.equal(await page.locator('.message-quote-wrap button').count(),1);
    assert.equal(await page.locator('.message-quote').getAttribute('data-action'),'jump-reply');
    assert.equal(await page.locator('.message-quote').getAttribute('data-reply-id'),'1');
    assert.ok(await quote.locator('.message-quote-author').evaluate(e=>e.offsetWidth>40 && !e.closest('[hidden]')));
    assert.equal(await quote.locator('.message-quote-avatar').textContent(),'А');
    assert.equal(await quote.locator('.message-quote-avatar').getAttribute('data-avatar-expected-user-id'),'2');
    assert.ok(await quote.evaluate(el=>{
      const name=el.querySelector('.message-quote-author').getBoundingClientRect();
      const text=el.querySelector('.message-quote-text').getBoundingClientRect();
      return text.top>=name.bottom-1 && el.clientWidth>=el.scrollWidth-1;
    }));
    assert.deepEqual(await page.locator('.is-dialogue.has-identity').evaluateAll(rows=>rows.map(r=>r.getAttribute('aria-label'))),['🌾 Алиса 🌱','Вы']);
    const expectPortraits=async (...messages)=>{
      assert.deepEqual(await ids('.message-author-avatar'),messages);
      assert.deepEqual(await ids('.message-author-avatar:visible'),mobile ? [] : messages);
    };
    await expectPortraits('1','3');
    assert.deepEqual(await page.locator('.message-author-avatar').allTextContents(),['А','М']);
    assert.equal(await page.locator('.incoming .message-author-avatar').getAttribute('data-profile-message-id'),'1');
    assert.equal(await page.locator('.outgoing .message-author-avatar').getAttribute('data-action'),'open-own-profile');
    const checkEdges=async (phone) => {
      const {left,right,overflow,rows}=await page.evaluate(()=>{
        const area=document.querySelector('.message-area'), style=getComputedStyle(area);
        const rows=[...area.querySelectorAll('.message-row')].map(row=>{
          const bubble=row.querySelector('.message-bubble').getBoundingClientRect();
          const avatar=row.querySelector('.message-author-avatar')?.getBoundingClientRect();
          return {left:bubble.left,right:bubble.right,avatarLeft:avatar?.left,avatarRight:avatar?.right,
            dialogue:row.classList.contains('is-dialogue'),top:bubble.top,avatarTop:avatar?.top,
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
            if (box.dialogue) assert.ok(Math.abs(box.avatarTop-box.top)<1,JSON.stringify(box));
          }
        }
      }
    };
    await checkEdges(mobile);
    const previous=await page.locator('.outgoing .message-bubble').last().elementHandle();
    const ownPortrait=await page.locator('.outgoing .message-author-avatar').elementHandle();
    const divider = await page.locator('.date-divider').elementHandle();
    await page.evaluate(()=>window.send());
    assert.equal(await page.locator('.date-divider').count(),1);
    assert.ok(await divider.evaluate(d=>d.isConnected));
    await checkEdges(mobile);
    assert.equal(await page.locator('.is-dialogue .message-author').count(),0);
    await expectPortraits('1','3');
    await page.evaluate(()=>window.confirmSend());
    await expectPortraits('1','3','6');
    assert.ok(await ownPortrait.evaluate(n=>n.isConnected));
    await page.evaluate(()=>window.dropFirst());
    await expectPortraits('2','3');
    await page.evaluate(()=>window.refresh());
    await expectPortraits('1','3');
    assert.ok(await previous.evaluate(n=>n.isConnected));
    await page.evaluate(()=>window.group());
    assert.equal(await page.locator('.is-dialogue').count(),0);
    assert.ok(await page.locator('.message-quote-author').evaluate(e=>e.offsetWidth>1));
    assert.deepEqual(await ids('.message-author:visible'),['1','3']);
    assert.deepEqual(await ids('.message-author-avatar:visible'),mobile ? [] : ['1','3']);
    await checkEdges(mobile);
    const nameInReply=page.locator('[data-message-id="3"] .message-bubble > .message-quote-wrap + .message-author');
    assert.equal(await nameInReply.textContent(),'Вы');
    await page.evaluate(()=>window.fragment());
    const fragment=page.locator('[data-message-id="5"]');
    assert.equal(await fragment.locator('.message-quote-text').textContent(),'рив');
    assert.equal(await fragment.locator('.message-quote-wrap button').count(),1);
    assert.equal(await fragment.locator('.message-quote-wrap [aria-expanded]').count(),0);
    assert.equal(await fragment.locator('.message-author').textContent(),'Вы');
    const old=page.locator('[data-message-id="6"] .message-quote-avatar');
    assert.equal(await old.textContent(),'РЛ');
    assert.equal(await old.getAttribute('data-avatar-expected-user-id'),null);
    await checkEdges(mobile);
    await page.evaluate(()=>window.group());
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
