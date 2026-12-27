import { conversationLifecycleSection } from './helpers/conversation-lifecycle-context.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const source=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');
const historySource = readFileSync(new URL('../static/js/conversation-history.js', import.meta.url), 'utf8');
const paginationSource = readFileSync(new URL('../static/js/conversation-pagination.js', import.meta.url), 'utf8');
const cacheSource = readFileSync(new URL('../static/js/conversation-cache.js', import.meta.url), 'utf8');
const section=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));

test('a recent page never leaves an invisible gap behind an older cached page',()=>{
  const context=vm.createContext({compareMessagesChronologically:(left,right)=>left.id-right.id,Map,Number});
  vm.runInContext(historySource.slice(historySource.indexOf('  const hasOrderedServerIds ='), historySource.indexOf('  const mergeLatestChatSummary ='))+'globalThis.merge=mergeHistoryPage;',context);
  const page=(ids,next_before)=>({chat:{id:1},messages:ids.map(id=>({id})),next_before,focus_message_id:0});
  const old=page([1,2,3],1),recent=page([100,101,102],100);
  assert.deepEqual(Array.from(context.merge(old,recent).messages,message=>message.id),[100,101,102]);
  assert.equal(context.merge(old,recent).next_before,100);
  const overlapping=context.merge(page([98,99,100],98),recent);
  assert.deepEqual(Array.from(overlapping.messages,message=>message.id),[98,99,100,101,102]);
  assert.equal(overlapping.next_before,98);
  const older=context.merge(recent,page([97,98,99],97));
  assert.deepEqual(Array.from(older.messages,message=>message.id),[97,98,99,100,101,102]);
  assert.equal(older.next_before,97);
  const withPreview={...old,messages:[...old.messages,{id:200,provisional:true}]};
  assert.deepEqual(Array.from(context.merge(withPreview,recent).messages,message=>message.id),[100,101,102]);
});

