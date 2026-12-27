import { messengerAssemblySource } from './helpers/messenger-assembly.mjs';
import { initNotificationIndicators, clientStateSource, workflowSection, workflowStateBindings } from './helpers/client-workflows.mjs';
import { initRealtimeMessages } from './helpers/realtime-context.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=messengerAssemblySource;
const cacheSource = readFileSync(new URL('../static/js/conversation-cache.js', import.meta.url), 'utf8');
const listSource=readFileSync(new URL('../static/js/conversation-list.js',import.meta.url),'utf8');
const cardsSource = readFileSync(new URL('../static/js/conversation-cards.js', import.meta.url), 'utf8');
const localPresenceSource = readFileSync(new URL('../static/js/local-presence.js', import.meta.url), 'utf8');
const readActivitySource = readFileSync(new URL('../static/js/read-activity.js', import.meta.url), 'utf8');
const presenceSource = readFileSync(new URL('../static/js/conversation-presence.js', import.meta.url), 'utf8');
const section=(start,end,code=source)=>code.slice(code.indexOf(start),code.indexOf(end,code.indexOf(start)));

const readHarnessSource = readActivitySource + `
 const { confirmReadWhileComposing, preserveAcknowledgedReads } = window.TaktReadActivity({
  getState: () => serverState, getChatId: () => activeChatId, getRenderedChatId: () => renderedChatId,
  getStateRequestSequence: () => stateRequestSequence, conversationCanMarkRead, manuallyUnreadChats,
  messagesById, list, requestJson, closeReadInboxItems, syncActiveConversationCard,
  syncAppBadge, syncTabNotification, clearNativeReadNotifications,
 });`;

function receiptRace() {
 const cache=new Map();
 const context=vm.createContext({conversationCache:cache,conversationCacheLimit:20,conversationWindows:new Map(),conversationRenderStart:new Map(),conversationDirty:new Set(),
  messagesById:new Map(),serverState:{current_user:{id:1},chats:[{id:1,kind:'direct'}]},
  messageArea:{querySelector:()=>null},syncMessageRowState(){},discardConversationView(){},persistConversationSnapshot:async()=>{}});
 vm.runInContext(cacheSource.slice(cacheSource.indexOf('  const rememberConversation ='), cacheSource.indexOf('  const warmConversation ='))+
  initRealtimeMessages+'globalThis.receipts={apply:applyRealtimeReceipt,remember:rememberConversation};',context);
 return {cache,context,...context.receipts};
}

test('an immediate peer read arriving before the send response opens its first confirmed envelope',()=>{
 const {cache,apply,remember}=receiptRace();
 const read_at='2026-11-07T17:00:01Z';
 apply({kind:'read',chat_id:1,payload:{user_id:2,last_read_message_id:11,read_at}});
 const response={chat:{id:1},messages:[{id:11,chat_id:1,mine:true,read_at:null},{id:12,chat_id:1,mine:true,read_at:null},{id:10,chat_id:1,mine:false,read_at:null}]};
 remember(response,{persist:false});
 assert.equal(response.messages[0].read_at,read_at,'the very payload rendered by the send callback must already be read');
 assert.equal(cache.get(1).messages[0].read_at,read_at);
 assert.equal(response.messages[1].read_at,null,'later sends remain unread');
 assert.equal(response.messages[2].read_at,null,'incoming messages are not marked read by a peer receipt');
});

