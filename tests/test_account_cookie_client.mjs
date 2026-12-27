import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const read = file => readFileSync(new URL('../static/js/' + file + '.js', import.meta.url), 'utf8');
const noop = () => {};

function fixture(mode) {
  const shared = [], records = [], requests = [], alerts = [], storage = new Map();
  const old = {id:42,kind:'direct'};
  const next = {current_user:{id:8}, chats:[old], inbox:[], event_cursor:mode === 'behind' ? 3 : 95};
  const session = {serverState:{current_user:{id:7}, chats:[old]}, startupViewGeneration:4, csrfToken:'old',
    cachedStartupPending:mode === 'cached', outboxSessionPaused:mode === 'cached'};
  const realtime = {realtimeCursor:91,realtimeRunning:true,realtimeAbort:{abort:() => alerts.push('stop')}};
  const navigation = {activeChatId:42,renderedChatId:42,chatRequestToken:0};
  const messageInput = {value:'Private draft for account 7'};
  let delayed;
  const window = {setTimeout:fn => { delayed = fn; return 1; }, clearTimeout:noop};
  vm.runInNewContext(read('client-state') + '\n' + read('composer-drafts'), {
    window, DOMException, document:{hidden:false}, crypto:{randomUUID:() => 'draft-revision'},
    TaktPrivateReview:{lock:() => alerts.push('private')},
    localStorage:{getItem:key => storage.get(key),setItem:(key,value) => storage.set(key, value)},
  });
  const localComposerDrafts = new Map([['8:42',{body:'Separate draft for account 8'}]]);
  const drafts = window.TaktComposerDrafts({
    localComposerDrafts, messageInput, isLocalReady:() => true, getState:() => session.serverState,
    getChatId:() => navigation.activeChatId, getReplyTarget:() => ({id:10}), composerDraftAttachments:() => [{id:9,file:'photo'}],
    writeComposerRecord:async item => { records.push(item); }, enqueueOutboxOperation:item => requests.push(item),
    messageTextLength:value => value.length, messageTextLimit:12000, composerSendLocks:new Set(), draftSyncChains:new Map(),
  });
  const api = window.TaktClientState({
    session, navigation, realtime, messageInput, chatPanel:{classList:{remove:noop}}, remoteTypingByChat:new Map(),
    typingIndicatorLabel:{}, requestStartupJson:async () => next, persistDraft:drafts.persistDraft,
    invalidateComposerRestore:drafts.invalidateComposerRestore, lockUnexpectedAccount:() => alerts.push('login'),
    resetSharedContext:() => shared.push('reset'), invalidateRecordingOwner:noop, cancelVoiceRecording:noop,
    resetReadActivity:noop, clearConversationViewCache:noop, resetConversationCacheOwner:noop,
    conversationCache:new Map(), optimisticMessagesByChat:new Map(), outboxOperationsByChat:new Map(), pendingSendsByChat:new Map(),
    renderNoActiveChat:() => { messageInput.value = ''; }, preserveAcknowledgedReads:noop,
    conversationCanMarkRead:() => false, preserveAcknowledgedDrafts:noop, preserveAcknowledgedNotificationModes:noop,
    closeDisputeAnalysis:noop, flushDeferredChatNotifications:noop, syncAppearanceFromState:noop, syncAttentionIndicator:noop,
    syncAppBadge:noop, syncTabNotification:noop, syncCurrentUserUI:noop, checkNativeAppUpdate:noop,
    settingsDialog:{querySelector:noop}, readConversationViewport:noop, refreshHeaderStatus:noop, isConversationCacheOwner:noop,
  });
  drafts.scheduleDraftSave();
  return {api,session,navigation,realtime,messageInput,alerts,records,requests,storage,localComposerDrafts,shared,delayed};
}

for (const mode of ['behind','ahead','explicit','cached']) {
  test('account boundary protects the previous draft and closes remote pages (' + mode + ')', async () => {
    const h = fixture(mode);
    if (mode === 'explicit') h.api.resetStateSynchronization();
    if (mode === 'behind' || mode === 'ahead') {
      await assert.rejects(h.api.loadState(false), {name:'AbortError'});
      assert.equal(h.session.serverState, null);
      assert.equal(h.session.csrfToken, '');
      assert.ok(h.alerts.includes('login') && h.alerts.includes('stop'));
    } else {
      await h.api.loadState(false);
      assert.equal(h.session.serverState.current_user.id, 8);
      assert.equal(h.alerts.includes('login'), false);
    }
    assert.ok(h.alerts.includes('private'));
    assert.deepEqual(h.shared, ['reset']);
    assert.equal(h.navigation.activeChatId, null);
    assert.equal(h.messageInput.value, '');
    assert.equal(h.session.outboxSessionPaused, true);
    h.delayed(); // A timer already queued before clearTimeout must also be safe.
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.records.length, 1);
    assert.equal(h.records[0].key, '7:42');
    assert.equal(h.records[0].attachments[0].file, 'photo');
    const saved = JSON.parse(h.storage.get('takt.composer.text.7:42'));
    assert.equal(saved.body, 'Private draft for account 7');
    assert.equal(saved.reply.id, 10);
    assert.equal(h.storage.has('takt.composer.text.8:42'), false);
    assert.equal(h.localComposerDrafts.get('8:42').body, 'Separate draft for account 8');
    assert.deepEqual(h.requests, []);
  });
}