test('open, warm and older-history reads request bounded message pages',()=>{
  const open=conversationLifecycleSection('  const openChat =', '  return { syncActiveConversationCard');
  assert.match(open,/const requestBase = `\/api\/chats\/\$\{chatId\}\/messages\$\{markRead \? '\?read=1' : '\?peek=1'\}`/);
  assert.match(open,/requestStartupJson\(`\$\{requestBase\}&limit=80/);
  assert.match(open,/requestStartupJson\(`\$\{requestBase\}&after=\$\{deltaStartId\}&limit=80&complete=1/);
  assert.match(cacheSource.slice(cacheSource.indexOf('  const warmConversation ='), cacheSource.indexOf('  const warmConversationCache =')),/messages\?peek=1&limit=80/);
  assert.match(paginationSource.slice(paginationSource.indexOf('  const loadEarlierHistory ='), paginationSource.lastIndexOf('\n  return {')),/messages\?peek=1&before=\$\{initial\.next_before\}&limit=80/);
});

test('an overnight delta joins cached history only if it reaches the newest messages',()=>{
  const context=vm.createContext({compareMessagesChronologically:(left,right)=>left.id-right.id,Map,Number});
  vm.runInContext(historySource.slice(historySource.indexOf('  const hasOrderedServerIds ='), historySource.indexOf('  const mergeLatestChatSummary ='))+'globalThis.merge=mergeHistoryDelta;',context);
  const old={chat:{id:1},messages:[{id:1},{id:2},{id:100,provisional:true}],next_before:1,focus_message_id:0};
  const complete={chat:{id:1,last_message_id:100},messages:[{id:3},{id:100}],next_after:null};
  const merged=context.merge(old,complete,2);
  assert.deepEqual(Array.from(merged.messages,message=>message.id),[1,2,3,100]);
  assert.equal(merged.next_before,1);
  assert.equal(context.merge(old,{...complete,next_after:3},2),null);
  const refreshed=context.merge({...old,messages:[{id:1},{id:2,body:'deleted on PC'},{id:3,body:'old edit'}]},
    {...complete,messages:[{id:3,body:'new edit'},{id:100}]},1);
  assert.deepEqual(Array.from(refreshed.messages,message=>message.id),[1,3,100]);
  assert.equal(refreshed.messages[1].body,'new edit');
});

test('cached and fetched history use the current measured prepend count without shrinking the server page',async()=>{
  const window={requestAnimationFrame:task=>task()};
  vm.runInNewContext(paginationSource,{window});
  vm.runInNewContext(readFileSync(new URL('../static/js/conversation-history-controls.js',import.meta.url),'utf8'),{window});
  const rows=Array.from({length:80},(_,i)=>({id:i+1}));
  const cached={messages:[{id:81}],next_before:81};
  const starts=new Map([[7,0]]),cache=new Map([[7,cached]]);
  const drawn=[],restored=[];
  let request,resolve,batch=18;
  const getPrependCount=()=>batch;
  const options={
    getChatId:()=>7,getActiveChatId:()=>7,getNavigationEpoch:()=>9,
    historyPageRequests:new Map(),historyLoadErrors:new Set(),conversationCache:cache,
    conversationRenderStart:starts,conversationRenderChunkSize:18,getPrependCount,
    syncEarlierMessagesControl(){},setLoadingEarlier(){},isLoadingEarlier:()=>false,
    requestStartupJson:url=>new Promise(done=>{request=url;resolve=done;}),
    mergeHistoryPage:(current,incoming)=>({messages:[...incoming.messages,...current.messages]}),
    captureReadingAnchor:()=>81,restoreReadingAnchor:id=>restored.push(id),releaseConversationEnd(){},
    rememberConversation:value=>cache.set(7,value),renderMessages:value=>drawn.push([value.messages.length,starts.get(7)]),
    messageArea:{scrollHeight:45000,scrollTop:25},
  };
  const {loadEarlierHistory}=window.TaktConversationPagination(options);
  const pending=loadEarlierHistory(7,getPrependCount);
  assert.match(request,/before=81&limit=80$/);
  batch=4;
  resolve({messages:rows});
  await pending;
  window.TaktConversationHistoryControls(options).revealEarlierMessages();
  assert.deepEqual(drawn,[[81,76],[81,72]]);
  assert.deepEqual(restored,[81,81]);
  cache.set(7,cached);
  starts.set(7,0);
  const late=loadEarlierHistory(7,getPrependCount);
  options.messageArea.scrollTop=900;
  resolve({messages:rows});
  await late;
  assert.deepEqual(drawn.at(-1),[81,80]);
});

test('one fling to the top waits for the mounted rows, cancels after moving away and respects retry controls',()=>{
  const frames=[],requests=[];
  const noop=()=>{};
  const window={requestAnimationFrame:task=>frames.push(task),clearTimeout:noop,setTimeout:noop};
  vm.runInNewContext(readFileSync(new URL('../static/js/conversation-history-controls.js',import.meta.url),'utf8'),{window});
  let busy=true,scroll;
  const control={dataset:{}};
  const area={scrollHeight:10000,scrollTop:60,clientHeight:620,querySelector:()=>control,
    addEventListener:(_name,task)=>{scroll=task;}};
  const api=window.TaktConversationHistoryControls({
    getChatId:()=>7,getNavigationEpoch:()=>1,isLoadingEarlier:()=>busy,followsEnd:()=>false,
    messageArea:area,dateScrollIndicator:{},conversationCache:new Map([[7,{}]]),
    conversationRenderStart:new Map([[7,0]]),loadEarlierHistory:id=>requests.push(id),
    scheduleConversationWindow:noop,syncConversationScrollIntent:noop,scheduleConversationViewportCapture:noop,
    syncConversationJumpBottom:noop,syncConversationDateIndicator:noop,
  });
  api.bindHistoryScroll();
  const frame=()=>frames.splice(0).forEach(task=>task());
  scroll();scroll();frame();frame();
  assert.deepEqual(requests,[]);
  busy=false;frame();frame();
  assert.deepEqual(requests,[7]);
  busy=true;scroll();frame();
  area.scrollTop=400;busy=false;frame();
  assert.deepEqual(requests,[7]);
  area.scrollTop=60;busy=true;scroll();frame();
  control.dataset.loadFailed='true';busy=false;frame();
  assert.deepEqual(requests,[7]);
  assert.equal(frames.length,0);
});

test('background warming does not compete with an active history request',()=>{
  const warm=cacheSource.slice(cacheSource.indexOf('  const warmConversationCache ='), cacheSource.indexOf('  const scheduleConversationWarm ='));
  assert.match(warm,/if \(getForegroundRequests\(\) > 0\) return/);
  assert.match(warm,/for \(const chatId of candidates\)/);
  assert.match(conversationLifecycleSection('  const openChat =', '  return { syncActiveConversationCard'),/suspendConversationWarm\(\)/);
});

test('a cancelled warm request cannot commit if its response still arrives', async () => {
  let scheduled, resolveRequest, signal;
  const window = {
    matchMedia: () => ({matches: false}),
    setTimeout(callback) { scheduled = callback; return 1; },
    clearTimeout() {},
  };
  vm.runInNewContext(cacheSource, {window, AbortController, navigator: {}, document: {hidden: true}});
  const state = {current_user: {id: 7}, chats: [{id: 2}]};
  const conversationCache = new Map();
  const {scheduleConversationWarm, suspendConversationWarm} = window.TaktConversationCache({
    getState: () => state, getActiveChatId: () => 1, getForegroundRequests: () => 0,
    conversationCache, conversationCacheLimit: 12, conversationDirty: new Set(), mobileLayoutPreference: {matches: false},
    requestJson: (_url, options) => new Promise(resolve => { resolveRequest = resolve; signal = options.signal; }),
    mergeHistoryPage: (_current, payload) => payload, mergePendingMessagePreviews: (_current, payload) => payload,
    persistConversationSnapshot() { assert.fail('Cancelled data must never be persisted'); },
  });
  scheduleConversationWarm();
  scheduled();
  suspendConversationWarm();
  assert.equal(signal.aborted, true);
  resolveRequest({chat: {id: 2}, messages: [{id: 10}]});
  await new Promise(setImmediate);
  assert.equal(conversationCache.size, 0);
});

test('ordered history pages replace overlapping messages without sorting and older snapshots retain canonical order', () => {
  const window = {};
  vm.runInNewContext(historySource, { window });
  let comparisons = 0;
  const { mergeHistoryPage } = window.TaktConversationHistory({
    compareMessagesChronologically: (a, b) => {
      comparisons++;
      return (a.sort_id || Number(a.id)) - (b.sort_id || Number(b.id));
    },
  });
  const page = messages => ({ chat: { id: 1 }, messages, next_before: messages[0]?.id });
  const current = page(Array.from({ length: 500 }, (_, index) => ({ id: index + 100, body: 'cached' })));
  const received = page(Array.from({ length: 80 }, (_, index) => ({ id: index + 575, body: 'fetched' })));
  const merged = mergeHistoryPage(current, received);
  assert.equal(merged.messages.length, 555);
  assert.equal(merged.messages[474], current.messages[474]);
  assert.equal(merged.messages[475], received.messages[0]);
  assert.equal(merged.messages.at(-1), received.messages.at(-1));
  assert.equal(merged.next_before, 100);
  assert.equal(comparisons, 0);
  const legacy = page([{ id: '5', body: 'old' }, { id: 8, sort_id: 3 }, { id: 2 }]);
  const replacement = { id: 5, body: 'edited' };
  const normalized = mergeHistoryPage(legacy, page([replacement, { id: 6 }]));
  assert.deepEqual(Array.from(normalized.messages, message => Number(message.id)), [2, 8, 5, 6]);
  assert.equal(normalized.messages[2], replacement);
  assert.ok(comparisons > 0);
});

test('typing pauses a whole background warm batch and resumes on idle',async()=>{
  let input, timer, now=5000, finish;
  const calls=[];
  const window={matchMedia:()=>({matches:false}),clearTimeout(){},setTimeout(fn){timer=fn;return 1;}};
  vm.runInNewContext(cacheSource,{window,navigator:{},AbortController,document:{hidden:true},Date:{now:()=>now}});
  const cache=window.TaktConversationCache({
    chatPanel:{addEventListener(type,fn){if(type==='input')input=fn;}},
    getState:()=>({current_user:{id:5},chats:[{id:2},{id:3}]}),
    getActiveChatId:()=>1,getForegroundRequests:()=>0,mobileLayoutPreference:{matches:false},
    conversationCache:new Map(),conversationCacheLimit:12,conversationDirty:new Set(),
    requestJson:url=>new Promise(resolve=>{calls.push(url);finish=resolve;})
  });
  cache.scheduleConversationWarm();timer();
  input({target:{matches:()=>true}});
  finish(null);await new Promise(setImmediate);
  assert.equal(calls.length,1);
  timer();assert.equal(calls.length,1);
  now+=5000;timer();assert.equal(calls.length,2);
});

test('reading offset stays in scroll coordinates while the mobile panel scales and spacers shrink',()=>{
  let scale=.992, top=6808, position=6778;
  const panel={};
  const row={dataset:{messageId:'96'},getBoundingClientRect:()=>({top:80+(position-top)*scale,bottom:80+(position+75-top)*scale})};
  const area={get scrollTop(){return top;},set scrollTop(value){top=value;},closest:()=>panel,
    getBoundingClientRect:()=>({top:80,bottom:880}),querySelectorAll:()=>[row],querySelector:()=>row};
  const window={};
  vm.runInNewContext(readFileSync(new URL('../static/js/conversation-window.js',import.meta.url),'utf8'),{
    window, CSS:{escape:String}, getComputedStyle:()=>({transform:'matrix('+scale+',0,0,'+scale+',0,0)'}),
    DOMMatrixReadOnly:class {constructor(){this.m22=scale;}}
  });
  const api=window.TaktConversationWindow({messageArea:area});
  const anchor=api.captureReadingAnchor();
  position-=850;scale=.995;
  api.restoreReadingAnchor(anchor,top);
  assert.ok(Math.abs(top-5958)<.001);
  scale=1;
  assert.ok(Math.abs(row.getBoundingClientRect().top-50)<.001);
});

test('unchanged pins leave the bar and focused list intact and removing the final pin clears both', () => {
  const window = {};
  vm.runInNewContext(readFileSync(new URL('../static/js/pinned-messages.js',import.meta.url),'utf8'), {window});
  let pins = [], writes = 0;
  const tracked = value => new Proxy(value, {
    set(target,key,next) { ++writes; target[key] = next; return true; },
    deleteProperty(target,key) { ++writes; return delete target[key]; },
  });
  const button = {getAttribute() { return this.label; }, setAttribute(name,value) { ++writes; this.label = value; }};
  const bar = tracked({hidden:true, dataset:tracked({}), querySelector:()=>button});
  const copy = tracked({textContent:''}), count = tracked({textContent:''});
  const list = {
    children:[], get childElementCount() { return this.children.length; },
    replaceChildren(...items) { ++writes; this.children = items; },
  };
  const dialog = {open:false, close() { this.open = false; }};
  const elements = {'[data-pinned-message-copy]':copy,'[data-pinned-message-count]':count,'[data-pinned-list-items]':list};
  const {syncPinnedMessages:sync,renderPinnedList} = window.TaktPinnedMessages({
    app:{querySelector:name=>elements[name]}, pinnedMessageBar:bar, pinnedListDialog:dialog,
    pinnedMessageIds:new Set(), getPinnedMessages:()=>pins, setPinnedMessages:next=>{pins=next;},
    make:(tag,css,textContent)=>({textContent,dataset:{},append(first,last){this.firstElementChild=first;this.lastElementChild=last;}}),
    compactMessagePreviewText:m=>m.body, formatTime:v=>v, tr:v=>v,
  });
  sync([]);
  assert.equal(writes,0);
  const first = {id:8,body:'Plans'}, second = {id:6,body:'Draft'};
  sync([first,second]);
  dialog.open=true;
  renderPinnedList();
  assert.equal(count.textContent,'· 2');
  const focused = list.children[1];
  writes=0;
  sync([{...first},{...second,read:true}]);
  assert.equal(writes,0);
  assert.equal(list.children[1],focused);
  assert.equal(pins[1].read,true);
  sync([{...first,body:'Revised'},second]);
  assert.equal(copy.textContent,'Revised');
  assert.equal(list.children[0].firstElementChild.textContent,'Revised');
  sync([{...first,deleted:true}]);
  assert.equal(dialog.open,false);
  assert.equal(list.childElementCount,0);
  assert.equal(bar.hidden,true);
  assert.equal(bar.dataset.messageId,undefined);
  assert.equal(copy.textContent+count.textContent,'');
});