test('stale send/history payloads cannot close read envelopes, or leak reading into another chat',()=>{
 const {apply,remember}=receiptRace();
 const read_at='2026-11-07T17:00:01Z';
 remember({chat:{id:1},messages:[{id:11,mine:true,read_at}]},{persist:false});
 const stale={chat:{id:1},messages:[{id:11,mine:true,read_at:null}]};
 remember(stale,{persist:false});
 assert.equal(stale.messages[0].read_at,read_at,'preserve the receipt in both cache and the caller render payload');
 apply({kind:'read',chat_id:2,payload:{user_id:1,last_read_message_id:22,read_at}});
 const other={chat:{id:2},messages:[{id:21,mine:true,read_at:null}]};
 remember(other,{persist:false});assert.equal(other.messages[0].read_at,null);
});
test('read receipts require recent activity and the end of the visible conversation',()=>{
 const state = { chatId: 1, active: true, followsEnd: true, pinterest: false, open: false, dialog: false, startup: false };
 const profilePopover = { hidden: true };
 const mobileLayoutPreference = { matches: false };
 const conversationCache = new Map();
 const window = {};
 vm.runInNewContext(readActivitySource, { window, document: { querySelector: () => state.dialog ? {} : null } });
 const canRead = window.TaktConversationReadPolicy({
   app: { classList: { contains: () => state.open } },
   profilePopover, mobileLayoutPreference, conversationCache,
   getChatId: () => state.chatId, isStartupPending: () => state.startup,
   presenceWindowActive: () => state.active, followsEnd: () => state.followsEnd, isPinterestActive: () => state.pinterest,
 });
 assert.equal(canRead(), true);
 assert.equal(canRead(2), false);
 for (const [flag, value] of [['active', false], ['followsEnd', false], ['pinterest', true], ['dialog', true], ['startup', true]]) {
   state[flag] = value;
   assert.equal(canRead(1), false, flag);
   state[flag] = !value;
 }
 profilePopover.hidden = false;
 assert.equal(canRead(1), false);
 profilePopover.hidden = true;
 conversationCache.set(1, { focus_message_id: 50 });
 assert.equal(canRead(1), false, 'jumping to a search result does not mark the whole conversation as read');
 conversationCache.clear();
 mobileLayoutPreference.matches = true;
 assert.equal(canRead(1), false, 'preloaded mobile chat is still hidden');
 state.open = true;
 assert.equal(canRead(1), true);

});
test('read event updates the cached conversation view, not just the visible envelope',()=>{
 const message={id:11,chat_id:1,mine:true,delivered_at:'2026-09-17T10:00:00Z',read_at:null};
 const cache=new Map([[1,{chat:{id:1},messages:[message]}]]);
 const visible=new Map([['11',message]]);
 let rowUpdates = 0, cacheWrites = 0;
 const context=vm.createContext({conversationCache:cache,messagesById:visible,serverState:{current_user:{id:1},chats:[{id:1,kind:'direct',last_sent_message_id:11}]},
  messageArea:{querySelector:()=>({})},syncMessageRowState(){ rowUpdates++; },
  rememberConversation(payload) { cacheWrites++; cache.set(1,payload); }});
 vm.runInContext(initRealtimeMessages+'globalThis.apply=applyRealtimeReceipt;',context);
 const receipt = {kind:'read',chat_id:1,payload:{user_id:2,last_read_message_id:11,read_at:'2026-09-17T10:01:00Z'}};
 context.apply(receipt);
 assert.equal(visible.get('11').read_at,'2026-09-17T10:01:00Z');
 assert.equal(cache.get(1).messages[0].read_at,'2026-09-17T10:01:00Z');
 assert.equal(cache.get(1).peer_read_through,11);
 assert.equal(cacheWrites,1,'the watermark and receipts enter the cache together');
 const cached = cache.get(1);
 context.apply(receipt);
 assert.equal(rowUpdates, 1, 'A repeated receipt does not update the rendered row again');
 assert.equal(cache.get(1), cached, 'A repeated receipt preserves the cached snapshot');
 assert.equal(cacheWrites,1);
});
test('a delayed history response cannot close an envelope already marked read',()=>{
 const readMessage={id:11,chat_id:1,mine:true,delivered_at:'2026-09-17T10:00:00Z',read_at:'2026-09-17T10:01:00Z'};
 const cache=new Map([[1,{chat:{id:1},messages:[readMessage]}]]);
 const context=vm.createContext({conversationCache:cache,conversationCacheLimit:20,conversationWindows:new Map(),conversationRenderStart:new Map(),conversationDirty:new Set(),
  discardConversationView(){},persistConversationSnapshot:async()=>{}});
 vm.runInContext(cacheSource.slice(cacheSource.indexOf('  const rememberConversation ='), cacheSource.indexOf('  const warmConversation ='))+'globalThis.remember=rememberConversation;',context);
 context.remember({chat:{id:1},messages:[{...readMessage,read_at:null,delivered_at:null}]},{persist:false});
 assert.equal(cache.get(1).messages[0].read_at,readMessage.read_at);
});
test('typing keeps the header status and an in-chat thread without shifting messages',()=>{
 const chat={id:1,kind:'direct',title:'Мегунери'};
 const classes=new Set();
 const panelClasses=new Set();
 const headerStatus={classList:{toggle(name,on){if(on)classes.add(name);else classes.delete(name);}},textContent:''};
 const chatPanel={classList:{toggle(name,on){if(on)panelClasses.add(name);else panelClasses.delete(name);},remove(name){panelClasses.delete(name);}}};
 const typingIndicatorLabel={textContent:''};
 const remoteTypingByChat=new Map([[1,new Map([[2,{user_id:2,name:'Мегунери',typing:true,expires_at:new Date(Date.now()+4000).toISOString()}]])]]);
 const context=vm.createContext({activeChatId:1,renderedChatId:1,serverState:{chats:[chat]},remoteTypingByChat,headerStatus,chatPanel,
  typingIndicatorLabel,headerAvatar:{querySelector:()=>null},syncHeaderPresence(){},
  formatPresence:()=> 'в сети',tr:ru=>ru,Date});
 vm.runInContext('const getChatId = () => activeChatId, getState = () => serverState, getView = () => currentView;\n'+section('  const activeRemoteTypers =','  const scheduleTypingExpiry =',presenceSource)+'globalThis.refresh=refreshHeaderStatus;',context);
 context.refresh();
 assert.equal(headerStatus.textContent,'печатает');
 assert.equal(typingIndicatorLabel.textContent,'печатает');
 assert.ok(classes.has('is-typing'));
 assert.ok(panelClasses.has('is-peer-composing'));
 context.refresh();
 remoteTypingByChat.get(1).get(2).expires_at=new Date(Date.now()-1000).toISOString();
 context.refresh();
 assert.equal(headerStatus.textContent,'в сети');
 assert.ok(!panelClasses.has('is-peer-composing'));
 context.conversationFollowsEnd=false;
 remoteTypingByChat.set(1,new Map([[2,{user_id:2,name:'Мегунери',typing:true,expires_at:new Date(Date.now()+4000).toISOString()}]]));
 context.refresh();
 remoteTypingByChat.get(1).get(2).expires_at=new Date(Date.now()-1000).toISOString();
 context.refresh();
 context.conversationFollowsEnd=true;
 context.activeChatId=2;
 remoteTypingByChat.set(1,new Map([[2,{user_id:2,name:'Мегунери',typing:true,expires_at:new Date(Date.now()+4000).toISOString()}]]));
 context.refresh();
 assert.ok(!panelClasses.has('is-peer-composing'),'an unrelated visible chat cannot inherit the typing thread');
});
test('composing at the visible end confirms reading once, but scrolling above does not',async()=>{
 let canRead=true;
 const requests=[];
 const context=vm.createContext({activeChatId:1,renderedChatId:1,messagesById:new Map([['12',{}]]),stateRequestSequence:0,
  serverState:{current_user:{id:7},chats:[{id:1,last_message_id:12,last_sender_id:8}]},
  conversationCanMarkRead:()=>canRead,manuallyUnreadChats:new Set(),
  list:{querySelector:()=>null},closeReadInboxItems(){},syncActiveConversationCard(){},syncAppBadge(){},syncTabNotification(){},clearNativeReadNotifications(){},
  requestJson:async url=>{requests.push(url);return requests.length === 1 ? {chat:{id:1,last_message_id:13}} : {ok:true};},
  messageInput:{value:'reply'},window:{clearTimeout(){},setTimeout(){return 1;}},typingTimer:0,localTypingChatId:null,lastTypingSentAt:0,Date});
 vm.runInContext(readHarnessSource+'globalThis.confirmRead=confirmReadWhileComposing;',context);
 assert.equal(await context.confirmRead(1),true,'an older server may still return the full page');
 await context.confirmRead(1);
 assert.deepEqual(requests,['/api/chats/1/messages?read=1&through=12&limit=1&ack=1']);
 context.messagesById.set('13',{});
 assert.equal(await context.confirmRead(1),true,'a confirmation needs no history or pins');
 assert.equal(requests.length,2,'A rendered message newer than the list preview needs its own read confirmation');
 assert.equal(requests[1],'/api/chats/1/messages?read=1&through=13&limit=1&ack=1');
 context.messagesById.set('14',{});
 canRead=false;
 await context.confirmRead(1);
 assert.equal(requests.length,2);
});

