import { messengerAssemblySource } from './helpers/messenger-assembly.mjs';
import {createMediaContext} from './helpers/image-context.mjs';
import { realtimeEventRouter } from './helpers/realtime-context.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Blob, File } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import vm from 'node:vm';

const source = messengerAssemblySource;
const attachmentsSource = readFileSync(new URL('../static/js/composer-attachments.js', import.meta.url), 'utf8');
const uploadSource = readFileSync(new URL('../static/js/attachment-upload.js', import.meta.url), 'utf8');
const intakeSource = readFileSync(new URL('../static/js/attachment-intake.js', import.meta.url), 'utf8');
const attachmentsSection = (a, b) => attachmentsSource.slice(attachmentsSource.indexOf(a), attachmentsSource.indexOf(b, attachmentsSource.indexOf(a)));
const storageSource = readFileSync(new URL('../static/js/composer-storage.js', import.meta.url), 'utf8');
const draftsSource = readFileSync(new URL('../static/js/composer-drafts.js', import.meta.url), 'utf8');
const sendSource = readFileSync(new URL('../static/js/composer-send.js', import.meta.url), 'utf8');
const outboxSource = readFileSync(new URL('../static/js/outbox-storage.js', import.meta.url), 'utf8');
const outboxSection = (start, end) => outboxSource.slice(outboxSource.indexOf(start), outboxSource.indexOf(end, outboxSource.indexOf(start)));
const section = (start, end) => {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from);
  return source.slice(from, to);
};
const clone = (value) => value instanceof File ? new File([value], value.name, { type: value.type, lastModified: value.lastModified })
  : Array.isArray(value) ? value.map(clone) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clone(item)])) : value;
const tick = () => new Promise((resolve) => setImmediate(resolve));

test('file drag reads each drop zone once and keeps both compression choices', () => {
  for (const width of [400, 800]) {
    const handlers = new Map();
    const staged = [];
    let boundsReads = 0;
    const bounds = { left: 0, top: 0, right: width, bottom: 300, width, height: 300 };
    const classList = { toggle() {}, add() {}, remove() {} };
    const choices = ['true', 'false'].map(value => {
      const choice = { dataset: { dropCompress: value }, classList: { toggle: (_, active) => { choice.active = active; } } };
      return choice;
    });
    const attachmentDropZone = { hidden: true, style: {}, classList, setAttribute() {}, querySelectorAll: () => choices,
      getBoundingClientRect() { boundsReads++; return bounds; } };
    const context = vm.createContext({ attachmentDropZone, messageArea: { getBoundingClientRect: () => bounds },
      chatPanel: { getBoundingClientRect: () => bounds, classList }, messageInput: {}, getChatId: () => 7,
      stageComposerFiles: (_files, { compression }) => staged.push(compression), window: { addEventListener() {} },
      document: { addEventListener: (event, callback) => handlers.set(event, callback) } });
    vm.runInContext(intakeSource + 'window.TaktAttachmentIntake(globalThis);', context);
    const event = { clientX: 40, clientY: 40, preventDefault() {}, dataTransfer: { types: ['Files'], files: [{}] } };
    handlers.get('dragover')(event);
    assert.equal(boundsReads, 1);
    assert.deepEqual(choices.map(choice => choice.active), [true, false]);
    handlers.get('drop')(event);
    const second = { ...event, clientX: width - 40, clientY: 260 };
    handlers.get('dragover')(second);
    assert.deepEqual(choices.map(choice => choice.active), [false, true]);
    handlers.get('drop')(second);
    assert.deepEqual(staged, [true, false]);
    assert.equal(attachmentDropZone.hidden, true);
  }
});

test('a compact draft event schedules state refresh without applying a partial composer body', () => {
  const h = harness(); h.context.messageInput.value = 'complete previous draft';
  h.context.events = [{kind:'chat',id:33,chat_id:7,payload:{action:'draft-changed',requires_history:true,body:'partial'}}];
  vm.runInContext(`let refreshState = false; for (const event of events) {
    ${realtimeEventRouter.slice(realtimeEventRouter.indexOf("      if (event.kind === 'chat' && event.payload?.action === 'draft-changed')"),
      realtimeEventRouter.indexOf("      if (event.kind === 'chat' && event.payload?.action === 'message-deleted')"))}
  } globalThis.refreshed = refreshState;`, h.context);
  assert.equal(h.context.messageInput.value,'complete previous draft');
  assert.equal(h.context.refreshed,true);
});

// Transactions buffer writes until complete; injected aborts publish no partial batch.
function storage() {
  return { drafts: new Map(), items: new Map(), journal: new Map(), failures: {}, commits: [],
    transaction(name) {
      const owner = this, listeners = {}, reads = [], writes = [];
      let aborted = false, invalidBlob = false;
      const request = (read) => {
        const handlers = {};
        const result = { addEventListener(event, callback) { handlers[event] = callback; } };
        reads.push(() => { result.result = clone(read()); handlers.success?.(); });
        return result;
      };
      const store = {
        get: (key) => request(() => owner[name].get(key)),
        put: (value) => {
          invalidBlob ||= Boolean(owner.invalidBlobPredicate?.(value));
          writes.push(['put', clone(value)]);
        },
        delete: (key) => { writes.push(['delete', key]); },
        index: () => ({ getAll: (userId) => request(() => [...owner[name].values()].filter((value) => value.userId === userId)) }),
      };
      const transaction = {
        error: null, objectStore: () => store,
        addEventListener(event, callback) { listeners[event] = callback; },
        abort() { if (aborted) return; aborted = true; this.error = new Error('Transaction aborted'); listeners.abort?.(); },
      };
      setImmediate(() => {
        if (aborted) return;
        for (const read of reads) read();
        if (invalidBlob) {
          aborted = true;
          transaction.error = Object.assign(new Error('Failed to write blobs (InvalidBlob)'), { name: 'UnknownError' });
          listeners.abort?.();
          return;
        }
        if (writes.length && owner.failures[name]) {
          owner.failures[name] -= 1; transaction.abort(); return;
        }
        if (aborted) return;
        for (const [operation, value] of writes) {
          if (operation === 'put') owner[name].set(value.key || value.clientId, value);
          else owner[name].delete(value);
        }
        owner.commits.push({ name, writes }); owner.onCommit?.(name, writes);
        listeners.complete?.();
      });
      return transaction;
    },
  };
}

function harness(db = storage(), userId = 1, userAgent = 'Android') {
  let dismiss;
  const feedback = {querySelector:()=>({addEventListener:(_,listener)=>{dismiss=listener;}})};
  const status = { hidden: true, closest:()=>feedback, setAttribute() { this.hidden = true; } };
  const retry = { hidden: true, dataset: {}, setAttribute() { this.hidden = true; } };
  const context = createMediaContext({
    Blob, File, cachedStartupLocalReady: true, navigator: { userAgent }, crypto: { randomUUID }, Date, serverState: { current_user: { id: userId }, chats: [{ id: 7 }], drafts: [] }, activeChatId: 7,
    messageTextLimit: 12000, messageTextLength: (value) => Array.from(String(value || '')).length,
    messageInput: { value: '', style: {}, dispatchEvent() {} }, replyTarget: null,
    localComposerDrafts: new Map(), composerSendLocks: new Set(), composerAttachmentDrafts: new Map(),
    composerPreparationStates: new Map(),
    composerImagePreparations: new WeakMap(), compressUploads: true,
    composerAttachmentLimitError: '', syncComposerAttachmentCount() {},
    draftSyncChains: new Map(),
    outboxMemory: new Map(), outboxChannel: { postMessage() {} }, outboxTabId: 'test',
    app: { querySelector: (selector) => selector === '[data-composer-retry]' ? retry : status }, tr: (ru) => ru, showToast() {},
    window: { clearTimeout() {}, setTimeout: () => 1 },
    localStorage: { setItem: (key, value) => db.journal.set(key, value), getItem: (key) => db.journal.get(key),
      key: (index) => [...db.journal.keys()][index], get length() { return db.journal.size; } },
    URL: { createObjectURL: (file) => `blob:restored-${file.name}` },
    openClientDatabase: async () => db, openOutboxDatabase: async () => db,
    waitForClientOperation: (promise) => promise,
    indexedRequest: (request) => new Promise((resolve, reject) => { request.addEventListener('success', () => resolve(request.result)); request.addEventListener('error', reject); }),
    composerDraftAttachments: (chatId) => context.composerAttachmentDrafts.get(chatId) || [],
    releaseComposerAttachment() {}, syncComposerState() {}, syncHotsComposerPreview() {}, renderComposerAttachments() {},
    clearComposerAttachments: (chatId) => context.composerAttachmentDrafts.delete(chatId),
    clearReply: () => { context.replyTarget = null; }, showReplyTarget: (reply) => { context.replyTarget = reply; }, Event: class {},
    enqueueOutboxOperation: async (item) => { context.lastDraftOperation = item; },
    renderOutboxItem() {}, prepareOutboxPreviewFrames: async () => {}, scheduleOutboxFlush() {}, closeFloatingMenus() {}, stopTyping() {}, focusComposer() {},
    conversationCache: new Map(), openChat() {},
    prepareAttachmentForUpload: async (file, kind) => ({ clientId: randomUUID(), file, fileName: file.name, kind }),
  });
  vm.runInContext(`${outboxSection('  const outboxStoreOperation =', '  const resetOutboxDatabase =')}
    ${storageSource}
    ${draftsSource}
    ${sendSource}
    const storage = window.TaktComposerStorage({ ...globalThis, openClientDatabase: (...args) => openClientDatabase(...args) });
    const live = { ...globalThis, ...storage, getState: () => serverState, getChatId: () => activeChatId,
      startupCache: {save: async state => {globalThis.savedDrafts = JSON.stringify(state.drafts);}}, getReplyTarget: () => replyTarget, isLocalReady: () => cachedStartupLocalReady,
      getCommittedCursor: () => globalThis.stateCommittedEventCursor,
      enqueueOutboxOperation: (...args) => enqueueOutboxOperation(...args),
      indexedRequest: (...args) => indexedRequest(...args), prepareAttachmentForUpload: (...args) => prepareAttachmentForUpload(...args),
      getCompressUploads: () => compressUploads, renderOutboxItem: (...args) => renderOutboxItem(...args),
      finishComposerTransfer: (record) => send.finishComposerTransfer(record),
    };
    const drafts = window.TaktComposerDrafts(live);
    const send = window.TaktComposerSend({ ...live, ...drafts, listOutboxItems, outboxStoreOperation });
    globalThis.api = { ...storage, ...drafts, ...send, outboxStoreOperation, putOutboxItem, deleteOutboxItem, listOutboxItems };
    Object.assign(globalThis, storage, drafts, send);`, context);
  return { context, db, status, retry, dismiss };
}

