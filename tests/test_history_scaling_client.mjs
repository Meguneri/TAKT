import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const window = {matchMedia: () => ({matches:true})};
for (const name of ['history','window','cache','render']) {
  vm.runInNewContext(readFileSync(new URL('../static/js/conversation-' + name + '.js', import.meta.url), 'utf8'), {window});
}
const page = (messages, fields = {}) => ({chat:{id:7}, messages, ...fields});
const row = id => ({id, mine:true, read_at:'seen', delivered_at:'received', body:'message ' + id});
const {mergeHistoryPage} = window.TaktConversationHistory({compareMessagesChronologically:(a,b)=>a.id-b.id});
function cache() {
  const conversationCache = new Map(), conversationWindows = new Map();
  return {conversationCache, conversationWindows, ...window.TaktConversationCache({
    conversationCache, conversationWindows, conversationDirty:new Set(), conversationCacheLimit:12,
    conversationRenderStart:new Map(), persistConversationSnapshot:async()=>{},
  })};
}

test('server pages share only immutable empty lists and retain gallery, reactions and sender updates', async () => {
  const {historyRequest} = window.TaktConversationHistory({});
  const raw = page([1,2,3].map(id=>({...row(id), sender:'Alice', avatar:'img-a', attachments:[], reactions:[]})));
  raw.messages[2].avatar='img-b';
  raw.messages[2].attachments.push({id:789});
  raw.messages[2].reactions.push({emoji:'+'});
  const snapshot = JSON.stringify(raw);
  const controller = new AbortController();
  const response = await historyRequest(async (url, options) => {
    assert.equal(url,'/messages');
    assert.equal(options.signal,controller.signal);
    return raw;
  })('/messages',{signal:controller.signal});
  assert.equal(JSON.stringify(response),snapshot);
  assert.equal(response.messages[0].attachments,response.messages[1].attachments);
  assert.equal(response.messages[0].reactions,response.messages[1].reactions);
  assert.ok(Object.isFrozen(response.messages[0].reactions));
});

test('older pages retain loaded gallery, cursor and unchanged receipts without cloning every row', () => {
  const {conversationCache,rememberConversation} = cache();
  const media = {id:31, url:'/attachments/31'};
  const messages = Array.from({length:10000}, (_,i)=>row(i+81));
  messages[720].attachments=[media];
  const current = page(messages,{next_before:81});
  conversationCache.set(7,current);
  const next = mergeHistoryPage(current, page(Array.from({length:80}, (_,i)=>row(i+1)), {next_before:null}));
  rememberConversation(next, {persist:false});
  assert.equal(next.messages.length,10080);
  assert.equal(next.next_before,null);
  assert.equal(next.messages[800].attachments[0],media);
  assert.equal(messages.every((message,i)=>next.messages[i+80]===message), true);
  assert.equal(conversationCache.get(7),next);
});

test('late out-of-order server responses preserve read state and leave incoming messages alone', () => {
  const {conversationCache, rememberConversation} = cache();
  conversationCache.set(7,page([row(7),row(2)],{peer_read_through:5,peer_read_at:'older'}));
  const unknown={id:9,mine:true}, peer={id:4,mine:false};
  const next=page([{id:2,mine:true,body:'edited'},unknown,peer,{id:7,mine:true},{id:3,mine:true}]);
  rememberConversation(next);
  assert.equal(next.messages[0].body,'edited');
  assert.equal(next.messages[0].read_at,'seen');
  assert.equal(next.messages[3].delivered_at,'received');
  assert.equal(next.messages[4].read_at,'older');
  assert.equal(next.messages[1],unknown);
  assert.equal(next.messages[2],peer);
});