test('confirmed reading survives a delayed list refresh after leaving the conversation',async()=>{
 let finishRead;
 const chat={id:1,last_message_id:12,unread_count:1,last_sender_id:8};
 const context=vm.createContext({activeChatId:1,renderedChatId:1,messagesById:new Map([['12',{}]]),
  serverState:{current_user:{id:7},chats:[chat]},realtimeCursor:0,
  conversationCanMarkRead:()=>true,manuallyUnreadChats:new Set(),
  list:{querySelector:()=>null},closeReadInboxItems(){},syncActiveConversationCard(){},syncAppBadge(){},syncTabNotification(){},clearNativeReadNotifications(){},
  requestJson:()=>new Promise(resolve=>{finishRead=resolve;})});
 context.realtime = context;
 context.window = {};
 vm.runInContext(`${readHarnessSource}
   ${workflowStateBindings + workflowSection(clientStateSource, "  let stateRequestSequence =", "  const loadState =")}
   globalThis.read={confirm:confirmReadWhileComposing,begin:beginStateRequest,preserve:preserveAcknowledgedReads};`,context);
 const reading=context.read.confirm(1);
 const pendingSnapshot=context.read.begin();
 context.activeChatId=null;
 chat.unread_count=1;
 finishRead({});await reading;
 assert.equal(chat.unread_count,0);
 const stale={current_user:{id:7},chats:[{...chat,unread_count:1}],inbox:[{chat_id:1,message_id:12,status:'active'}]};
 context.read.preserve(stale,pendingSnapshot);
 assert.equal(stale.chats[0].unread_count,0);
 assert.equal(stale.inbox[0].status,'done');
 const newerMessage={current_user:{id:7},chats:[{...chat,last_message_id:13,unread_count:1}]};
 context.read.preserve(newerMessage,pendingSnapshot);
 assert.equal(newerMessage.chats[0].unread_count,1);
 const markedElsewhere={current_user:{id:7},chats:[{...chat,unread_count:1}]};
 context.read.preserve(markedElsewhere,context.read.begin());
 assert.equal(markedElsewhere.chats[0].unread_count,1);
});