test('leaving a read-only feed stores no draft and preserves an ordinary chat draft', async () => {
  const h = harness();
  h.context.messageInput.value = 'Сохранённый текст';
  await h.context.api.persistDraft();
  const ordinary = h.context.localComposerDrafts.get('1:7');
  const commits = h.db.commits.length;
  h.context.serverState.chats.push({ id: 8, feed_key: 'memes', read_only: true });
  h.context.activeChatId = 8;
  h.context.messageInput.value = '';
  h.context.lastDraftOperation = null;
  await h.context.api.persistDraft();
  assert.equal(h.context.api.captureLocalComposer(), null);
  assert.equal(h.context.lastDraftOperation, null);
  assert.equal(h.db.commits.length, commits);
  assert.equal(h.context.localComposerDrafts.has('1:8'), false);
  h.context.activeChatId = 7;
  h.context.api.applyDraft(7);
  assert.equal(h.context.messageInput.value, 'Сохранённый текст');
  assert.equal(h.context.localComposerDrafts.get('1:7'), ordinary);
});

test('group drafts and every send item stay bound to the same admission', async () => {
  const { context, db } = harness();
  const member = { id: 7, kind: 'group', current_role: 'member', history_after: 0, events_after: 13 };
  context.serverState.chats = [member];
  context.messageInput.value = 'Отправить в эту группу';
  await context.api.persistDraft();
  assert.equal(db.drafts.get('1:7').eventsAfter, 13);
  const resumed = harness(db).context;
  resumed.serverState.chats = [member];
  await resumed.api.restoreComposerDrafts();
  resumed.api.applyDraft(7);
  assert.equal(resumed.messageInput.value, context.messageInput.value);
  const rejoined = harness(db).context;
  rejoined.serverState.chats = [{ ...member, events_after: 32 }];
  await rejoined.api.restoreComposerDrafts();
  rejoined.api.applyDraft(7);
  assert.equal(rejoined.messageInput.value, '');
  assert.equal(rejoined.localComposerDrafts.has('1:7'), false);
  await context.api.sendMessage();
  const items = [...context.outboxMemory.values()];
  assert.deepEqual(items.map(item => [item.type, item.eventsAfter]), [['text', 13], ['operation', 13]]);
});

test('a changed group role or admission retires the previous draft without touching other chats', async () => {
  for (const change of [{current_role: 'restricted', read_only: true}, {events_after: 42}, null]) {
    const { context } = harness();
    const group = {id:7, kind:'group', current_role:'member', events_after:12};
    context.serverState.chats = [group, {id:8}];
    context.composerAttachmentDrafts.set(7, [{id:'photo', kind:'image', file:new File(['x'], 'user.jpg')}]);
    context.messageInput.value = 'Личный черновик';
    await context.api.persistDraft();
    const other = {key:'1:8', chatId:8, body:'Сохранить', attachments:[]};
    context.localComposerDrafts.set('1:8', other);
    const next = {current_user:{id:1}, chats:[...(change ? [{...group,...change}] : []),{id:8}], drafts:[]};
    context.api.preserveAcknowledgedDrafts(next);
    assert.equal(context.localComposerDrafts.has('1:7'), false);
    assert.equal(context.composerAttachmentDrafts.has(7), false);
    assert.equal(context.localComposerDrafts.get('1:8'), other);
  }
});

test('a group photo finishing preparation after reentry cannot replace the new composer', async () => {
  const { context } = harness();
  const old = {id:7,kind:'group',current_role:'member',events_after:8};
  context.serverState.chats = [old];
  context.composerAttachmentDrafts.set(7, [{id:'old-photo',kind:'image',file:new File(['old'],'image.jpg')}]);
  context.messageInput.value = 'Ранее';
  let ready, finish;
  const started = new Promise(resolve => { ready = resolve; });
  context.prepareAttachmentForUpload = async (file,kind) => {
    ready();
    return new Promise(resolve => { finish = () => resolve({file,kind,clientId:'old-photo'}); });
  };
  const sent = context.api.sendMessage();
  await started;
  const next = {current_user:{id:1},chats:[{...old,events_after:38}],drafts:[]};
  context.api.preserveAcknowledgedDrafts(next);
  context.serverState = next;
  context.messageInput.value = 'После вступления';
  finish();
  await sent;
  assert.equal(context.outboxMemory.size, 0);
  assert.equal(context.messageInput.value, 'После вступления');
});

test('drop quality survives draft storage, restart and preparation independently of the global switch', async () => {
  const h=harness();
  h.context.composerAttachmentDrafts.set(7,[{id:'original',file:new File(['original-bytes'],'photo.jpg',{type:'image/jpeg'}),kind:'image',compression:false}]);
  await h.context.api.persistDraft();assert.equal(h.db.drafts.get('1:7').attachments[0].compression,false);
  const restarted=harness(h.db).context;await restarted.api.restoreComposerDrafts();restarted.api.applyDraft(7);
  assert.equal(restarted.composerAttachmentDrafts.get(7)[0].compression,false);
  const calls=[];restarted.prepareAttachmentForUpload=async(file,kind,_transcript,compression)=>{calls.push(compression);return{file,fileName:file.name,kind};};
  const snapshot=restarted.api.captureLocalComposer();await restarted.api.prepareComposerItems(snapshot);assert.deepEqual(calls,[false]);
  restarted.composerAttachmentDrafts.get(7)[0].compression=true;const changed=restarted.api.captureLocalComposer();assert.notEqual(changed.revision,snapshot.revision);assert.equal(changed.attachments[0].compression,true);
});

test('a reply with no comment creates an empty text body with its exact excerpt', async () => {
  const h=harness();const items=await h.context.api.prepareComposerItems({userId:1,chatId:7,body:'',reply:{id:22,body:'Исходный текст',quote:'текст'},attachments:[]});
  assert.equal(items.length,1);assert.equal(items[0].body,'');assert.equal(items[0].reply.quote,'текст');
});

test('restart restores last keystrokes, reply and saved files with fresh preview URLs', async () => {
  const { context, db } = harness();
  const file = new File(['image'], 'photo.png', { type: 'image/png' });
  context.messageInput.value = 'old'; context.replyTarget = { id: 22, body: 'quote', sender: 'Peer' };
  context.composerAttachmentDrafts.set(7, [{ id: 'file-1', file, kind: 'image', previewUrl: 'blob:old' }]);
  await context.api.persistDraft();
  context.messageInput.value = 'last keystroke'; context.api.captureLocalComposer();
  const restarted = harness(db).context;
  await restarted.api.restoreComposerDrafts(); restarted.api.applyDraft(7);
  assert.equal(restarted.messageInput.value, 'last keystroke');
  assert.equal(restarted.replyTarget.id, 22);
  const restored = restarted.composerAttachmentDrafts.get(7)[0];
  assert.equal(await restored.file.text(), 'image');
  assert.equal(restored.file.name, 'photo.png');
  assert.equal(restored.previewUrl, 'blob:restored-photo.png');
  assert.equal(db.drafts.get('1:7').attachments[0].previewUrl, undefined);
});

test('navigation before cold-cache hydration cannot replace the durable offline draft with an empty composer', async () => {
  const original = harness();
  original.context.messageInput.value = 'Черновик, написанный без сети';
  original.context.replyTarget = { id: 22, body: 'Исходное сообщение', sender: 'Peer' };
  original.context.composerAttachmentDrafts.set(7, [{ id: 'offline-photo',
    file: new File(['original-photo'], 'offline.png', { type: 'image/png' }), kind: 'image' }]);
  await original.context.api.persistDraft();
  const journal = original.db.journal.get('takt.composer.text.1:7');
  const revision = original.db.drafts.get('1:7').revision;
  const writes = original.db.commits.filter(commit => commit.writes.length).length;

  const restarted = harness(original.db);
  restarted.context.cachedStartupLocalReady = false;
  restarted.context.serverState.chats.push({ id: 8 });
  const restoring = restarted.context.api.restoreComposerDrafts();
  assert.equal(restarted.context.messageInput.value, '');
  assert.equal(restarted.context.api.captureLocalComposer(), null);
  await restarted.context.api.persistDraft(7); // Leaving the cached chat before local data arrives.
  restarted.context.activeChatId = 8;
  await restarted.context.api.persistDraft(8); // Closing another chat must not create an empty journal either.
  assert.equal(original.db.journal.get('takt.composer.text.1:7'), journal);
  assert.equal(original.db.journal.has('takt.composer.text.1:8'), false);
  assert.equal(original.db.drafts.get('1:7').revision, revision);
  assert.equal(original.db.commits.filter(commit => commit.writes.length).length, writes);
  assert.equal(restarted.context.lastDraftOperation, undefined, 'Navigation must not queue a server-side draft deletion');

  await restoring;
  restarted.context.cachedStartupLocalReady = true;
  restarted.context.activeChatId = 7;
  restarted.context.api.applyDraft(7);
  assert.equal(restarted.context.messageInput.value, 'Черновик, написанный без сети');
  assert.equal(restarted.context.replyTarget.id, 22);
  assert.equal(await restarted.context.composerAttachmentDrafts.get(7)[0].file.text(), 'original-photo');
  restarted.context.messageInput.value += ' — продолжение';
  await restarted.context.api.persistDraft(7);
  assert.equal(original.db.drafts.get('1:7').body, 'Черновик, написанный без сети — продолжение');
  assert.equal(restarted.context.lastDraftOperation.method, 'PUT', 'Ordinary saving resumes after hydration');
});