test('latest refresh replaces only the covered range, including deletions and in-flight confirmations', () => {
  const sent = page([1, 2, 3, 4, 5, 6].map(row), {next_before:1});
  const incoming = page([row(3), {...row(5), body:'updated'}], {next_before:3});
  const ids = value => Array.from(value.messages, m=>m.id);
  const refresh = (current, latest) => mergeHistoryPage(current, latest, {refreshFrom:sent});
  const merged = refresh(sent, incoming);
  assert.deepEqual(ids(merged),[1,2,3,5]);
  assert.equal(merged.next_before,1);
  assert.equal(merged.messages[3].body,'updated');
  const concurrent = page([...sent.messages,row(7),{...row(8),provisional:true}], {next_before:1});
  assert.deepEqual(ids(refresh(concurrent,incoming)),[1,2,3,5,7]);
  assert.deepEqual(ids(refresh(concurrent,page([]))),[7]);
  assert.deepEqual(ids(refresh(sent,page([row(3),row(5)]))),[3,5]);
  assert.deepEqual(ids(refresh(sent,page([row(20)], {next_before:20}))),[20]);
  assert.deepEqual(ids(mergeHistoryPage(sent,page([row(3),row(5)]))),[1,2,3,4,5,6]);
});

test('rejoining a bounded delta to a long chat never brings a deleted message back', () => {
  const {mergeHistoryDelta} = window.TaktConversationHistory({compareMessagesChronologically:(a,b)=>a.id-b.id});
  const current = page(Array.from({length:600},(_,i)=>row(i+1)), {next_before:1});
  const delta = mergeHistoryDelta(current, page([row(599),row(601)]), 598);
  assert.equal(delta.messages.length,500);
  const merged = mergeHistoryPage(current,delta,{refreshFrom:current});
  assert.equal(merged.messages.length,600);
  assert.equal(merged.messages[0].id,1);
  assert.equal(merged.messages.at(-2).id,599);
  assert.equal(merged.messages.at(-1).id,601);
});

test('a late refresh cannot restore a confirmed deletion, its pin or a stale reply preview', () => {
  const before = page([row(1), row(2), row(3)]);
  const current = page([row(1), row(3)]);
  const stale = page([row(2), {...row(3),reply:{id:2},reply_to_id:2}, row(4)], {next_before:2,pinned_messages:[row(2)]});
  const updated = mergeHistoryPage(current,stale,{refreshFrom:before});
  assert.deepEqual(Array.from(updated.messages, m=>m.id),[1,3,4]);
  assert.equal(updated.messages[1].reply,null);
  assert.equal(updated.pinned_messages.length,0);
  assert.equal(mergeHistoryPage(page([]),page([row(1)]),{refreshFrom:page([row(1)])}).messages.length,0);
});

test('delta overlap reads only the last 21 confirmed messages and skips local previews', () => {
  const {latestConfirmedMessageId} = window.TaktConversationHistory({});
  const tail = Array.from({length:21}, (_,i)=>row(i+80));
  tail.splice(10,0,{id:304,provisional:true});
  tail.push({id:305,provisional:true});
  const messages = [{get provisional(){throw Error('visited old page');}},...tail];
  assert.equal(latestConfirmedMessageId(messages),100);
  assert.equal(latestConfirmedMessageId(messages,20),80);
  assert.equal(latestConfirmedMessageId(tail.slice(-3),20),99);
  assert.equal(latestConfirmedMessageId(tail.slice(-1),20),0);
});

test('repaint reuses unchanged input but never conceals a queued operation, failed send or server edit', () => {
  const pending = new Map(), failed = new Map(), edits = new Map();
  let passes = 0;
  const {projectMessages} = window.TaktConversationRender({
    optimisticMessagesByChat:pending,failedSendsByChat:failed,
    hasOutboxOperations:id=>edits.has(id),
    applyOutboxOperations:(message,id)=>edits.get(id)===message.id ? null : message,
    combineConversationMessages:(confirmed,local,failures)=>{
      passes++;
      return local.length||failures.length ? confirmed.concat(local,failures) : confirmed;
    },
  });
  const rows=[row(1),{...row(2),deleted:true},row(3)];
  const view=()=>projectMessages(7,rows).combinedMessages;
  const original=view();
  assert.equal(view(),original);
  assert.equal(passes,1);
  assert.deepEqual(original.map(m=>m.id),[1,3]);
  edits.set(7,1);
  assert.deepEqual(view().map(m=>m.id),[3]);
  edits.clear();
  pending.set(7,new Map([['pending',{id:4}]]));
  failed.set(7,[{id:5}]);
  assert.deepEqual(view().map(m=>m.id),[1,3,4,5]);
  pending.clear(); failed.clear();
  assert.equal(view(),original);
  const updated=[{...row(1),body:'edited'}];
  assert.equal(projectMessages(7,updated).combinedMessages,updated);
});

