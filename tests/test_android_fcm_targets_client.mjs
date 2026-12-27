import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = name => readFileSync(new URL('../static/js/' + name + '.js', import.meta.url), 'utf8');
const settle = () => new Promise(resolve => setImmediate(resolve));
const nothing = () => {};

function fixture() {
  const handlers = new Map(), opened = [], calls = [], warnings = [], recipients = [];
  const window = {setInterval:nothing, addEventListener:(type,fn) => handlers.set(type,fn)};
  const context = vm.createContext({window,document:{addEventListener:nothing}});
  vm.runInContext(source('client-session') + '\n' + source('client-lifecycle'), context);
  const session = {serverState:{current_user:{id:7},chats:[{id:9}]},startupViewGeneration:1};
  const navigation = {historyNavigationEpoch:1};
  const pending = {value:null};
  const bridge = {
    consumePendingChatId() { throw new Error('The structured target must not fall back to an unscoped chat.'); },
    consumeNotificationTarget(user) {
      recipients.push(user);
      const value = pending.value;
      pending.value = null;
      return JSON.stringify(value);
    },
  };
  const reply = {get:async () => ({chat:{id:9},messages:[{id:80}]})};
  const env = {
    session, navigation, authDialog:{open:false}, tr:ru=>ru, showToast:text=>warnings.push(text),
    nativeFcmBridge:()=>bridge, navigateToChat:id=>opened.push([id]),
    navigateToNotification:(chat,id)=>opened.push([chat,id]),
    requestJson:(url, options)=>{ calls.push([url,options.cache]); return reply.get(); },
    loadState:async()=>session.serverState, setMediaFavoritesAccount:nothing,
    waitForClientOperation:value=>Promise.resolve(value), restoreOutbox:nothing, restoreComposerDrafts:nothing,
    hydrateConversationCache:nothing, startRealtime:nothing, loadFavoriteMedia:async()=>{},
    renderNoActiveChat:nothing, scheduleConversationWarm:nothing, heartbeatPresence:nothing,
    nativeNotificationsSupported:()=>false, completeInitialBoot:nothing, focusComposer:nothing,
    syncComposerState:nothing, scheduleOutboxFlush:nothing, syncBrandVisibility:nothing, checkConnection:nothing,
  };
  const api = window.TaktClientSession(env);
  window.TaktClientLifecycle({...env,openPendingNotification:api.openPendingNotification}).bindClientLifecycle();
  const tap = (userId=7) => handlers.get('takt-open-chat')({detail:{userId,chatId:999}});
  const set = (extra={}) => { pending.value = {userId:7,chatId:9,messageId:80,...extra}; };
  return {api,session,navigation,reply,opened,calls,warnings,recipients,tap,set};
}

test('Android cold and warm taps consume once after authentication and open the confirmed message without a read receipt', async () => {
  const h = fixture();
  h.set();
  h.session.outboxSessionPaused = true;
  h.tap();
  assert.deepEqual(h.recipients, []);
  await h.api.bootAuthenticated();
  await settle();
  assert.deepEqual(h.recipients, ['7']);
  assert.deepEqual(h.calls, [['/api/chats/9/messages?peek=1&limit=1&after=79','no-store']]);
  assert.deepEqual(h.opened, [[9,80]]);
  h.tap();
  await settle();
  assert.deepEqual(h.opened, [[9,80]]);
  h.set({messageId:1});
  h.reply.get = async () => ({chat:{id:9},messages:[{id:1}]});
  h.tap();
  await settle();
  assert.deepEqual(h.calls.at(-1), ['/api/chats/9/messages?peek=1&limit=1&before=2','no-store']);
  assert.deepEqual(h.opened.at(-1), [9,1]);
  h.set({messageId:undefined});
  h.tap();
  await settle();
  assert.deepEqual(h.opened.at(-1), [9]);
});

test('a stale Android notification cannot consume a new user tap or open a missing message, a different chat or a cached identity', async () => {
  const h = fixture();
  h.set();
  h.tap(5);
  h.session.cachedStartupPending = true;
  h.tap();
  assert.deepEqual(h.recipients, []);
  h.session.cachedStartupPending = false;
  for (const extra of [{userId:2},{chatId:99},{messageId:'bad'},{messageId:-1},{messageId:Number.MAX_SAFE_INTEGER+1}]) {
    h.set(extra);
    await h.api.openPendingNotification();
  }
  assert.deepEqual(h.calls, []);
  for (const response of [
    {chat:{id:9},messages:[{id:81}]}, {chat:{id:9},messages:[{id:80,deleted:true}]},
    {chat:{id:10},messages:[{id:80}]}, {chat:{id:9},messages:[]}, null,
  ]) {
    h.set();
    h.reply.get = async () => { if (!response) throw new Error('offline'); return response; };
    await h.api.openPendingNotification();
  }
  assert.equal(h.warnings.length,5);
  assert.deepEqual(h.opened, []);
});

test('an account switch, access loss, navigation or newer tap wins over an Android target still loading', async () => {
  for (const change of [
    h=>h.session.startupViewGeneration++, h=>h.session.serverState.current_user.id++,
    h=>h.session.serverState.chats.length=0, h=>h.navigation.historyNavigationEpoch++,
    h=>h.session.accountSwitchPending=true, h=>h.session.outboxSessionPaused=true,
    h=>{ h.set({messageId:undefined}); h.tap(); },
  ]) {
    const h = fixture();
    let finish;
    h.reply.get = () => new Promise(resolve=>{ finish=resolve; });
    h.set();
    const pending = h.api.openPendingNotification();
    change(h);
    finish({chat:{id:9},messages:[{id:80}]});
    await pending;
    assert.equal(h.opened.some(([,message])=>message===80),false);
    assert.deepEqual(h.warnings,[]);
  }
});