test('Android picker-backed photos are detached before IndexedDB rejects them as InvalidBlob', async () => {
  const db = storage();
  const original = new File([Uint8Array.from([1, 2, 3, 4])], 'camera.jpg', { type: 'image/jpeg', lastModified: 123 });
  db.invalidBlobPredicate = (value) => value.attachments?.some((attachment) => attachment.file === original);
  const { context, status } = harness(db, 1, 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36');
  context.composerAttachmentDrafts.set(7, [{ id: 'camera-photo', file: original, kind: 'image' }]);
  await context.api.persistDraft();
  const stored = db.drafts.get('1:7').attachments[0].file;
  assert.notEqual(stored, original);
  assert.equal(stored.name, 'camera.jpg');
  assert.equal(stored.type, 'image/jpeg');
  assert.deepEqual([...new Uint8Array(await stored.arrayBuffer())], [1, 2, 3, 4]);
  assert.equal(status.hidden, true);
});

test('Android sends the detached photo from its durable outbox, not the picker-backed original', async () => {
  const db = storage();
  const original = new File(['camera-photo'], 'camera.jpg', { type: 'image/jpeg' });
  db.invalidBlobPredicate = (value) => value.file === original
    || value.pendingItems?.some((item) => item.file === original);
  const { context } = harness(db, 1, 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36');
  context.composerAttachmentDrafts.set(7, [{ id: 'camera-photo', file: original, kind: 'image' }]);
  await context.api.sendMessage();
  const queued = [...db.items.values()].find((item) => item.type === 'attachment');
  assert.ok(queued, 'The file remains durably queued after the composer clears');
  assert.notEqual(queued.file, original);
  assert.equal(await queued.file.text(), 'camera-photo');
  assert.equal(queued.volatile, undefined);
});

test('the composer accepts twenty photos across selections and queues one ordered album', async () => {
  const { context, db } = harness();
  const notices = [];
  const tones = [];
  Object.assign(context, {
    normalizedImageFile: value => value,
    mobileLayoutPreference: { matches: false },
    persistDraft: async () => {},
    showToast: (message, options) => { notices.push(message); tones.push(options?.tone); },
  });
  vm.runInContext(attachmentsSection('  const composerAttachmentLimit =', '  const attachmentControlSelector =')
    + 'const getChatId = () => activeChatId; globalThis.stageComposerFiles = stageComposerFiles;', context);
  const files = Array.from({ length: 22 }, (_, index) =>
    new File([String(index)], `photo-${index}.jpg`, { type: 'image/jpeg' }));
  assert.equal(context.stageComposerFiles(files.slice(0, 12)), true);
  assert.equal(context.stageComposerFiles(files.slice(12, 21)), true);
  assert.match(notices.at(-1), /20/);
  assert.equal(context.stageComposerFiles(files.slice(21)), false);
  assert.equal(notices.length, 2, 'Adding to a full album should also explain the limit');
  assert.deepEqual(tones, ['error', 'error']);
  await context.api.sendMessage();
  const uploads = [...db.items.values()].filter(item => item.type !== 'operation');
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].type, 'album');
  assert.deepEqual(Array.from(uploads[0].attachments, item => item.fileName),
    files.slice(0, 20).map(file => file.name));
});

test('switching quality skips stale encodes, reuses unchanged photos and preserves explicit original drops',async()=>{
  const {context}=harness(storage(),1,'Windows');
  const large=new Uint8Array(1024*1024);
  const files=['preset.jpg','original.jpg'].map(name=>new File([large],name,{type:'image/jpeg'}));
  files.push(new File(['small'],'small.jpg',{type:'image/jpeg'}),new File([large],'screen.png',{type:'image/png'}));
  files.push(new File([large],'restored.jpg',{type:'application/octet-stream'}));
  const attachments=files.map(file=>({id:file.name,file,kind:'image'}));attachments[1].compression=false;
  context.composerAttachmentDrafts.set(7,attachments);
  const encoded=[];
  Object.assign(context,{
    composerImagePreparationQueue:Promise.resolve(),preparedComposerUploadBlobs:new WeakSet(),
    prepareAttachmentForUpload:async(file,kind,_transcript,compression)=>{
      encoded.push([file.name,compression]);return {file,fileName:file.name,kind};
    },
  });
  vm.runInContext(uploadSource + 'globalThis.canCompressImage = window.TaktAttachmentUpload({}).canCompressImage;',context);
  vm.runInContext(attachmentsSection('  const warmComposerImages =','  const syncComposerAttachmentCount =')
    + 'const getChatId = () => activeChatId; const getCompression = () => compressUploads; globalThis.warmComposerImages = warmComposerImages;',context);
  for(const preset of ['balanced','detail','compact']){
    context.compressUploads=preset;context.warmComposerImages(7,attachments);
  }
  await context.composerImagePreparationQueue;
  assert.deepEqual(encoded.sort(),[['original.jpg',false],['preset.jpg','compact'],['restored.jpg','compact'],
    ['screen.png','balanced'],['small.jpg','balanced']]);
  const jobs=files.map(file=>context.composerImagePreparations.get(file));
  await Promise.all(jobs.map(job=>job.promise));
  context.compressUploads=false;
  context.warmComposerImages(7,attachments);
  await context.composerImagePreparationQueue;
  assert.deepEqual(encoded.slice(5),[['preset.jpg',false],['restored.jpg',false]]);
  for (const i of [1,2,3]) {
    assert.equal(context.composerImagePreparations.get(files[i]),jobs[i]);
    assert.equal(jobs[i].compression,false);
  }
});

test('Android can preview later photos while the first durable write waits, without parallel camera decodes or an early upload', async () => {
  const {context,db} = harness();
  const files = [1,2,3].map(n=>new File(['camera'],'capture-'+n+'.jpg',{type:'image/jpeg'}));
  const attachments = files.map(file=>({id:file.name,file,kind:'image'}));
  context.composerAttachmentDrafts.set(7, attachments);
  let finish, active = 0, peak = 0;
  const held = new Promise(resolve=>{finish=resolve;});
  Object.assign(context,{
    composerImagePreparationQueue:Promise.resolve(), preparedComposerUploadBlobs:new WeakSet(),
    durableAttachmentCopy:async item=>{await held;return item;},
    prepareAttachmentForUpload:async(file,kind)=>{
      active++; peak=Math.max(peak,active);
      await Promise.resolve();
      active--;
      return {file,fileName:file.name,kind,width:4032,height:3024,thumbnail:new Blob([file.name])};
    },
  });
  vm.runInContext(attachmentsSection('  const warmComposerImages =','  const syncComposerAttachmentCount =')
    + 'const getChatId = () => activeChatId; const getCompression = () => compressUploads; globalThis.warmComposerImages = warmComposerImages;',context);
  context.warmComposerImages(7,attachments);
  await tick();
  const jobs = files.map(file=>context.composerImagePreparations.get(file));
  assert.ok(jobs.every(job=>job.pending && job.result?.thumbnail));
  assert.equal(peak,1);
  const sending = context.api.sendMessage();
  await tick();
  assert.equal(db.items.size,0);
  finish();
  await sending;
  assert.equal([...db.items.values()].find(item=>item.type==='album').attachments.length,3);
});

test('sending two photos reuses both finished and ongoing attachment preparation', async () => {
  const { context, db } = harness(storage(), 1, 'Windows');
  const files = ['ready.jpg', 'pending.jpg'].map(name => new File(['photo'], name, { type: 'image/jpeg' }));
  const attachments = files.map(file => ({ id: file.name, file, kind: 'image' }));
  context.composerAttachmentDrafts.set(7, attachments);
  const prepared = [];
  let finishSecond;
  const secondCanFinish = new Promise(resolve => { finishSecond = resolve; });
  Object.assign(context, {
    composerImagePreparationQueue: Promise.resolve(), preparedComposerUploadBlobs: new WeakSet(),
    prepareAttachmentForUpload: async (file, kind) => {
      prepared.push(file.name);
      if (file.name === 'pending.jpg') await secondCanFinish;
      return { clientId: randomUUID(), file, fileName: file.name, kind, width: 360 };
    },
  });
  vm.runInContext(attachmentsSection('  const warmComposerImages =', '  const syncComposerAttachmentCount =')
    + 'const getChatId = () => activeChatId; const getCompression = () => compressUploads; globalThis.warmComposerImages = warmComposerImages;', context);
  context.warmComposerImages(7, attachments);
  await context.composerImagePreparations.get(files[0]).promise;
  const sending = context.api.sendMessage();
  await tick();
  assert.equal(db.items.size, 0);
  finishSecond();
  await sending;
  assert.deepEqual(prepared, ['ready.jpg', 'pending.jpg']);
  const album = [...db.items.values()].find(item => item.type === 'album');
  assert.deepEqual(Array.from(album.attachments, item => [item.fileName, item.width]), [['ready.jpg', 360], ['pending.jpg', 360]]);
});