test('height calculations reuse off-screen ranges and respond to row resize, width and list changes', () => {
  let reads=0, height=100;
  const messages=Array.from({length:30000},(_,i)=>({id:i+1,get body(){reads++; return 'a';}}));
  const state={messages, visibleIndexes:[15000],width:320,heights:new Map()};
  const spacers=[];
  const rows=[{dataset:{messageId:'15001'},getBoundingClientRect:()=>({top:0,bottom:height-4})}];
  const area={clientWidth:320,querySelectorAll:selector=>selector==='.conversation-window-spacer'?[]:rows,insertBefore:node=>spacers.push(parseFloat(node.style.height))};
  const api=window.TaktConversationWindow({messageArea:area,conversationWindows:new Map([[7,state]]),
    make:()=>({style:{},setAttribute(){}})});
  api.syncConversationWindowSpacers(state);
  assert.deepEqual(spacers.splice(0),[15000*108,14999*108]);
  reads=0;
  api.measureConversationWindow(7);
  height=200;
  api.measureConversationWindow(7);
  state.visibleIndexes=[15001];
  api.syncConversationWindowSpacers(state);
  assert.deepEqual(spacers.splice(0),[15000*108+200,14998*108]);
  assert.ok(reads<600, 'scroll must not revisit all ' + reads + ' bodies');
  area.clientWidth=600;
  rows.length=0;
  api.measureConversationWindow(7);
  api.syncConversationWindowSpacers(state);
  assert.equal(spacers.shift(),15001*108);
  spacers.length=0;
  state.messages=[{id:1,attachment:{id:11}},...messages.slice(1)];
  api.syncConversationWindowSpacers(state);
  assert.equal(spacers[0],320+15000*108);
});

test('row spacing includes day dividers, skips nonadjacent protected rows and resets on resize', () => {
  const messages = Array.from({length:30},(_,i)=>({id:i+1}));
  const indexes = [0,1,2,3,4,15,25,28];
  const tops = [0,122,244,372,500,2400,3600,4200];
  const rows = indexes.map((i,k)=>({dataset:{messageId:String(i+1)},
    getBoundingClientRect:()=>({top:tops[k],bottom:tops[k]+84})}));
  const state = {messages,visibleIndexes:indexes,width:320,heights:new Map()};
  const area = {clientWidth:320,querySelectorAll:()=>rows};
  const api = window.TaktConversationWindow({messageArea:area,conversationWindows:new Map([[7,state]])});
  api.measureConversationWindow(7);
  assert.equal(state.typicalHeight,84);
  assert.equal(state.rowSpacing,122);
  assert.equal(state.heights.get('5'),88);
  Object.assign(state,{prependLimit:12,bufferLimit:16,prependCount:4});
  area.clientWidth=820;
  rows.length=1;
  api.measureConversationWindow(7);
  assert.equal(state.rowSpacing,0);
  assert.equal(state.prependLimit,undefined);
  assert.equal(state.bufferLimit,undefined);
  assert.equal(state.prependCount,undefined);
});

