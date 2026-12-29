(() => {
'use strict';

window.TaktComposerSend = ({
  app, tr, showToast, messageInput, conversationCache, composerSendLocks, composerPreparationStates, composerImagePreparations,
  localComposerDrafts, draftSyncChains, outboxMemory, outboxChannel, outboxTabId, composerKey, captureLocalComposer,
  androidBlobStorage, durableBlobCopy, durableOutboxCopy, getDetachedBlobCopy, attachmentStorageUnavailable, composerStorageErrorCopy,
  writeComposerRecord, writeSettledComposerRecord = writeComposerRecord, writeComposerJournal, clearComposerFeedback,
  listOutboxItems, outboxStoreOperation, prepareOutboxPreviewFrames, scheduleOutboxFlush,
  renderOutboxItem, captureSendMotion, localTiming, showVolatileAttachmentWarning, showComposerSaveError, composerTextAfterSend, composerEditingDraft, composerFollowingDraft,
  clearReply, closeFloatingMenus, stopTyping, persistDraft, scheduleDraftSave, focusComposer, syncComposerState, syncComposerCharacterCount,
  messageTextLength, messageTextLimit, waitForClientOperation, openChat, getState, getChatId, getCompressUploads,
  prepareAttachmentForUpload, renderComposerAttachments, clearComposerAttachments, syncHotsComposerPreview,
}) => {
  const lostPostingAccess = snapshot => {
    if (snapshot.eventsAfter == null) return false;
    const state = getState();
    if (Number(state?.current_user?.id) !== snapshot.userId) return true;
    const chat = state.chats?.find(item => Number(item.id) === snapshot.chatId);
    return !chat || chat.read_only || Number(chat.events_after || 0) !== snapshot.eventsAfter;
  };
  const volatileAttachmentTransfer = (snapshot, error) => Boolean(
    snapshot?.pendingItems?.some((item) => ['attachment', 'album'].includes(item.type))
    && attachmentStorageUnavailable(error)
  );
  const prepareComposerItems = async (snapshot, preparation = null) => {
    const prepared = [];
    for (const [index, attachment] of snapshot.attachments.entries()) {
      if (preparation?.cancelled) { const error = new Error(tr('Подготовка отменена', 'Preparation cancelled')); error.cancelled = true; throw error; }
      if (preparation) {
        preparation.index = index + 1; preparation.completed = index; preparation.phase = 'preparing';
        if (Number(getChatId()) === snapshot.chatId) renderComposerAttachments(snapshot.chatId);
      }
      const warmed = attachment.kind === 'image' && composerImagePreparations.get(attachment.file);
      const compression = attachment.compression ?? getCompressUploads();
      const item = await waitForClientOperation((async () => {
        if (warmed && warmed.compression === compression && !warmed.failed) {
          const preparedImage = await warmed.promise;
          if (preparedImage) return { ...preparedImage, clientId: attachment.id };
        }
        // Resolve a failed picker read while the current frame is known.
        // Otherwise a later bulk copy attributes it to the last attachment.
        let file = attachment.file;
        if (androidBlobStorage) {
          try { file = await (getDetachedBlobCopy(file) || durableBlobCopy(file)); }
          catch (error) { if (!attachmentStorageUnavailable(error)) throw error; }
        }
        // The composer identifies a failed frame in place. Do not stack the
        // generic size toast over its retry and close actions.
        return prepareAttachmentForUpload(file, attachment.kind, '', compression, { quiet: attachment.kind === 'image' });
      })(), 30000);
      if (!item) {
        const error = new Error(tr('Не удалось подготовить вложение.', 'Could not prepare the attachment.'));
        if (attachment.file?.size > 100 * 1024 * 1024) error.code = 'ATTACHMENT_TOO_LARGE';
        throw error;
      }
      prepared.push({ ...item, spoiler: Boolean(attachment.spoiler) });
      if (preparation) preparation.completed = index + 1;
    }
    const isVisual = (item) => item.kind === 'image' || item.kind === 'video';
    const visual = prepared.filter(isVisual);
    const groups = visual.length > 1 ? [{ clientId: crypto.randomUUID(), type: 'album', attachments: visual }]
      : [];
    for (const item of prepared) {
      if (visual.length < 2 || !isVisual(item)) groups.push({ ...item, type: 'attachment' });
    }
    if (!groups.length) groups.push({ clientId: crypto.randomUUID(), type: 'text' });
    const body = snapshot.body.trim();
    return groups.map((item, index) => ({
      ...item, userId: snapshot.userId, chatId: snapshot.chatId,
      ...(snapshot.eventsAfter != null ? { eventsAfter: snapshot.eventsAfter } : {}),
      body: item.type === 'text' || (index === 0 && body) ? body : item.fileName || tr('Медиа', 'Media'),
      reply: index === 0 ? snapshot.reply : null, createdAt: new Date(Date.now() + index).toISOString(),
      status: 'queued', attempts: 0, nextAttemptAt: 0, progress: 0,
    }));
  };
  const prepareAndroidOutboxFiles = (items, transfer) => {
    if (!androidBlobStorage) return items;
    const copyBlob = async (blob, fileName) => {
      try { return await durableBlobCopy(blob, fileName); }
      catch (error) {
        if (!attachmentStorageUnavailable(error)) throw error;
        // The original can be streamed by the uploader if scratch storage fails.
        transfer.volatileTransfer = true;
        return blob;
      }
    };
    return Promise.all(items.map((item) => durableOutboxCopy(item, copyBlob)));
  };
  const finishComposerTransfer = async (snapshot, beforeRender = null, onVisible = null) => {
    const items = snapshot.pendingItems;
    if (!items?.length || lostPostingAccess(snapshot)) return;
    const existing = new Set((await listOutboxItems(snapshot.userId)).map((item) => item.clientId));
    const pendingAdditions = items.filter((item) => !existing.has(item.clientId));
    // The Android composer already detached picker-backed Files for its own
    // database. Reuse those verified copies in the outbox as well; otherwise
    // an InvalidBlob-prone original can survive into the native upload path.
    const additions = androidBlobStorage && !snapshot.volatileTransfer
      ? await prepareAndroidOutboxFiles(pendingAdditions, snapshot) : pendingAdditions;
    // A previous send may finish while this transfer is in progress. Its
    // flush must not discover a new photo before that photo can be painted.
    await Promise.all(additions.map(prepareOutboxPreviewFrames));
    if (lostPostingAccess(snapshot)) return;
    let queuedAdditions = additions;
    if (!snapshot.volatileTransfer) {
      try {
        await outboxStoreOperation('readwrite', (store) => {
          if (!store) throw new Error('Persistent outbox unavailable');
          additions.forEach((item) => store.put(item));
        });
      } catch (error) {
        if (!volatileAttachmentTransfer(snapshot, error)) throw error;
        snapshot.volatileTransfer = true;
      }
    }
    if (snapshot.volatileTransfer) {
      queuedAdditions = additions.map((item) => ({ ...item, volatile: true }));
      showVolatileAttachmentWarning(true, snapshot);
    }
    if (lostPostingAccess(snapshot)) return;
    queuedAdditions.forEach((item) => outboxMemory.set(item.clientId, item));
    const current = localComposerDrafts.get(snapshot.key);
    const recovered = current?.pendingItems && current.clearRevision === snapshot.clearRevision
      ? current.recoveredDraft || snapshot.recoveredDraft : snapshot.recoveredDraft;
    const cleared = recovered ? { ...recovered, pendingItems: null }
      : { ...snapshot, body: '', reply: null, attachments: [], pendingItems: null,
          editingDraft: null, recoveredDraft: null, sentAttachmentIds: null,
          revision: snapshot.clearRevision, dirty: true, updatedAt: snapshot.updatedAt };
    cleared.updatedAt = Math.max(snapshot.updatedAt, recovered?.updatedAt || 0, current?.pendingItems && current.clearRevision === snapshot.clearRevision ? current.updatedAt : 0) + 1;
    if (!cleared.body && !cleared.reply && !cleared.attachments.length) cleared.revision = snapshot.clearRevision;
    if (Number(getState()?.current_user?.id) === snapshot.userId && current?.clearRevision === snapshot.clearRevision && current?.pendingItems) localComposerDrafts.set(snapshot.key, cleared);
    writeComposerJournal(cleared);
    // Once the durable outbox is visible, render without another async gap:
    // otherwise cleanup can replay a stale queued row over an active upload.
    if (Number(getState()?.current_user?.id) === snapshot.userId) scheduleOutboxFlush();
    const settleSend = beforeRender && Number(getChatId()) === snapshot.chatId
      && queuedAdditions.length && captureSendMotion?.(queuedAdditions.find(item => item.type !== 'operation')?.clientId);
    beforeRender?.();
    if (Number(getState()?.current_user?.id) === snapshot.userId) {
      for (const item of queuedAdditions) {
        if (item.type === 'operation') continue;
        if (renderOutboxItem(item, true) && onVisible) { onVisible(); onVisible = null; }
      }
      if (settleSend) settleSend();
      outboxChannel?.postMessage({ type: 'changed', userId: snapshot.userId, source: outboxTabId });
    }
    // The outbox and transfer journal already protect this send. Cleanup may
    // finish later; recovery reuses every client_id instead of sending twice.
    await writeSettledComposerRecord(cleared);
  };
  const sendMessage = async () => {
    const chatId = Number(getChatId()), userId = Number(getState()?.current_user?.id);
    if (!chatId || !userId || composerSendLocks.has(composerKey(chatId))) return;
    const chat = getState()?.chats?.find((item) => Number(item.id) === chatId);
    if (!chat || chat.read_only || chat.feed_key) return;
    let snapshot = localComposerDrafts.get(composerKey(chatId));
    const retryingTransfer = Boolean(snapshot?.pendingItems);
    if (!snapshot?.pendingItems) snapshot = captureLocalComposer(chatId);
    if (!snapshot || (!retryingTransfer && !snapshot.body.trim() && !snapshot.reply?.id && !snapshot.attachments.length)) return;
    const sendingBody = messageInput.value;
    if (!retryingTransfer && messageTextLength(snapshot.body) > messageTextLimit) {
      syncComposerCharacterCount();
      showToast(tr('Сообщение длиннее 12000 символов', 'The message is longer than 12000 characters'));
      messageInput.focus({ preventScroll: true });
      return;
    }
    const onVisible = localTiming?.beginSend();
    composerSendLocks.add(snapshot.key); syncComposerState(); closeFloatingMenus(); stopTyping(chatId);
    let transferred = false;
    const preparation = { key: snapshot.key, chatId, index: 0, completed: 0, total: snapshot.attachments.length, phase: 'preparing', cancelled: false };
    composerPreparationStates.set(snapshot.key, preparation);
    try {
      await waitForClientOperation((draftSyncChains.get(snapshot.key) || Promise.resolve()).catch(() => {}));
      if (!snapshot.pendingItems) {
        if (Number(getChatId()) === chatId) renderComposerAttachments(chatId);
        const items = await prepareAndroidOutboxFiles(await prepareComposerItems(snapshot, preparation), preparation);
        preparation.phase = 'queuing';
        if (lostPostingAccess(snapshot)) return;
        if (preparation.cancelled) { const error = new Error(tr('Подготовка отменена', 'Preparation cancelled')); error.cancelled = true; throw error; }
        const clearRevision = crypto.randomUUID();
        items.push({ clientId: crypto.randomUUID(), userId, chatId, type: 'operation', operation: 'draft',
          ...(snapshot.eventsAfter != null ? { eventsAfter: snapshot.eventsAfter } : {}),
          method: 'DELETE', url: `/api/chats/${chatId}/draft`, draftRevision: clearRevision,
          coalesceKey: `draft-${userId}-${chatId}`, createdAt: new Date(Date.now() + items.length).toISOString(),
          status: 'queued', attempts: 0, nextAttemptAt: 0 });
        // Keep only the prepared durable files in the transfer record. Retaining
        // the original attachments here duplicates every photo in IndexedDB.
        if (Number(getState()?.current_user?.id) === userId && Number(getChatId()) === chatId) captureLocalComposer(chatId);
        const editing = localComposerDrafts.get(snapshot.key) || snapshot;
        snapshot = { ...snapshot, sentAttachmentIds: snapshot.attachments.map(item => item.id), attachments: [],
          editingDraft: composerEditingDraft(editing), recoveredDraft: composerFollowingDraft(editing, snapshot), pendingItems: items, clearRevision,
          volatileTransfer: preparation.volatileTransfer,
          updatedAt: Math.max(Date.now(), snapshot.updatedAt + 1, editing.updatedAt + 1) };
        if (Number(getState()?.current_user?.id) === userId) localComposerDrafts.set(snapshot.key, snapshot);
        try { if (!snapshot.volatileTransfer) await writeComposerRecord(snapshot); }
        catch (error) {
          if (!volatileAttachmentTransfer(snapshot, error)) throw error;
          snapshot = { ...snapshot, volatileTransfer: true };
        }
      }
      await finishComposerTransfer(snapshot, () => {
        transferred = true;
        if (Number(getState()?.current_user?.id) === userId) clearComposerAttachments(chatId);
        if (Number(getChatId()) === chatId && Number(getState()?.current_user?.id) === userId) {
          const remaining = composerTextAfterSend(messageInput.value, sendingBody);
          messageInput.value = retryingTransfer ? composerTextAfterSend(messageInput.value, snapshot.body) : remaining;
          if (!messageInput.value) { messageInput.style.height = 'auto'; clearReply(); }
          syncHotsComposerPreview();
          clearComposerFeedback();
          if (conversationCache.get(chatId)?.focus_message_id) void openChat(chatId, false, true, true, 0);
        }
      }, onVisible);
    } catch (error) {
      const current = localComposerDrafts.get(snapshot.key);
      if (!transferred && current?.pendingItems && current.clearRevision === snapshot.clearRevision) current.retryTransfer = true;
      if (error?.cancelled) {
        if (snapshot.key === composerKey(getChatId())) showToast(tr('Отправка отменена.', 'Sending cancelled.'));
      } else if (!transferred && snapshot.key === composerKey(getChatId()) && composerPreparationStates.get(snapshot.key) === preparation) {
        showComposerSaveError(error, true, snapshot.key, preparation.phase === 'preparing' ? preparation.index : 0);
      }
    }
    finally {
      if (composerPreparationStates.get(snapshot.key) === preparation) composerPreparationStates.delete(snapshot.key);
      composerSendLocks.delete(snapshot.key); syncComposerState();
      if (transferred && Number(getState()?.current_user?.id) === userId && Number(getChatId()) !== chatId) void persistDraft(chatId).catch(() => {});
      if (Number(getChatId()) === chatId && (transferred ? Boolean(messageInput.value) : messageInput.value !== sendingBody)) scheduleDraftSave();
      if (Number(getChatId()) === chatId) { renderComposerAttachments(chatId); focusComposer(); }
    }
  };

  return { prepareComposerItems, finishComposerTransfer, sendMessage };
};
})();