test('Android starts reading a selected file before draft storage can invalidate its picker handle', async () => {
  const { context, db } = harness();
  let accessible = true;
  const file = new File(['picker bytes'], 'picked.jpg', { type: 'image/jpeg' });
  const read = file.arrayBuffer.bind(file);
  file.arrayBuffer = async () => {
    if (!accessible) throw new Error('Picker backing file disappeared');
    return read();
  };
  context.openClientDatabase = async () => { accessible = false; return db; };
  Object.assign(context, {
    normalizedImageFile: value => value,
    mobileLayoutPreference: { matches: false },
    persistDraft: context.api.persistDraft,
  });
  vm.runInContext(attachmentsSection('  const composerAttachmentLimit =', '  const attachmentControlSelector =')
    + 'const getChatId = () => activeChatId; globalThis.stageComposerFiles = stageComposerFiles;', context);
  assert.equal(context.stageComposerFiles([file]), true);
  await context.api.sendMessage();
  const queued = [...db.items.values()].find((item) => item.type === 'attachment');
  assert.equal(accessible, false);
  assert.equal(await queued.file.text(), 'picker bytes');
});

test('Android retries a failed Blob read with FileReader and sends the original bytes without an unreadable preview', async () => {
  const { context, db } = harness();
  const original = new File(['original bytes'], 'photo.jpg', { type: 'image/jpeg' });
  original.arrayBuffer = async () => { throw new Error('Blob arrayBuffer failed'); };
  const brokenPreview = new Blob(['preview']);
  brokenPreview.arrayBuffer = async () => { throw new Error('Preview is unavailable'); };
  context.FileReader = class {
    readAsArrayBuffer(value) {
      if (value === original) {
        Blob.prototype.arrayBuffer.call(value).then(bytes => { this.result = bytes; this.onload(); });
      } else {
        this.error = new Error('No backing file');
        this.onerror();
      }
    }
  };
  context.prepareAttachmentForUpload = async (file, kind) => ({
    clientId: randomUUID(), file, fileName: file.name, kind, preview: brokenPreview,
  });
  context.composerAttachmentDrafts.set(7, [{ id: 'photo', file: original, kind: 'image' }]);
  await context.api.sendMessage();
  const queued = [...db.items.values()].find((item) => item.type === 'attachment');
  assert.equal(await queued.file.text(), 'original bytes');
  assert.equal(queued.preview, null);
});

test('Android sends a readable large photo when temporary storage rejects its chunks', async () => {
  const { context, db, status } = harness();
  context.openClientDatabase = async (name) => {
    if (name === 'takt-blob-staging') {
      throw Object.assign(new Error('Disk full'), { name: 'QuotaExceededError' });
    }
    return db;
  };
  const file = new File([new Uint8Array(1024 * 1024 + 1).fill(73)], 'large.jpg', { type: 'image/jpeg' });
  context.composerAttachmentDrafts.set(7, [{ id: 'large-photo', file, kind: 'image', spoiler: true }]);
  context.messageInput.value = 'caption';
  await context.api.persistDraft();
  assert.match(status.textContent, /копию фото.*не закрывайте Такт/i);
  assert.doesNotMatch(status.textContent, /черновик/i);
  await context.api.sendMessage();
  const queued = [...context.outboxMemory.values()].find((item) => item.type === 'attachment');
  assert.equal(queued?.volatile, true);
  assert.equal(queued.body, 'caption');
  assert.equal(queued.spoiler, true);
  assert.equal(queued.file.size, file.size);
  assert.equal((new Uint8Array(await queued.file.slice(-1).arrayBuffer()))[0], 73);
  assert.equal(db.items.size, 0);
});

test('an unreadable Android photo keeps the draft editable so a replacement can be sent', async () => {
  const { context, status } = harness();
  const file = new File(['lost source'], 'picked.jpg', { type: 'image/jpeg' });
  file.arrayBuffer = async () => { throw new Error('Picker backing file disappeared'); };
  context.composerAttachmentDrafts.set(7, [{ id: 'unreadable', file, kind: 'image' }]);
  context.messageInput.value = 'keep this caption';
  await context.api.sendMessage();
  assert.match(status.textContent, /прочитать/);
  assert.equal(context.localComposerDrafts.get('1:7').pendingItems, undefined);
  assert.equal(context.outboxMemory.size, 0);
  const replacement = new File(['local copy'], 'picked.jpg', { type: 'image/jpeg' });
  context.composerAttachmentDrafts.set(7, [{ id: 'replacement', file: replacement, kind: 'image' }]);
  await context.api.sendMessage();
  const queued = [...context.outboxMemory.values()].find((item) => item.type === 'attachment');
  assert.equal(queued.body, 'keep this caption');
  assert.equal(await queued.file.text(), 'local copy');
});

test('Android read failure keeps the exact index through storage and preparation even when another file follows',async()=>{
  for(const kind of ['image','file']) {
    const {context,db,status}=harness();
    const bad = new File(['lost'],'b.jpg',{type:'image/jpeg'});
    bad.arrayBuffer=async()=>{throw new Error('expired access');};
    const files = [
      {id:'a',kind:'image',file:new File(['one'],'a.jpg',{type:'image/jpeg'})},
      {id:'b',kind:'image',file:bad},
      {id:'c',kind,file:new File(['three'],'c.jpg',{type:'image/jpeg'})},
    ];
    context.composerAttachmentDrafts.set(7,files);
    context.messageInput.value='Оставить подпись';
    await assert.rejects(context.api.persistDraft(),e=>e.code==='INVALID_LOCAL_FILE');
    const before = status.textContent;
    await context.api.sendMessage();
    assert.match(status.textContent,/прочитать фото №2\. Выберите его заново/i);
    assert.match(before,/прочитать фото №2\. Выберите его заново/i);
    assert.equal(context.messageInput.value,'Оставить подпись');
    assert.equal(db.items.size,0);
  }
});

test('InvalidBlob on another WebView is retried once with a detached file', async () => {
  const db = storage();
  const original = new File(['photo'], 'photo.jpg', { type: 'image/jpeg' });
  db.invalidBlobPredicate = (value) => value.attachments?.some((attachment) => attachment.file === original);
  const { context } = harness(db, 1, 'Desktop WebView');
  context.composerAttachmentDrafts.set(7, [{ id: 'photo', file: original, kind: 'image' }]);
  await context.api.persistDraft();
  assert.equal(await db.drafts.get('1:7').attachments[0].file.text(), 'photo');
  assert.equal(db.commits.filter((commit) => commit.name === 'drafts').length, 1);
});

test('a WebView that cannot persist any photo keeps send enabled and queues a direct in-memory upload', async () => {
  const db = storage();
  db.invalidBlobPredicate = (value) => Boolean(
    value.attachments?.some((attachment) => attachment.file instanceof Blob)
    || value.pendingItems?.some((item) => item.file instanceof Blob
      || item.attachments?.some((attachment) => attachment.file instanceof Blob))
  );
  const { context, status } = harness(db, 1, 'Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36');
  context.composerAttachmentDrafts.set(7, [{ id: 'legacy-photo', file: new File(['photo'], 'legacy.jpg', { type: 'image/jpeg' }), kind: 'image' }]);
  await context.api.persistDraft();
  assert.match(status.textContent, /копию фото.*не закрывайте Такт/i);
  assert.equal(context.localComposerDrafts.get('1:7').volatileAttachments, true);
  await context.api.sendMessage();
  const queued = [...context.outboxMemory.values()];
  assert.equal(queued.filter((item) => item.type === 'attachment').length, 1);
  assert.ok(queued.every((item) => item.volatile), 'The direct upload and its ordered draft cleanup stay in one volatile queue');
  assert.equal(context.messageInput.value, '');
  assert.equal(context.composerAttachmentDrafts.has(7), false);
  assert.equal(db.items.size, 0, 'A permanently broken Blob store receives no partial outbox batch');
  assert.equal((await context.api.listOutboxItems(1)).length, queued.length,
    'The sender can see volatile items even when an IndexedDB database exists');
  await context.api.putOutboxItem(queued[0], false);
  assert.equal(db.items.size, 0, 'Volatile progress updates never retry the broken Blob store');
  await context.api.deleteOutboxItem(queued[0], false);
  assert.equal(context.outboxMemory.has(queued[0].clientId), false);
});

test('removed files do not reappear from an older database snapshot', async () => {
  const { context, db } = harness();
  context.composerAttachmentDrafts.set(7, [{ id: 'file-1', file: new File(['a'], 'a.txt'), kind: 'file' }]);
  await context.api.persistDraft();
  context.composerAttachmentDrafts.delete(7); context.api.captureLocalComposer();
  const restarted = harness(db).context;
  await restarted.api.restoreComposerDrafts();
  assert.equal(restarted.composerAttachmentDrafts.has(7), false);
});

test('draft restoration is scoped to the signed-in account', async () => {
  const { context, db } = harness();
  context.messageInput.value = 'private account one'; await context.api.persistDraft();
  const other = harness(db, 2).context;
  await other.api.restoreComposerDrafts(); other.api.applyDraft(7);
  assert.equal(other.messageInput.value, '');
  assert.equal(other.localComposerDrafts.size, 0);
});