test('refreshing an unchanged history leaves mounted rows, controls and measured spacers alone', async () => {
  const {chromium} = await import('playwright-core');
  const {resolveAuditBrowser} = await import('../scripts/audit-python.mjs');
  const browser = await chromium.launch({executablePath: resolveAuditBrowser(), headless:true});
  try {
    const page = await browser.newPage();
    await page.setContent('<main style="height:400px;overflow:auto"></main>');
    for (const name of ['message-rows','conversation-window','conversation-history-controls','conversation-render']) {
      await page.addScriptTag({content:readFileSync(new URL('../static/js/'+name+'.js', import.meta.url),'utf8')});
    }
    const {geometry, ...result} = await page.evaluate(() => {
      const messageArea = document.querySelector('main');
      let following = false;
      const noop = () => {};
      const opts = {
        messageArea, messagesById:new Map(), conversationRenderStart:new Map([[7,12]]),
        conversationWindows:new Map(), conversationRenderLimit:36, conversationRenderChunkSize:18,
        getRenderedChatId:()=>7, getLastMessageId:()=>0, getNavigationEpoch:()=>1,
        make:(tag, className='', text='')=>Object.assign(document.createElement(tag),{className, textContent:text}),
        historyPageRequests:new Map(), laterHistoryPageRequests:new Map(),
        historyLoadErrors:new Set(), laterHistoryLoadErrors:new Set(),
        tr:text=>text, getLocale:()=>'ru', formatTime:()=>'11:50', iconMarkup:()=>'', extractMessageLinks:()=>[],
        messageReactions:noop, messageLinkPreview:noop, hasHotsEmoji:()=>false, firstMessageUrl:noop,
        messageAttachment:noop, messageAttachmentAlbum:noop, providerMedia:noop, canReachServer:()=>true,
        calendarDateKey:()=>1, isGeneratedAlbumBody:noop, getCurrentUser:noop, setAvatar:button=>button,
        hasOutboxOperations:noop, combineConversationMessages:rows=>rows, optimisticMessagesByChat:new Map(),
        failedSendsByChat:new Map(), followsEnd:()=>following, scrollConversationToEnd:noop, animateMessages:noop, isLoadingEarlier:noop, syncHistoryActions:noop,
        syncPinnedMessages:noop, syncConversationDateDividers:noop, captureInlineMessageDraft:noop,
        readInlineMessageDraft:noop, restoreInlineMessageDraft:noop, releaseObservedMedia:noop, retainMessageMedia:noop,
        setRenderedChatId:noop, settleRemoteTyping:noop, setLastMessageId:noop, latestConfirmedMessageId:noop,
        restoreStoredConversationViewport:noop, observeConversationGeometry:noop, syncConversationJumpBottom:noop,
        mobileLayoutPreference:{matches:true}, recordUiMetric:noop,
      };
      const {renderMessages} = window.TaktConversationRender({...opts, ...window.TaktMessageRows(opts),
        ...window.TaktConversationWindow(opts), ...window.TaktConversationHistoryControls(opts)});
      const messages = Array.from({length:90},(_,i)=>({id:i+1, mine:true, sender_id:1, chat_id:7,
        body:'Message '+i, created_at:'2026-10-01T11:50:00Z'}));
      const refresh = () => renderMessages({chat:{id:7,kind:'direct'}, messages:structuredClone(messages), next_after:91}, true);
      refresh();
      const top = messageArea.querySelector('.is-top'), bottom = messageArea.querySelector('.is-bottom');
      const observer = new MutationObserver(()=>{});
      observer.observe(messageArea, {attributes:true, subtree:true, childList:true, characterData:true});
      // A newly mounted confirmed row already has its actions and receipt.
      // The first scroll must not walk that subtree again for an identical reply.
      const fresh = messageArea.querySelector('[data-message-id="26"]');
      let receiptQueries = 0;
      fresh.querySelector = function(selector) {
        if (selector === '.message-receipt') receiptQueries++;
        return Element.prototype.querySelector.call(this, selector);
      };
      opts.messagesById.clear();
      refresh();
      delete fresh.querySelector;
      if (receiptQueries || !opts.messagesById.has('26')) throw Error('Unchanged row was patched or lost');
      const writes = observer.takeRecords().map(m=>m.attributeName || m.target.className);
      observer.disconnect();
      const stable = top === messageArea.querySelector('.is-top') && bottom === messageArea.querySelector('.is-bottom')
        && messageArea.firstElementChild.classList.contains('earlier-messages') && top.nextElementSibling.dataset.messageId==='13';
      const target = messageArea.querySelector('[data-message-id="26"]');
      const geometry = [];
      document.body.classList.add('chat-panel');
      for (const [font,scale] of [[16,0.985],[28,1]]) {
        document.body.style.transform = 'scale('+scale+')';
        messageArea.style.fontSize = font+'px';
        const offset = () => target.getBoundingClientRect().top-messageArea.getBoundingClientRect().top;
        messageArea.scrollTop += offset()/scale + 7;
        const before = offset();
        let reads = 0;
        const rows = messageArea.querySelectorAll('.message-row');
        for (const row of rows) row.getBoundingClientRect = () => {
          reads++;
          return Element.prototype.getBoundingClientRect.call(row);
        };
        refresh();
        for (const row of rows) delete row.getBoundingClientRect;
        geometry.push({count:rows.length,reads,delta:Math.abs(offset()-before)});
      }
      document.body.classList.remove('chat-panel');
      document.body.style.transform = messageArea.style.fontSize = '';
      messages[25].read_at='now';
      messages[27].body='Edited';
      refresh();
      const receipt = target.querySelector('.message-receipt').dataset.status;
      const edited = messageArea.querySelector('[data-message-id="28"] .message-body').textContent;
      opts.conversationRenderStart.set(7,54);
      refresh();
      const atEnd = !messageArea.querySelector('.is-bottom') && messageArea.querySelector('.is-top').nextElementSibling.dataset.messageId==='55';
      // A tall viewport at the live edge already has 36 short rows mounted.
      // A receipt update or a new message must not collapse it to 18 rows.
      messageArea.style.height = '1030px';
      const style = document.createElement('style');
      style.textContent = '.message-row { height: 42px; overflow:hidden }';
      document.head.append(style);
      messageArea.scrollTop = messageArea.scrollHeight;
      const upper = messageArea.querySelector('[data-message-id="70"]');
      const y = upper.getBoundingClientRect().top;
      following = true;
      messages[89].read_at = 'now';
      refresh();
      const liveStable = y > messageArea.getBoundingClientRect().top && upper.isConnected && upper.getBoundingClientRect().top === y;
      messages.push({...messages.at(-1), id:91, body:'Short'});
      refresh();
      const liveAppend = upper.isConnected && !!messageArea.querySelector('[data-message-id="91"]')
        && messageArea.querySelectorAll('.message-row').length === 36;
      renderMessages({chat:{id:7,kind:'direct'}, messages:structuredClone(messages)}, false, true);
      messageArea.scrollTop = messageArea.scrollHeight;
      const fullHeight = messageArea.querySelector('.message-row').getBoundingClientRect().top
        <= messageArea.getBoundingClientRect().top;
      following = false;
      messages.pop();
      style.remove();
      messageArea.style.height = '400px';
      opts.conversationRenderStart.set(7,0);
      refresh();
      const atStart = !messageArea.querySelector('.is-top') && messageArea.querySelector('.is-bottom').nextElementSibling.classList.contains('later-messages');
      // At the end of a compact chat the viewport may only need 18 rows.
      // One more incoming message must not be hidden inside a new spacer.
      following = true;
      opts.conversationWindows.get(7).bufferLimit = 18;
      opts.conversationRenderStart.set(7,72);
      refresh();
      messages.push({...messages.at(-1),id:91,body:'New arrival'});
      refresh();
      const newest = messageArea.querySelector('[data-message-id="91"] .message-body')?.textContent;
      delete opts.conversationWindows.get(7).bufferLimit;
      renderMessages({chat:{id:7,kind:'direct'}, messages:messages.slice(-1)}, true);
      refresh();
      const initialPage = [...messageArea.querySelectorAll('.message-row')].map(row=>row.dataset.messageId);
      return {geometry,writes:writes.length, stable, receipt, edited, atStart, atEnd, liveStable, liveAppend, fullHeight, newest,initialPage};
    });
    for (const {count,reads,delta} of geometry) {
      assert.equal(reads,count+1,'Measure each row once and only re-read the anchor after reconciliation');
      assert.ok(delta<=1,'The same message should remain at its reading position');
    }
    assert.deepEqual(result, {writes:0,stable:true,receipt:'read',edited:'Edited',atStart:true,atEnd:true,liveStable:true,liveAppend:true,fullHeight:true,newest:'New arrival',
      initialPage:Array.from({length:18},(_,i)=>String(i+74))});
  } finally { await browser.close(); }
});