test('group typing status keeps identities and only a new author reply stops typing',()=>{
 const entries=new Map([[2,{user_id:2,name:'Аня',typing:true,after_message_id:10,expires_at:new Date(Date.now()+4000).toISOString()}],
  [3,{user_id:3,name:'Борис',typing:true,after_message_id:10,expires_at:new Date(Date.now()+4000).toISOString()}]]);
 const remoteTypingByChat=new Map([[1,entries]]);
 const typingIndicatorLabel={textContent:''};
 const headerStatus={classList:{toggle(){}},textContent:''};
 const panelClasses=new Set();
 const chatPanel={classList:{toggle(name,on){if(on)panelClasses.add(name);else panelClasses.delete(name);},remove(name){panelClasses.delete(name);}}};
 const groupAction={};
 const context=vm.createContext({remoteTypingByChat,activeChatId:1,renderedChatId:1,
  app:{querySelector:key=>key==='[data-group-action]'?groupAction:null},
  serverState:{chats:[{id:1,kind:'group',title:'Группа',current_role:'admin',pending_requests:2}]},typingIndicatorLabel,
  headerStatus,chatPanel,syncHeaderPresence(){},formatPresence:()=>'',tr:ru=>ru,
  currentView:'chats',syncChatCardStatus(){},Date});
 vm.runInContext('const getChatId = () => activeChatId, getState = () => serverState, getView = () => currentView;\n'+section('  const activeRemoteTypers =','  const scheduleTypingExpiry =',presenceSource)+'globalThis.refresh=refreshHeaderStatus;globalThis.settle=settleRemoteTyping;',context);
 context.refresh();
 assert.equal(headerStatus.textContent,'Аня, Борис печатают');
 assert.equal(groupAction.textContent,'Участники и заявки · 2');
 context.serverState.chats[0].current_role='member';
 context.refresh();
 assert.equal(groupAction.textContent,'Участники');
 assert.equal(headerStatus.textContent,'Аня, Борис печатают');
 assert.equal(typingIndicatorLabel.textContent,'печатает');
 assert.ok(panelClasses.has('is-peer-composing'));
 context.settle(1,[{id:11,sender_id:1,mine:true},{id:9,sender_id:2}],10);
 assert.equal(entries.size,2,'own sends and old history leave remote typing intact');
 context.settle(1,[{id:11,sender_id:2,provisional:true}],10);
 assert.equal(entries.size,1,'a rendered realtime preview is already a visible reply');
 assert.equal(headerStatus.textContent,'Борис печатает');
 entries.get(3).after_message_id=12;
 context.settle(1,[{id:12,sender_id:3}],10);
 assert.equal(entries.size,1,'older delayed history cannot stop a newer typing turn');
 context.settle(1,[{id:13,sender_id:3}],12);
 assert.ok(!panelClasses.has('is-peer-composing'));
});
test('newer inbox and Android notifications survive a bounded read',()=>{
 const inbox=[{chat_id:1,message_id:10,status:'active'},{chat_id:1,message_id:11,status:'active'}];
 const context=vm.createContext({serverState:{current_user:{id:7},inbox},syncAttentionIndicator(){},window:{},
  nativeFcmBridge:()=>({supportsReadSync:()=>true,clearReadNotifications:(...args)=>calls.push(args)}),Number,String});
 const calls=[];
 const inboxSource = readFileSync(new URL('../static/js/inbox-actions.js', import.meta.url), 'utf8');
 vm.runInContext(inboxSource, context);
 const badge = { textContent: '2', hidden: false };
 const { closeReadInboxItems } = context.window.TaktInboxActions({
   getState: () => context.serverState, app: { querySelectorAll: () => [badge] },
 });
 const {clearNativeReadNotifications}=initNotificationIndicators(context);
 closeReadInboxItems(1,10);
 assert.equal(badge.textContent, '1');
 assert.equal(badge.hidden, false);
 clearNativeReadNotifications(1,10);
 assert.equal(inbox[0].status,'done');
 assert.equal(inbox[1].status,'active');
 assert.deepEqual(calls,[['7','1','10',-1]]);
 inbox.push({chat_id:1,message_id:9,status:'active',kind:'reminder'});
 closeReadInboxItems(1,11);
 assert.equal(inbox[1].status,'done');
 assert.equal(inbox[2].status,'active');
 assert.equal(badge.textContent,'1');

});
test('typing thread is an overlay and keeps the three header status dots',()=>{
 const page=readFileSync(new URL('../templates/messenger.html',import.meta.url),'utf8');
 const css=readFileSync(new URL('../static/css/messenger.css',import.meta.url),'utf8');
 assert.match(page, /class="chat-composing-thread" data-chat-typing aria-hidden="true"/);
 assert.match(page, /class="chat-composing-track"/);
 assert.match(page, /class="chat-composing-copy" data-chat-typing-label/);
 assert.match(page, /class="chat-composing-dots"/);
 assert.match(css, /\.chat-person > span\.is-typing \{ display: inline-flex; align-items: center;/);
 assert.match(css, /@keyframes takt-header-typing-dot/);
 assert.match(section('  const activeRemoteTypers =','  const scheduleTypingExpiry =',presenceSource), /for \(let index = 0; index < 3; index \+= 1\) dots\.append/);
 assert.match(css, /\.chat-composing-thread \{[^}]*position: absolute;[^}]*opacity: 0;[^}]*transition:/s);
 assert.match(css, /\.chat-panel\.is-peer-composing \.chat-composing-thread \{[^}]*opacity: 1;/s);
 assert.match(css, /\.chat-composing-track::after \{/);
 assert.match(css, /\.chat-composing-thread \{[^}]*right: 0;[^}]*left: 0;[^}]*height: 1px;/s);
 assert.match(css, /\.message-stage > \.message-area \{ padding-bottom: 17px; \}/);
 assert.doesNotMatch(css, /\.chat-panel\.is-peer-composing::before \{/);
 assert.match(localPresenceSource, /void confirmReadWhileComposing\(chatId\)/);
});
test('chat list typing status shows three dots and restores presence afterwards',()=>{
 const css=readFileSync(new URL('../static/css/messenger.css',import.meta.url),'utf8');
 const document={createElement(tag){return {tag,children:[],append(child){this.children.push(child);},setAttribute(name,value){this[name]=value;}};}};
 const classes=new Set();
 const status={ownerDocument:document,children:[],classList:{toggle(name,on){if(on)classes.add(name);else classes.delete(name);}},
  set textContent(value){this.text=value;this.children=[];},get textContent(){return this.text;},append(child){this.children.push(child);}};
 const context=vm.createContext({});
 vm.runInContext(section('  const renderChatCardStatus =','  const updateChatCardStatus =',listSource)+'globalThis.render=renderChatCardStatus;',context);
 context.render(status,{typing:true,text:'печатает'});
 assert.equal(status.textContent,'печатает');
 assert.ok(classes.has('is-typing'));
 assert.equal(status.children[0].children.length,3);
 assert.equal(status.children[0]['aria-hidden'],'true');
 const dots=status.children[0];
 context.render(status,{typing:true,text:'печатает'});
 assert.equal(status.children[0],dots,'Repeated typing updates preserve the animated dots');
 context.render(status,{typing:false,text:'был(а) в сети 7 мин назад'});
 assert.equal(status.textContent,'был(а) в сети 7 мин назад');
 assert.equal(status.children.length,0);
 assert.ok(!classes.has('is-typing'));
 assert.match(css,/\.chat-card-status \.chat-header-typing-dots \{/);
});
test('typing accents follow the correct chat card and respect reduced motion',()=>{
 const css=readFileSync(new URL('../static/css/messenger.css',import.meta.url),'utf8');
 const classes=new Set();
 const card={classList:{toggle(name,on){if(on)classes.add(name);else classes.delete(name);}},querySelector:()=>null};
 let typing=true;
 const context=vm.createContext({serverState:{chats:[{id:4,kind:'direct'}]},list:{querySelector:()=>card},
  chatListStatus:()=>({typing,text:typing?'печатает':'в сети'}),renderChatCardStatus(){}});
 context.getState=()=>context.serverState;
 vm.runInContext(section('  const updateChatCardStatus =','  const syncVisibleChatCardStatuses =',listSource)+'globalThis.sync=syncChatCardStatus;',context);
 context.sync(4);
 assert.ok(classes.has('is-peer-composing'));
 typing=false;
 context.sync(4);
 assert.ok(!classes.has('is-peer-composing'));
 assert.match(section('  const renderChats =','  const renderSpaces =',cardsSource),/listStatus\?\.typing \? ' is-peer-composing' : ''/);
 assert.match(css,/\.view-card\.is-peer-composing::after \{/);
 assert.match(css,/\.view-card::after \{[^}]*opacity: 0;[^}]*transition: opacity 420ms ease;/s);
 assert.match(css,/\.view-card\.is-peer-composing::after \{[^}]*opacity: 1;/s);
 assert.match(css,/\.chat-panel\.is-peer-composing \.chat-composing-thread \{/);
 assert.match(css,/@keyframes takt-composing-thread-flow/);
 assert.match(css,/@media \(prefers-reduced-motion: reduce\) \{\s*\.view-card::after \{ transition: none; \}/);
 assert.match(css,/\.view-card\.is-peer-composing::after \{ animation: none; opacity: \.48; background: color-mix\(in srgb, var\(--primary\) 6%, transparent\); \}/);
});

test('presence refresh visits the rendered cards with one list query and no per-chat searches', () => {
 const updates=[];
 const chats=Array.from({length:500},(_,index)=>({id:index+1,kind:'direct',online:true}));
 const cards=[2,431,999].map(id=>({
   dataset:{chatId:String(id)},
   classList:{toggle(){updates.push(id);}},
   querySelector:()=>null,
 }));
 let scans=0;
 const window={};
 vm.runInNewContext(cardsSource + listSource,{window});
 const {syncVisibleChatCardStatuses}=window.TaktConversationList({
   list:{querySelectorAll(){scans++;return cards;}},
   getState:()=>({chats}),activeRemoteTypers:()=>[],formatPresence:()=> 'online',
 });
 syncVisibleChatCardStatuses();
 assert.equal(scans,1);
 assert.deepEqual(updates,[2,431]);
});