test('late server acknowledgement cannot mark a newer local draft clean', async () => {
  const { context } = harness();
  context.messageInput.value = 'first'; await context.api.persistDraft();
  const old = { ...context.lastDraftOperation, userId: 1 };
  context.messageInput.value = 'new text'; context.api.captureLocalComposer();
  context.api.markComposerDraftSynced(old);
  assert.equal(context.localComposerDrafts.get('1:7').dirty, true);
  assert.equal(context.savedDrafts, undefined);
  context.serverState.drafts = [{ chat_id: 7, body: 'stale server text' }];
  context.api.applyDraft(7); assert.equal(context.messageInput.value, 'new text');
});

test('unchanged input does not make an acknowledged draft dirty again', async () => {
  const { context } = harness();
  context.messageInput.value = 'text'; await context.api.persistDraft();
  context.api.markComposerDraftSynced({ ...context.lastDraftOperation, userId: 1 });
  const old = context.localComposerDrafts.get('1:7');
  assert.equal(old.dirty, false);
  assert.equal(context.api.captureLocalComposer(), old);
  await tick();
  context.lastDraftOperation = null;
  await context.api.persistDraft();
  assert.equal(context.lastDraftOperation, null);
});

test('hiding and reloading an untouched empty chat cannot delete a newer draft from another device', async () => {
  const { context, db } = harness();
  context.api.applyDraft(7);
  context.api.captureLocalComposer(); // pagehide
  await context.api.persistDraft(); // visibilitychange / native background
  assert.equal(db.journal.size, 0);
  assert.equal(db.drafts.size, 0);
  assert.equal(context.lastDraftOperation, undefined);
  const next = harness(db).context;
  next.serverState.drafts = [{ chat_id: 7, body: 'From the other phone' }];
  await next.api.restoreComposerDrafts();
  next.api.applyDraft(7);
  assert.equal(next.messageInput.value, 'From the other phone');
  await next.api.persistDraft();
  assert.equal(next.lastDraftOperation, undefined);
  assert.equal(db.journal.size, 0);
});

test('an applied remote draft is a clean baseline including the rendered reply, until a real edit or clear', async () => {
  const { context, db } = harness();
  context.serverState.drafts = [{ chat_id: 7, body: 'one', reply: { id: 32, quote: 'part' } }];
  context.conversationCache.set(7, { messages: [{id:32, body:'part of the reply', sender:'Author'}] });
  context.api.applyDraft(7);
  await context.api.persistDraft();
  assert.equal(context.lastDraftOperation, undefined);
  assert.equal(db.drafts.size, 0);
  context.replyTarget.quote = 'of the reply';
  await context.api.persistDraft();
  assert.equal(context.lastDraftOperation.payload.reply_quote, 'of the reply');
  context.api.markComposerDraftSynced({...context.lastDraftOperation, userId:1}, {event_cursor:14});
  context.lastDraftOperation = null;
  context.serverState.drafts = [{ chat_id: 7, body:'newer remote' }];
  context.api.applyDraft(7);
  await context.api.persistDraft();
  assert.equal(context.lastDraftOperation, null);
  context.messageInput.value = '**newer remote**';
  await context.api.persistDraft();
  assert.equal(context.lastDraftOperation.payload.body, '**newer remote**');
  context.messageInput.value = '';
  context.api.scheduleDraftSave();
  const offline = harness(db).context;
  offline.serverState.drafts = [{ chat_id: 7, body: 'newer remote' }];
  await offline.api.restoreComposerDrafts(); offline.api.applyDraft(7);
  assert.equal(offline.messageInput.value, '');
  await offline.api.persistDraft();
  assert.equal(offline.lastDraftOperation.method, 'DELETE');
  const clear = {...offline.lastDraftOperation, userId:1};
  offline.api.markComposerDraftSynced(clear, {event_cursor:16});
  offline.lastDraftOperation = null;
  await offline.api.persistDraft();
  assert.equal(offline.lastDraftOperation, null);
  assert.equal(offline.api.composerDraftEventIsCurrent(7, 15), false);
});

test('an untouched server reply still sends and clears the draft exactly once after acknowledgement', async () => {
  const { context } = harness();
  context.serverState.drafts = [{chat_id:7, body:'', reply:{id:31,quote:'selected'}}];
  context.api.applyDraft(7);
  await context.api.persistDraft();
  assert.equal(context.lastDraftOperation, undefined);
  await context.api.sendMessage();
  const items = [...context.outboxMemory.values()];
  assert.equal(items.find(item => item.type === 'text').reply.quote, 'selected');
  const clears = items.filter(item => item.operation === 'draft');
  assert.equal(clears.length, 1);
  assert.equal(clears[0].method, 'DELETE');
  context.api.markComposerDraftSynced(clears[0], {event_cursor:22});
  await context.api.persistDraft();
  assert.equal(context.lastDraftOperation, undefined);
});

test('an unpersisted revision remains retryable and an acknowledgement overtaking its retry stops the repeat', async () => {
  const { context, db } = harness();
  context.messageInput.value = 'keep me';
  db.failures.drafts = 1;
  await assert.rejects(context.api.persistDraft());
  const revision = context.localComposerDrafts.get('1:7').revision;
  await context.api.persistDraft();
  assert.equal(context.lastDraftOperation.draftRevision, revision);
  const operation = {...context.lastDraftOperation, userId:1};
  context.lastDraftOperation = null;
  const retry = context.api.persistDraft();
  context.api.markComposerDraftSynced(operation, {event_cursor:31});
  await retry;
  assert.equal(context.lastDraftOperation, null);
});

test('late saves from a retired session do not enqueue when the same account signs in again', async () => {
  const { context, db } = harness();
  const timers = [];
  context.window.setTimeout = fn => timers.push(fn);
  let release;
  context.draftSyncChains.set('1:7', new Promise(resolve => { release = resolve; }));
  context.messageInput.value = 'offline';
  context.api.scheduleDraftSave();
  const writing = context.api.persistDraft();
  const previous = context.localComposerDrafts.get('1:7');
  await context.api.waitForComposerWrites();
  context.api.invalidateComposerRestore(true);
  context.serverState = { current_user: { id: 2 }, chats: [{id:7}], drafts: [] };
  await context.api.restoreComposerDrafts(); context.api.applyDraft(7);
  assert.equal(context.messageInput.value, '');
  context.api.invalidateComposerRestore(true);
  context.serverState = { current_user: { id: 1 }, chats: [{id:7}], drafts: [] };
  await context.api.restoreComposerDrafts(); context.api.applyDraft(7);
  assert.equal(context.messageInput.value, 'offline');
  release();
  await writing;
  timers[0]();
  await tick(); await tick();
  assert.equal(context.lastDraftOperation, undefined);
  assert.equal(db.drafts.get(previous.key).body, 'offline');
  timers[1]();
  await context.api.waitForComposerWrites(); await tick();
  assert.equal(context.lastDraftOperation.draftRevision, previous.revision);
});

test('removing an applied reply without text sends an explicit clear but a remote clear is never echoed', async () => {
  const { context } = harness();
  context.serverState.drafts = [{chat_id:7, body:'', reply:{id:5,quote:'source'}}];
  context.api.applyDraft(7);
  context.clearReply();
  await context.api.persistDraft();
  assert.equal(context.lastDraftOperation.method, 'DELETE');
  context.api.markComposerDraftSynced({...context.lastDraftOperation, userId:1});
  context.serverState.drafts = [{chat_id:7, body:'other device'}];
  context.api.applyDraft(7);
  context.serverState.drafts = [];
  context.api.applyDraft(7);
  context.lastDraftOperation = null;
  await context.api.persistDraft();
  assert.equal(context.lastDraftOperation, null);
});

test('rehydrating an acknowledged attachment and reply with fresh source metadata does not resend a draft', async () => {
  const { context, db } = harness();
  context.composerAttachmentDrafts.set(7, [{id:3,kind:'image',file:new File(['x'], 'picture.jpg')}]);
  context.replyTarget = {id:5, body:'old', quote:'same'};
  await context.api.persistDraft();
  context.api.markComposerDraftSynced({...context.lastDraftOperation, userId:1});
  await context.api.waitForComposerWrites();
  const reloaded = harness(db).context;
  reloaded.conversationCache.set(7, {messages:[{id:5,body:'updated',sender:'Source'}]});
  await reloaded.api.restoreComposerDrafts();
  reloaded.api.applyDraft(7);
  assert.equal(reloaded.replyTarget.body,'updated');
  await reloaded.api.persistDraft();
  assert.equal(reloaded.lastDraftOperation, undefined);
  assert.equal(reloaded.composerAttachmentDrafts.get(7)[0].file.name, 'picture.jpg');
});

test('preparation produces one captioned album without a duplicate text message', async () => {
  const { context } = harness();
  const attachments = [1, 2].map((id) => ({ id, file: new File(['x'], `${id}.png`, { type: 'image/png' }), kind: 'image' }));
  const items = await context.api.prepareComposerItems({ userId: 1, chatId: 7, body: 'caption', reply: { id: 22 }, attachments });
  assert.equal(items.length, 1); assert.equal(items[0].type, 'album');
  assert.equal(items[0].body, 'caption'); assert.equal(items[0].reply.id, 22);
  assert.equal(items[0].attachments.length, 2);
});

