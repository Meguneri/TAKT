(() => {
'use strict';

window.TaktComposerDrafts = ({
  app, tr, showToast, messageInput, messageTextLength, messageTextLimit, conversationCache, composerSendLocks,
  localComposerDrafts, composerAttachmentDrafts, draftSyncChains, openComposerDatabase, writeComposerRecord,
  waitForClientOperation, indexedRequest, composerStorageErrorCopy, attachmentStorageUnavailable,
  composerDraftAttachments, showReplyTarget, clearReply, enqueueOutboxOperation, startupCache, isLocalReady, getState, getChatId,
  getReplyTarget, getCommittedCursor, releaseComposerAttachment, renderComposerAttachments, finishComposerTransfer,
}) => {
  let composerHydratedUserId = null;
  let composerRestoreToken = 0;
  let applyingComposerDraft = false;
  let draftTimer = 0;
  const invalidateComposerRestore = (resetHydration = false) => {
    if (resetHydration) {
      composerHydratedUserId = null;
      window.clearTimeout(draftTimer);
    }
    ++composerRestoreToken;
  };

  const composerKey = (chatId, userId = getState()?.current_user?.id) => `${Number(userId)}:${Number(chatId)}`;
  const sameAdmission = (record, chat) => Number(record?.eventsAfter || 0) === Number(chat?.events_after || 0);
  const retireGroupDraft = (chatId, userId) => {
    const key = composerKey(chatId, userId);
    composerDraftCursors.delete(key);
    const record = localComposerDrafts.get(key);
    localComposerDrafts.delete(key);
    composerAttachmentDrafts.get(chatId)?.forEach(releaseComposerAttachment);
    composerAttachmentDrafts.delete(chatId);
    if (!record) return;
    // Replace only this admission's pending transfer, text and attachment
    // references. Do not leave a restartable send after posting is revoked.
    const empty = { key, userId, chatId, eventsAfter: record.eventsAfter, retired: true, body: '', reply: null,
      attachments: [], dirty: false, updatedAt: Math.max(Date.now(), Number(record.updatedAt || 0) + 1) };
    writeComposerJournal(empty);
    void writeComposerRecord(empty).catch(showComposerSaveError);
  };
  // A mutation acknowledgement can overtake both the event stream and a state
  // request. Fence only draft updates; unrelated realtime events must still run.
  const composerDraftCursors = new Map();
  const composerDraftEventIsCurrent = (chatId, cursor) => Number(cursor || 0) > Math.max(
    composerDraftCursors.get(composerKey(chatId)) || 0,
    getCommittedCursor() || 0);
  const preserveAcknowledgedDrafts = (nextState) => {
    const userId = Number(nextState.current_user?.id);
    const state = getState();
    if (Number(state?.current_user?.id) !== userId) return;
    const staleChatIds = new Set();
    const cursor = Number(nextState.event_cursor || 0);
    const groups = new Map();
    for (const chat of nextState.chats || []) {
      if (chat.kind === 'group' && !chat.feed_key) groups.set(Number(chat.id), chat);
      if (chat.current_role !== 'restricted' && cursor < (composerDraftCursors.get(composerKey(chat.id, userId)) || 0)) {
        staleChatIds.add(Number(chat.id));
      }
    }
    for (const prior of state.chats || []) {
      if (prior.kind !== 'group' || prior.feed_key) continue;
      const id = Number(prior.id), chat = groups.get(id);
      if (!chat || (chat.current_role === 'restricted' && prior.current_role !== 'restricted')
          || Number(prior.events_after || 0) !== Number(chat.events_after || 0)
          || Number(prior.history_after || 0) !== Number(chat.history_after || 0)) {
        staleChatIds.delete(id);
        retireGroupDraft(id, userId);
      }
    }
    if (!staleChatIds.size) return;
    const acknowledgedByChat = new Map();
    for (const draft of state.drafts || []) {
      const chatId = Number(draft.chat_id);
      if (staleChatIds.has(chatId) && !acknowledgedByChat.has(chatId)) acknowledgedByChat.set(chatId, draft);
    }
    nextState.drafts = (nextState.drafts || []).filter((draft) => !staleChatIds.has(Number(draft.chat_id)));
    for (const chatId of staleChatIds) {
      const acknowledged = acknowledgedByChat.get(chatId);
      if (acknowledged) nextState.drafts.push(acknowledged);
    }
  };

  const composerJournalKey = (key) => `takt.composer.text.${key}`;
  let volatileAttachmentWarningShown = false;
  const showVolatileAttachmentWarning = (sending = true) => {
    const copy = sending
      ? tr('Отправляем файл напрямую. Не закрывайте Такт до завершения.', 'Sending the file directly. Keep Takt open until it finishes.')
      : tr('Файл готов к отправке. Его копия не сохранится после закрытия Такта.', 'The file is ready to send. Its copy will not survive closing Takt.');
    const status = app.querySelector('[data-composer-save-status]');
    if (status) { status.hidden = false; status.textContent = copy; }
    app.querySelector('[data-composer-retry]')?.setAttribute('hidden', '');
    if (!sending || volatileAttachmentWarningShown) return;
    volatileAttachmentWarningShown = true;
    showToast(copy);
  };
  const showComposerSaveError = (error = null, retrySend = false, key = composerKey(getChatId())) => {
    if (key !== composerKey(getChatId())) return;
    const status = app.querySelector('[data-composer-save-status]');
    const retry = app.querySelector('[data-composer-retry]');
    if (retrySend !== true && retry && !retry.hidden && retry.dataset.retryKey === key && retry.dataset.retrySend === 'true') return;
    const copy = retrySend === true && error?.code !== 'INVALID_LOCAL_FILE' && !attachmentStorageUnavailable(error)
      ? error?.message || tr('Не удалось подготовить сообщение к отправке.', 'The message could not be prepared for sending.')
      : composerStorageErrorCopy(error);
    if (status) { status.hidden = false; status.textContent = copy; }
    if (retry) {
      retry.dataset.retryKey = key;
      retry.dataset.retrySend = String(retrySend === true);
      retry.hidden = false;
    }
  };
  const writeComposerJournal = (snapshot) => {
    try {
      const key = composerJournalKey(snapshot.key), raw = localStorage.getItem(key);
      const cached = writeComposerJournal.last;
      const previous = cached?.key === key && cached.raw === raw ? cached.value : JSON.parse(raw || 'null');
      if (previous?.updatedAt > snapshot.updatedAt || (snapshot.retired && previous
          && Number(previous.eventsAfter || 0) !== Number(snapshot.eventsAfter || 0))) return;
      const { attachments, pendingItems, ...text } = snapshot;
      const value = { ...text, attachmentIds: (attachments || []).map((attachment) => attachment.id) };
      const serialized = JSON.stringify(value);
      if (serialized !== raw) localStorage.setItem(key, serialized);
      writeComposerJournal.last = { key, raw: serialized, value };
    } catch (error) { showComposerSaveError(error); }
  };
  const captureLocalComposer = (chatId = getChatId(), { rendered = false } = {}) => {
    if (!isLocalReady()) return null;
    const userId = Number(getState()?.current_user?.id);
    chatId = Number(chatId);
    if (!userId || !chatId) return null;
    const chat = getState()?.chats?.find((item) => Number(item.id) === chatId);
    if (!chat || chat.read_only || chat.feed_key) return null;
    const key = composerKey(chatId, userId), previous = localComposerDrafts.get(key);
    if (chatId !== Number(getChatId())) return previous || null;
    const attachments = composerDraftAttachments(chatId);
    const reply = getReplyTarget();
    // pagehide and native backgrounding also capture untouched composers.
    // Only a previously populated draft can be deliberately cleared.
    if (!previous && !messageInput.value && !reply && !attachments.length) return null;
    const editing = previous?.editingDraft || previous;
    if (editing && editing.body === messageInput.value && JSON.stringify(editing.reply) === JSON.stringify(reply)
        && editing.attachments.length === attachments.length && editing.attachments.every((attachment, index) => attachment.id === attachments[index].id && Boolean(attachment.spoiler) === Boolean(attachments[index].spoiler) && attachment.compression === attachments[index].compression)) return previous;
    const snapshot = {
      key, userId, chatId, body: messageInput.value, reply: reply ? { ...reply } : null,
      ...(chat.kind === 'group' ? { eventsAfter: Number(chat.events_after || 0) } : {}),
      attachments: attachments.map(({ id, file, kind, spoiler, compression }) => ({ id, file, kind, spoiler, compression })),
      revision: crypto.randomUUID(), updatedAt: Math.max(Date.now(), (previous?.updatedAt || 0) + 1), dirty: !rendered,
    };
    if (previous?.pendingItems) {
      const pending = { ...previous, editingDraft: composerEditingDraft(snapshot), recoveredDraft: composerFollowingDraft(snapshot, previous), updatedAt: snapshot.updatedAt };
      localComposerDrafts.set(key, pending); writeComposerJournal(pending.recoveredDraft);
      return pending;
    }
    localComposerDrafts.set(key, snapshot);
    if (!rendered) writeComposerJournal(snapshot);
    return snapshot;
  };
  const restoreComposerDrafts = async () => {
    const userId = Number(getState()?.current_user?.id);
    if (!userId || composerHydratedUserId === userId) return;
    const token = ++composerRestoreToken;
    const database = await openComposerDatabase();
    if (!database) throw new Error('Local draft storage unavailable');
    const records = await waitForClientOperation(indexedRequest(database.transaction('drafts').objectStore('drafts').index('userId').getAll(userId)));
    if (Number(getState()?.current_user?.id) !== userId || token !== composerRestoreToken) return;
    // Filter both stores before merging. An older pending file transfer
    // must not replace a fresh text journal belonging to a later admission.
    const chats = new Map(getState().chats.map(chat => [Number(chat.id), chat]));
    const allowed = record => {
      const chat = chats.get(record.chatId);
      return !record.retired && chat && chat.current_role !== 'restricted' && sameAdmission(record, chat);
    };
    const merged = new Map(records.filter(allowed).map(record => [record.key, record]));
    try {
      for (let index = 0; index < localStorage.length; index += 1) {
        const journalKey = localStorage.key(index);
        if (!journalKey?.startsWith(`takt.composer.text.${userId}:`)) continue;
        let journal;
        try { journal = JSON.parse(localStorage.getItem(journalKey)); } catch { continue; }
        if (!journal || journal.userId !== userId || !Number.isSafeInteger(journal.chatId)
            || journal.key !== composerKey(journal.chatId, userId) || !allowed(journal)) continue;
        const stored = merged.get(journal.key);
        const attachments = (stored?.attachments || []).filter((attachment) => !Array.isArray(journal.attachmentIds) || journal.attachmentIds.includes(attachment.id));
        if (stored?.pendingItems && journal.updatedAt > stored.updatedAt) merged.set(journal.key, { ...stored, recoveredDraft: { ...journal, attachments } });
        else if (!stored?.pendingItems && (!stored || journal.updatedAt >= stored.updatedAt)) merged.set(journal.key, { ...stored, ...journal, attachments });
      }
    } catch { /* IndexedDB remains authoritative for files and pending sends. */ }
    composerAttachmentDrafts.forEach((attachments) => attachments.forEach(releaseComposerAttachment));
    composerAttachmentDrafts.clear(); localComposerDrafts.clear();
    for (const record of merged.values()) {
      if (Number(getState()?.current_user?.id) !== userId || token !== composerRestoreToken) return;
      const chat = getState().chats.find((item) => Number(item.id) === record.chatId);
      if (!chat || chat.current_role === 'restricted' || !sameAdmission(record, chat)) continue;
      if (record.reply?.id <= chat.history_after) record.reply = null;
      if (record.editingDraft?.reply?.id <= chat.history_after) record.editingDraft.reply = null;
      localComposerDrafts.set(record.key, record);
      if (record.pendingItems) await finishComposerTransfer(record);
      const restored = localComposerDrafts.get(record.key);
      if (restored?.attachments?.length) composerAttachmentDrafts.set(record.chatId, restored.attachments.map((attachment) => ({
        ...attachment, previewUrl: ['image', 'video'].includes(attachment.kind) ? URL.createObjectURL(attachment.file) : '',
      })));
    }
    if (token === composerRestoreToken) composerHydratedUserId = userId;
  };
  const markComposerDraftSynced = (item, response = {}) => {
    if (item.operation !== 'draft' || !item.draftRevision) return;
    const cursorKey = composerKey(item.chatId, item.userId);
    composerDraftCursors.set(cursorKey, Math.max(composerDraftCursors.get(cursorKey) || 0, Number(response.event_cursor || 0)));
    const key = composerKey(item.chatId, item.userId), current = localComposerDrafts.get(key);
    if (!current || current.revision !== item.draftRevision || current.pendingItems) return;
    const synced = { ...current, dirty: false };
    if (Number(getState()?.current_user?.id) === item.userId) {
      const drafts = (getState().drafts || []).filter((draft) => Number(draft.chat_id) !== item.chatId);
      if (item.method !== 'DELETE') drafts.push({ chat_id: item.chatId, body: current.body, reply: current.reply, updated_at: new Date(current.updatedAt).toISOString() });
      getState().drafts = drafts;
      // Clean drafts are restored from the startup snapshot before the next /state.
      void startupCache?.save(getState()).catch(() => {});
    }
    localComposerDrafts.set(key, synced); writeComposerJournal(synced);
    void writeComposerRecord(synced).catch(showComposerSaveError);
  };
  const persistDraft = async (chatId = getChatId(), {localOnly = false} = {}) => {
    const snapshot = captureLocalComposer(chatId);
    if (!snapshot || (!snapshot.dirty && !snapshot.pendingItems)) return;
    const restoreToken = composerRestoreToken;
    try {
      await writeComposerRecord(snapshot);
      if (localOnly) return;
      // Persist live edits during preparation/transfer locally. They must not
      // replace the already-sending remote draft until transfer completes.
      if (snapshot.pendingItems || composerSendLocks.has(snapshot.key)) return;
      // Keep an oversized draft durable on this device without letting a
      // server-side validation error replace or truncate the local text.
      if (messageTextLength(snapshot.body) > messageTextLimit) return;
      const previous = draftSyncChains.get(snapshot.key) || Promise.resolve();
      const sync = previous.catch(() => {}).then(async () => {
        const current = localComposerDrafts.get(snapshot.key);
        if (restoreToken !== composerRestoreToken || Number(getState()?.current_user?.id) !== snapshot.userId
            || !current?.dirty || current.revision !== snapshot.revision || current.pendingItems || composerSendLocks.has(snapshot.key)) return;
        const chat = getState()?.chats?.find(item => Number(item.id) === snapshot.chatId);
        if (!chat || chat.current_role === 'restricted' || !sameAdmission(snapshot, chat)
            || snapshot.reply?.id <= chat.history_after) return;
        const empty = !snapshot.body.trim() && !snapshot.reply?.id;
        await enqueueOutboxOperation({ key: `draft-${snapshot.userId}-${snapshot.chatId}`, chatId: snapshot.chatId,
          method: empty ? 'DELETE' : 'PUT', url: `/api/chats/${snapshot.chatId}/draft`, operation: 'draft',
          payload: empty ? undefined : { body: snapshot.body, reply_to_id: snapshot.reply?.id || null, reply_quote: snapshot.reply?.quote || '' }, reply: snapshot.reply, draftRevision: snapshot.revision });
      });
      draftSyncChains.set(snapshot.key, sync);
      void sync.finally(() => { if (draftSyncChains.get(snapshot.key) === sync) draftSyncChains.delete(snapshot.key); }).catch(() => {});
      await sync;
      if (Number(getState()?.current_user?.id) === snapshot.userId && localComposerDrafts.get(snapshot.key)?.revision === snapshot.revision && Number(getChatId()) === snapshot.chatId) {
        const retry = app.querySelector('[data-composer-retry]');
        if (retry?.dataset.retrySend !== 'true' || retry.dataset.retryKey !== snapshot.key) {
          app.querySelector('[data-composer-save-status]')?.setAttribute('hidden', ''); retry?.setAttribute('hidden', '');
        }
      }
    } catch (error) {
      if (snapshot.attachments?.length && attachmentStorageUnavailable(error)) {
        const current = localComposerDrafts.get(snapshot.key);
        if (current?.revision === snapshot.revision) localComposerDrafts.set(snapshot.key, { ...current, volatileAttachments: true });
        showVolatileAttachmentWarning(false);
        return;
      }
      showComposerSaveError(error, false, snapshot.key);
      throw error;
    }
  };

  const scheduleDraftSave = () => {
    if (applyingComposerDraft) return;
    const draft = captureLocalComposer();
    if (!draft || (!draft.dirty && !draft.pendingItems)) return;
    const restoreToken = composerRestoreToken;
    window.clearTimeout(draftTimer);
    draftTimer = window.setTimeout(() => {
      if (restoreToken === composerRestoreToken && Number(getState()?.current_user?.id) === draft.userId
          && localComposerDrafts.get(draft.key)?.revision === draft.revision) void persistDraft(draft.chatId).catch(() => {});
    }, 500);
  };

  const applyDraft = (chatId) => {
    const remote = (getState()?.drafts || []).find((item) => item.chat_id === chatId);
    const chat = getState()?.chats?.find(item => Number(item.id) === Number(chatId));
    const stored = localComposerDrafts.get(composerKey(chatId));
    const local = sameAdmission(stored, chat) ? stored : null;
    const draft = chat?.current_role === 'restricted' ? null
      : local && (local.dirty || local.pendingItems || local.attachments?.length) ? local.editingDraft || local : remote;
    applyingComposerDraft = true;
    try {
      messageInput.richEditor?.setOwner(`${Number(getState()?.current_user?.id)}:${Number(chatId)}`);
      messageInput.value = draft?.body || '';
      if (draft?.reply && !(draft.reply.id <= chat?.history_after)) {
        const source = (conversationCache.get(Number(chatId))?.messages || []).find(message => Number(message.id) === Number(draft.reply.id));
        showReplyTarget({...draft.reply, ...source, quote: draft.reply.quote || ''}, false);
      } else clearReply();
      messageInput.dispatchEvent(new Event('input'));
      renderComposerAttachments(chatId);
      // Compare future edits to the actual rendered text and reply. Keep this
      // clean baseline in memory so an explicit deletion still reaches the server.
      if (!local?.dirty && !local?.pendingItems && chat?.current_role !== 'restricted') {
        captureLocalComposer(chatId, { rendered: true });
      }
    } finally { applyingComposerDraft = false; }
    if (local?.dirty && !local.pendingItems) scheduleDraftSave();
  };

  const composerTextAfterSend = (current, sent) => {
    // The old body stays in the editable field while attachments are prepared.
    // Keystrokes during that wait append to it; only the suffix is a new draft.
    if (current === sent) return '';
    return sent && current.startsWith(sent) ? current.slice(sent.length) : current;
  };
  const composerEditingDraft = (editing) => ({ ...editing,
    attachments: editing.attachments.map(({id, kind, spoiler, compression}) => ({id, kind, spoiler, compression})),
  });
  const composerFollowingDraft = (editing, sent) => ({
    ...editing, body: composerTextAfterSend(editing.body, sent.body),
    reply: editing.reply?.id === sent.reply?.id ? null : editing.reply,
    attachments: (editing.attachments || []).filter(attachment => !(sent.sentAttachmentIds || (sent.attachments || []).map(item => item.id)).includes(attachment.id)),
    pendingItems: null, editingDraft: null, recoveredDraft: null, dirty: true,
  });

  return { composerKey, composerDraftEventIsCurrent, preserveAcknowledgedDrafts, writeComposerJournal, captureLocalComposer,
    restoreComposerDrafts, invalidateComposerRestore, markComposerDraftSynced, persistDraft, scheduleDraftSave, applyDraft,
    isApplyingComposerDraft: () => applyingComposerDraft, showComposerSaveError, showVolatileAttachmentWarning,
    composerTextAfterSend, composerEditingDraft, composerFollowingDraft };
};
})();