test('cancelled preparation stops before enqueue and keeps the draft untouched', async () => {
  const { context } = harness();
  const snapshot = { userId: 1, chatId: 7, body: 'draft', reply: null, attachments: [{ id: 'a', file: new File(['a'], 'a.txt'), kind: 'file' }] };
  const preparation = { cancelled: true, index: 0, completed: 0, total: 1 };
  await assert.rejects(context.api.prepareComposerItems(snapshot, preparation), error => error.cancelled === true);
  assert.equal(snapshot.body, 'draft');
  assert.equal(snapshot.attachments.length, 1);
});

test('failure preparing any attachment retains the entire composer and queues nothing', async () => {
  const { context, db, retry } = harness();
  context.messageInput.value = 'caption';
  context.composerAttachmentDrafts.set(7, [1, 2].map((id) => ({ id, file: new File(['x'], `${id}.txt`), kind: 'file' })));
  context.prepareAttachmentForUpload = async (file, kind) => file.name === '2.txt' ? null : { clientId: randomUUID(), file, fileName: file.name, kind };
  await context.api.sendMessage();
  assert.equal(context.messageInput.value, 'caption');
  assert.equal(context.composerAttachmentDrafts.get(7).length, 2);
  assert.equal(db.items.size, 0);
  assert.equal(context.composerSendLocks.size, 0);
  assert.equal(retry.dataset.retrySend, 'true');
  assert.equal(retry.dataset.retryKey, '1:7');
  await context.api.persistDraft();
  assert.equal(retry.hidden, false);
});

test('outbox abort retains input and durable intent; retry reuses every message ID', async () => {
  const { context, db } = harness();
  context.messageInput.value = 'send once'; db.failures.items = 1;
  await context.api.sendMessage();
  assert.equal(context.messageInput.value, 'send once'); assert.equal(db.items.size, 0);
  assert.equal(db.drafts.get('1:7').attachments.length, 0);
  const ids = Array.from(db.drafts.get('1:7').pendingItems, (item) => item.clientId);
  await context.api.sendMessage();
  assert.deepEqual([...db.items.keys()], ids);
  assert.equal(context.messageInput.value, '');
  assert.equal(db.drafts.get('1:7').pendingItems, null);
});

test('restart after queue commit but before cleanup reuses IDs and preserves queue statuses', async () => {
  const { context, db } = harness();
  context.messageInput.value = 'recover once';
  db.onCommit = (name) => { if (name === 'items') db.failures.drafts = 1; };
  await context.api.sendMessage();
  const ids = [...db.items.keys()];
  assert.ok(db.drafts.get('1:7').pendingItems);
  db.items.get(ids[0]).status = 'sending'; db.onCommit = null;
  const restarted = harness(db).context;
  await restarted.api.restoreComposerDrafts(); restarted.api.applyDraft(7);
  assert.deepEqual([...db.items.keys()], ids);
  assert.equal(db.items.get(ids[0]).status, 'sending');
  assert.equal(restarted.messageInput.value, '');
  assert.equal(db.drafts.get('1:7').pendingItems, null);
});

test('sending cannot clear a different chat opened during preparation', async () => {
  const { context, db } = harness();
  context.messageInput.value = 'old chat text';
  let resume;
  context.composerAttachmentDrafts.set(7, [{ id: 'x', file: new File(['x'], 'x.txt'), kind: 'file' }]);
  context.prepareAttachmentForUpload = (file, kind) => new Promise((resolve) => { resume = () => resolve({ clientId: randomUUID(), file, fileName: file.name, kind }); });
  const send = context.api.sendMessage(); await tick();
  context.activeChatId = 8; context.messageInput.value = 'new chat text'; resume(); await send;
  assert.equal(context.messageInput.value, 'new chat text');
  assert.ok([...db.items.values()].every((item) => item.chatId === 7));
});

test('typing during send keeps only the newly appended draft, not the already queued message', async () => {
  const { context, db } = harness();
  context.messageInput.value = 'уже отправлено';
  context.composerAttachmentDrafts.set(7, [{ id: 'photo', file: new File(['image'], 'photo.png', { type: 'image/png' }), kind: 'image' }]);
  let resume;
  context.prepareAttachmentForUpload = (file, kind) => new Promise((resolve) => {
    resume = () => resolve({ clientId: randomUUID(), file, fileName: file.name, kind });
  });
  const sending = context.api.sendMessage(); await tick();
  context.messageInput.value += '\\';
  resume(); await sending; await tick();
  assert.equal(context.messageInput.value, '\\');
  assert.ok([...db.items.values()].some((item) => item.body === 'уже отправлено'));
  assert.equal(context.localComposerDrafts.get('1:7').body, '\\');
});

test('typing then navigating during photo preparation preserves the next draft across restart', async () => {
  const { context, db } = harness();
  context.serverState.chats.push({ id: 8 });
  context.messageInput.value = 'caption';
  context.composerAttachmentDrafts.set(7, [{ id: 'photo', file: new File(['photo'], 'photo.jpg'), kind: 'image' }]);
  let release;
  context.prepareAttachmentForUpload = (file, kind) => new Promise(resolve => {
    release = () => resolve({ clientId: randomUUID(), file, fileName: file.name, kind });
  });
  const send = context.api.sendMessage(); await tick();
  context.messageInput.value = 'caption next draft';
  context.api.captureLocalComposer(); await context.api.persistDraft(7);
  context.activeChatId = 8; context.api.applyDraft(8);
  release(); await send;
  assert.equal(db.drafts.get('1:7').body, ' next draft');
  assert.deepEqual([...db.items.values()].filter(item => item.type !== 'operation').map(item => item.body), ['caption']);
  const restored = harness(db).context;
  await restored.api.restoreComposerDrafts(); restored.api.applyDraft(7);
  assert.equal(restored.messageInput.value, ' next draft');
});

test('failed preparation retains all edited text even when its chat is no longer open', async () => {
  const { context, db } = harness();
  context.serverState.chats.push({ id: 8 });
  context.messageInput.value = 'caption';
  context.composerAttachmentDrafts.set(7, [{ id: 'photo', file: new File(['photo'], 'photo.jpg'), kind: 'image' }]);
  let reject;
  context.prepareAttachmentForUpload = () => new Promise((_, fail) => { reject = fail; });
  const send = context.api.sendMessage(); await tick();
  context.messageInput.value = 'caption edited';
  await context.api.persistDraft(7);
  context.activeChatId = 8; context.api.applyDraft(8);
  reject(new Error('Failed preparation')); await send;
  assert.equal(db.drafts.get('1:7').body, 'caption edited');
  assert.equal(db.items.size, 0);
});

test('parallel preparations own their state regardless of which chat completes first', async () => {
  for (const order of [['a.jpg', 'b.jpg'], ['b.jpg', 'a.jpg']]) {
    const { context, db } = harness(); context.serverState.chats.push({ id: 8 });
    const releases = new Map();
    context.prepareAttachmentForUpload = (file, kind) => new Promise(resolve => {
      releases.set(file.name, () => resolve({ clientId: randomUUID(), file, fileName: file.name, kind }));
    });
    context.messageInput.value = 'A';
    context.composerAttachmentDrafts.set(7, [{ id: 'a', file: new File(['A'], 'a.jpg'), kind: 'image' }]);
    const a = context.api.sendMessage(); await tick();
    await context.api.persistDraft(7); context.activeChatId = 8; context.api.applyDraft(8);
    context.messageInput.value = 'B';
    context.composerAttachmentDrafts.set(8, [{ id: 'b', file: new File(['B'], 'b.jpg'), kind: 'image' }]);
    const b = context.api.sendMessage(); await tick();
    const sends = { 'a.jpg': a, 'b.jpg': b };
    releases.get(order[0])(); await sends[order[0]];
    releases.get(order[1])(); await sends[order[1]];
    assert.deepEqual([...db.items.values()].filter(item => item.type !== 'operation').map(item => item.chatId).sort(), [7, 8]);
    assert.equal(context.composerSendLocks.size, 0);
    assert.equal(context.composerPreparationStates.size, 0);
  }
});

test('synchronous batch failure aborts all writes and failed puts never enter outbox memory', async () => {
  const { context, db } = harness();
  await assert.rejects(context.api.outboxStoreOperation('readwrite', (store) => { store.put({ clientId: 'one' }); throw new Error('clone failed'); }));
  await tick(); assert.equal(db.items.size, 0);
  db.failures.items = 1;
  await assert.rejects(context.api.putOutboxItem({ clientId: 'two', userId: 1 }));
  assert.equal(context.outboxMemory.size, 0);
});

test('cleanup of an older send intent cannot erase a newer draft', async () => {
  const { context, db } = harness();
  context.messageInput.value = 'old send'; db.failures.items = 1;
  await context.api.sendMessage();
  const intent = db.drafts.get('1:7');
  const newer = { key: '1:7', userId: 1, chatId: 7, body: 'new draft', reply: null, attachments: [], revision: 'newer', updatedAt: intent.updatedAt + 10, dirty: true };
  context.localComposerDrafts.set('1:7', newer);
  await context.api.writeComposerRecord(newer);
  db.journal.set('takt.composer.text.1:7', JSON.stringify({ ...newer, attachmentIds: [] }));
  await context.api.finishComposerTransfer(intent);
  assert.equal(context.localComposerDrafts.get('1:7').body, 'new draft');
  assert.equal(db.drafts.get('1:7').body, 'new draft');
  assert.equal(JSON.parse(db.journal.get('takt.composer.text.1:7')).body, 'new draft');
});

test('account switch during send preparation preserves the new account composer', async () => {
  const { context, db } = harness();
  context.messageInput.value = 'account one';
  context.composerAttachmentDrafts.set(7, [{ id: 'one', file: new File(['one'], 'one.txt'), kind: 'file' }]);
  let resume;
  context.prepareAttachmentForUpload = (file, kind) => new Promise((resolve) => { resume = () => resolve({ clientId: randomUUID(), file, fileName: file.name, kind }); });
  const send = context.api.sendMessage(); await tick();
  context.serverState.current_user.id = 2; context.messageInput.value = 'account two';
  context.composerAttachmentDrafts.set(7, [{ id: 'two', file: new File(['two'], 'two.txt'), kind: 'file' }]);
  resume(); await send;
  assert.equal(context.messageInput.value, 'account two');
  assert.equal(context.composerAttachmentDrafts.get(7)[0].id, 'two');
  assert.ok([...db.items.values()].every((item) => item.userId === 1));
});

test('a late restore cannot replace drafts after a newer startup has finished', async () => {
  const { context } = harness();
  const reads = [];
  context.indexedRequest = () => new Promise((resolve) => reads.push(resolve));
  const old = context.api.restoreComposerDrafts(); await tick();
  const latest = context.api.restoreComposerDrafts(); await tick();
  reads[1]([]); await latest;
  context.messageInput.value = 'fresh typing'; context.api.captureLocalComposer();
  reads[0]([{ key: '1:7', chatId: 7, userId: 1, body: 'stale', attachments: [], dirty: true }]); await old;
  assert.equal(context.localComposerDrafts.get('1:7').body, 'fresh typing');
});

test('new typing survives restart when cleanup of the previous send failed', async () => {
  const { context, db } = harness();
  context.messageInput.value = 'old message';
  db.onCommit = (name) => { if (name === 'items') db.failures.drafts = 1; };
  await context.api.sendMessage();
  const ids = [...db.items.keys()];
  assert.ok(db.drafts.get('1:7').pendingItems);
  context.messageInput.value = 'next message last keystroke';
  context.api.captureLocalComposer(); db.onCommit = null;
  const restarted = harness(db).context;
  await restarted.api.restoreComposerDrafts(); restarted.api.applyDraft(7);
  assert.equal(restarted.messageInput.value, 'next message last keystroke');
  assert.equal(db.drafts.get('1:7').body, 'next message last keystroke');
  assert.equal(db.drafts.get('1:7').pendingItems, null);
  assert.deepEqual([...db.items.keys()], ids);
});

test('changing only the photo spoiler updates the saved draft and prepared upload', async () => {
  const {context,db}=harness();
  const attachment={id:'spoiler-photo',file:new File(['image'],'photo.png',{type:'image/png'}),kind:'image'};
  context.composerAttachmentDrafts.set(7,[attachment]);await context.api.persistDraft();
  const before=context.api.captureLocalComposer();attachment.spoiler=true;
  await context.api.persistDraft();const after=context.api.captureLocalComposer();
  assert.notEqual(after.revision,before.revision);
  const restarted=harness(db).context;await restarted.api.restoreComposerDrafts();
  assert.equal(restarted.composerAttachmentDrafts.get(7)[0].spoiler,true);
  assert.equal((await context.api.prepareComposerItems(after))[0].spoiler,true);
});


test('acknowledged send rejects old draft events and snapshots but accepts a newer device draft', async () => {
  const { context } = harness();
  context.messageInput.value = 'Отправлено';
  await context.api.sendMessage();
  const deletion = [...context.outboxMemory.values()].find(item => item.operation === 'draft');
  context.api.markComposerDraftSynced(deletion, { event_cursor: 42 });
  assert.equal(context.api.composerDraftEventIsCurrent(7, 40), false);
  assert.equal(context.api.composerDraftEventIsCurrent(7, 42), false);
  assert.equal(context.api.composerDraftEventIsCurrent(7, 43), true);
  const stale = { current_user: { id: 1 }, chats: [{ id: 7 }], event_cursor: 41,
    drafts: [{ chat_id: 7, body: 'Отправлено' }] };
  context.api.preserveAcknowledgedDrafts(stale);
  assert.equal(stale.drafts.length, 0);
  const acknowledged = { chat_id: 8, body: 'Уже сохранено' };
  const unaffected = { chat_id: 9, body: 'Из нового снимка' };
  context.serverState.drafts = [acknowledged];
  context.api.markComposerDraftSynced({ operation: 'draft', userId: 1, chatId: 8, draftRevision: 'saved' }, { event_cursor: 42 });
  const batch = { ...stale, chats: [{ id: 7 }, { id: 8 }, { id: 9 }],
    drafts: [{ chat_id: 7, body: 'Отправлено' }, { chat_id: 8, body: 'Устарело' }, unaffected] };
  context.api.preserveAcknowledgedDrafts(batch);
  assert.deepEqual(Array.from(batch.drafts), [unaffected, acknowledged]);
  const fresh = { ...stale, event_cursor: 43, drafts: [{ chat_id: 7, body: 'На другом устройстве' }] };
  context.api.preserveAcknowledgedDrafts(fresh);
  context.serverState = fresh;
  context.api.applyDraft(7);
  assert.equal(context.messageInput.value, 'На другом устройстве');
  const otherAccount = { current_user: { id: 2 }, chats: [{ id: 7 }], event_cursor: 1, drafts: [{ chat_id: 7, body: 'Другой аккаунт' }] };
  context.api.preserveAcknowledgedDrafts(otherAccount);
  assert.equal(otherAccount.drafts.length, 1);
});

test('outgoing row renders after composer clears and collapses, while new typing is preserved', async () => {
  const { context } = harness();
  context.messageInput.value = 'Длинное сообщение';
  context.messageInput.style.height = '120px';
  const rendered = [];
  context.renderOutboxItem = () => rendered.push({ body: context.messageInput.value, height: context.messageInput.style.height });
  await context.api.sendMessage();
  assert.deepEqual(rendered, [{ body: '', height: 'auto' }]);
  context.messageInput.value = 'Следующее';
  context.prepareAttachmentForUpload = async () => {
    context.messageInput.value += ' новый черновик';
    return { clientId: randomUUID(), fileName: 'a.png', kind: 'image' };
  };
  context.composerAttachmentDrafts.set(7, [{ id: 'image', file: new File(['a'], 'a.png'), kind: 'image' }]);
  await context.api.sendMessage();
  assert.equal(rendered.at(-1).body, ' новый черновик');
  assert.equal(context.messageInput.value, ' новый черновик');
});

test('acknowledged edits and clears update the cold-start draft snapshot', async () => {
  const {context} = harness();
  for (const body of ['saved before reload', '']) {
    context.messageInput.value = body;
    await context.api.persistDraft();
    context.api.markComposerDraftSynced({...context.lastDraftOperation, userId:1});
    const saved = JSON.parse(context.savedDrafts);
    assert.deepEqual(saved.filter(d => d.chat_id === 7).map(d => d.body), body ? [body] : []);
  }
});

function setPhoto(context, id = 'a') {
  const file = new File(['photo'], id + '.jpg', {type:'image/jpeg'});
  context.composerAttachmentDrafts.set(7, [{id, file, kind:'image'}]);
  return file;
}

test('photo feedback: an acknowledged draft write is retried locally without a stuck draft warning or another send', async () => {
  const {context, db, status, retry} = harness();
  setPhoto(context);
  await context.api.persistDraft();
  const operation = {...context.lastDraftOperation, userId:1};
  context.lastDraftOperation = null;
  db.failures.drafts = 1;
  context.api.markComposerDraftSynced(operation);
  await context.api.waitForComposerWrites();
  assert.equal(status.hidden, true);
  assert.equal(retry.hidden, true);
  await context.api.persistDraft();
  assert.equal(db.drafts.get('1:7').dirty, false);
  assert.equal(context.lastDraftOperation, null);
  assert.equal(context.outboxMemory.size, 0);
});

test('photo feedback: cleanup after the outbox commit cannot claim that sending failed', async () => {
  const {context, db, status, retry} = harness();
  setPhoto(context);
  db.onCommit = name => { if (name === 'items') db.failures.drafts = 1; };
  await context.api.sendMessage();
  assert.equal(db.items.size, 2);
  assert.equal(status.hidden, true);
  assert.equal(retry.hidden, true);
  assert.equal(context.composerAttachmentDrafts.has(7), false);
  const op = [...db.items.values()].find(item => item.operation === 'draft');
  context.api.markComposerDraftSynced(op);
  await context.api.waitForComposerWrites();
  assert.equal(db.drafts.get('1:7').pendingItems, null);
  assert.equal(db.items.size, 2);
});

test('photo feedback: a late local failure respects the active chat and the latest selection', async () => {
  for (const mode of ['chat','remove','session']) {
    const {context,db,status,retry} = harness();
    setPhoto(context);
    db.invalidBlobPredicate = record => Boolean(record.attachments?.length);
    const saving = context.api.persistDraft();
    if (mode === 'chat') context.activeChatId = 8;
    if (mode === 'remove') { context.composerAttachmentDrafts.delete(7); context.api.captureLocalComposer(); }
    if (mode === 'session') context.api.invalidateComposerRestore(true);
    await saving;
    assert.equal(status.hidden, true, mode);
    assert.equal(retry.hidden, true, mode);
  }
});

test('photo feedback: changing the album quality clears the previous size error without discarding the photo or sending again', async () => {
  const {context,db,status,retry} = harness();
  const photo = setPhoto(context);
  const item = context.composerAttachmentDrafts.get(7)[0];
  item.compression = false;
  context.messageInput.value = 'Подпись';
  context.api.captureLocalComposer();
  context.api.showComposerSaveError({code:'ATTACHMENT_TOO_LARGE'},true,'1:7',1);
  assert.match(status.textContent,/100 МБ/);
  context.composerAttachmentDrafts.set(7,[{...item,compression:'compact'}]);
  await context.api.persistDraft();
  assert.equal(status.hidden,true);
  assert.equal(retry.hidden,true);
  assert.equal(context.messageInput.value,'Подпись');
  assert.equal(context.composerAttachmentDrafts.get(7)[0].file,photo);
  assert.equal(db.items.size,0);
});

test('photo feedback: removing a failed photo clears the old send action without sending the caption', async () => {
  const {context,db,status,retry} = harness();
  setPhoto(context);
  context.messageInput.value = 'keep this';
  context.prepareAttachmentForUpload = async () => null;
  await context.api.sendMessage();
  assert.match(status.textContent, /фото/i);
  assert.doesNotMatch(status.textContent, /черновик/i);
  assert.equal(retry.dataset.retrySend, 'true');
  await context.api.persistDraft();
  assert.equal(retry.hidden, false, 'background save must not dismiss a live send error');
  context.composerAttachmentDrafts.delete(7);
  await context.api.persistDraft();
  assert.equal(status.hidden, true);
  assert.equal(retry.hidden, true);
  assert.equal(db.items.size, 0);
  assert.equal(context.messageInput.value, 'keep this');
});

test('photo feedback: typing after dismissal keeps the same warning closed until the photo changes or saving recovers',async()=>{
  for (const fault of ['storage','caption']) {
    const {context,db,status,dismiss}=harness();
    setPhoto(context);
    let broken=true;
    db.invalidBlobPredicate=record=>broken && fault==='storage' && !!record.attachments?.length;
    context.enqueueOutboxOperation=async()=>{if (broken && fault==='caption') throw new Error('offline');};
    const type=async text=>{
      context.messageInput.value=text;
      const saving=context.api.persistDraft();
      if (fault==='caption' && broken) await assert.rejects(saving,/offline/);
      else await saving;
    };
    await type('Озеро');
    assert.equal(status.hidden,false,fault);
    dismiss();
    await type('Озеро вечером');
    assert.equal(status.hidden,true,fault+' reopened on caption edit');
    context.composerAttachmentDrafts.get(7).push({id:'second',kind:'image',file:new File(['b'],'b.jpg',{type:'image/jpeg'})});
    await type('Озеро вечером');
    assert.equal(status.hidden,false,'new photo must report the failure');
    dismiss();
    broken=false;
    await type('У озера');
    broken=true;
    await type('У озера снова');
    assert.equal(status.hidden,false,'a new outage must be visible');
  }
});

test('photo feedback: dismissal keeps photos and a fresh failed attempt can be shown again', async () => {
  const {context,status,retry,dismiss} = harness();
  setPhoto(context);
  context.prepareAttachmentForUpload = async () => {throw Object.assign(new Error('/local/device.jpg'), {code:'CLIENT_TIMEOUT'})};
  await context.api.sendMessage();
  assert.match(status.textContent,/фото/i);
  assert.doesNotMatch(status.textContent,/черновик|device|local/i);
  dismiss();
  assert.equal(status.hidden,true);assert.equal(retry.hidden,true);
  assert.equal(context.composerAttachmentDrafts.get(7).length,1);
  await context.api.sendMessage();
  assert.equal(status.hidden,false);
  assert.equal(retry.hidden,false);
});

test('photo feedback: the failed frame is identified, no partial album and no extra failure toast', async () => {
  const {context,status,db} = harness();
  setPhoto(context);
  context.composerAttachmentDrafts.get(7).push({id:'b',kind:'image',file:new File(['x'],'b.jpg',{type:'image/jpeg'})});
  context.prepareAttachmentForUpload = async (file,kind) => file.name === 'b.jpg' ? null : {file,kind};
  await context.api.sendMessage();
  assert.match(status.textContent,/подготовить фото №2\./i);
  assert.doesNotMatch(status.textContent,/черновик|альбом|из 2/i);
  assert.equal(db.items.size,0);
  assert.equal(context.composerAttachmentDrafts.get(7).length,2);
});

test('photo feedback: an auxiliary text journal quota does not prevent the full IndexedDB save', async () => {
  const {context,db,status} = harness();
  setPhoto(context);
  context.localStorage.setItem = () => {throw Object.assign(new Error('quota'),{name:'QuotaExceededError'})};
  await context.api.persistDraft(7,{localOnly:true});
  assert.equal(status.hidden,true);
  assert.equal(db.drafts.get('1:7').attachments.length,1);
});

test('photo feedback: failure to queue remote text sync cannot invalidate an already saved photo', async () => {
  for (const caption of ['', 'Набережная']) {
    const {context, db, status, retry} = harness();
    setPhoto(context);
    context.messageInput.value = caption;
    const enqueue = context.enqueueOutboxOperation;
    context.enqueueOutboxOperation = async () => { throw Object.assign(new Error('quota'), {name:'QuotaExceededError'}); };
    await assert.rejects(context.api.persistDraft(), /quota/);
    const record = db.drafts.get('1:7');
    assert.equal(record.attachments.length, 1);
    assert.equal(record.body, caption);
    assert.equal(record.dirty, true);
    assert.equal(context.localComposerDrafts.get('1:7').volatileAttachments, undefined);
    assert.equal(status.hidden, !caption);
    if (caption) {
      assert.match(status.textContent, /синхронизировать подпись/);
      assert.equal(retry.dataset.retrySend, 'false');
    }
    context.enqueueOutboxOperation = enqueue;
    await context.api.persistDraft();
    assert.equal(status.hidden, true);
    assert.equal(context.lastDraftOperation.draftRevision, record.revision);
  }
});

test('rapid photo edits share one queued database write without crossing the pending transfer boundary', async () => {
  const {context,db} = harness();
  setPhoto(context);
  const edits = ['balanced','detail',false].map(compression => {
    context.composerAttachmentDrafts.get(7)[0].compression = compression;
    return context.api.persistDraft();
  });
  const saved = context.api.captureLocalComposer();
  const intent = {...saved, pendingItems:[{clientId:'intent'}], updatedAt:saved.updatedAt + 1};
  const next = {...saved, updatedAt:intent.updatedAt + 1, body:'Следующая'};
  await Promise.all([...edits,context.api.writeComposerRecord(intent),context.api.writeComposerRecord(next)]);
  const committed = db.commits.filter(c=>c.name === 'drafts').map(c=>c.writes[0][1]);
  assert.equal(committed.length,3);
  assert.equal(committed[0].attachments[0].compression,false);
  assert.equal(committed[1].pendingItems[0].clientId,'intent');
  assert.equal(committed[2].body,'Следующая');
});

test('a picker result, remove or reorder cannot change the batch while preparing or waiting to retry the same transfer', () => {
  for (const phase of ['preparing', 'retry']) {
    const {context} = harness();
    const photo = new File(['a'], 'a.jpg', {type: 'image/jpeg'});
    const original = [{id: 'a', file: photo, kind: 'image'}, {id: 'b', file: photo, kind: 'image'}];
    context.composerAttachmentDrafts.set(7, original);
    const key = '1:7';
    if (phase === 'preparing') context.composerPreparationStates.set(key, {index: 1});
    else context.localComposerDrafts.set(key, {pendingItems: [{type: 'album'}], retryTransfer: true});
    Object.assign(context, {
      getChatId: () => 7, composerKey: () => key, mobileLayoutPreference: {matches: true},
      normalizedImageFile: file => file, dismissMobileKeyboard() {},
      persistDraft: async () => {}, getCompression: () => false,
    });
    vm.runInContext(attachmentsSource + 'globalThis.files = window.TaktComposerAttachments(globalThis);', context);
    assert.equal(context.files.stageComposerFiles([photo]), false, phase);
    for (const dataset of [{removeComposerAttachment:'a'}, {moveComposerAttachment:'a',direction:1}, {toggleSpoiler:'a'}]) {
      assert.equal(context.files.handleComposerAttachmentClick({target:{closest:()=>({dataset})}}), true);
      assert.equal(context.composerDraftAttachments(7), original);
      assert.equal(original[0].spoiler, undefined);
    }
  }
});

test('an interrupted album restored offline can be retried without blocking later chats, losing order or duplicating IDs', async () => {
  const {context, db} = harness();
  context.messageInput.value = 'album';
  context.composerAttachmentDrafts.set(7, ['a','b'].map(id => ({id, file:new File([id], id + '.jpg', {type:'image/jpeg'}),kind:'image'})));
  db.failures.items = 2;
  await context.api.sendMessage();
  const original = db.drafts.get('1:7');
  const ids = Array.from(original.pendingItems, item => item.clientId);
  db.drafts.set('1:8',{key:'1:8', userId:1, chatId:8, dirty:true, body:'later', attachments:[], updatedAt:12});
  const next = harness(db);
  next.context.serverState.chats.push({id:8});
  await next.context.api.restoreComposerDrafts();
  assert.equal(next.context.localComposerDrafts.get('1:8').body,'later');
  next.context.api.applyDraft(7);
  assert.equal(next.context.messageInput.value,'album');
  assert.equal(next.context.localComposerDrafts.get('1:7').retryTransfer,true);
  assert.deepEqual(Array.from(next.context.composerDraftAttachments(7), file => file.file.name), ['a.jpg','b.jpg']);
  assert.match(next.status.textContent,/фото/i);
  assert.equal(next.retry.dataset.retrySend, 'true');
  await next.context.api.sendMessage();
  assert.deepEqual([...db.items.keys()],ids);
  assert.equal(db.drafts.get('1:7').pendingItems,null);
  assert.equal(next.context.composerDraftAttachments(7).length,0);
});
