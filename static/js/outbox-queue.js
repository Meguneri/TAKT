(() => {
'use strict';

window.TaktOutboxQueue = ({
  app, tr, showToast, getState, getChatId, isPaused, getGeneration, canReachServer,
  retryAfterSeconds, sendOutboxItem, outboxChannel, outboxTabId, pendingSendsByChat, cancelledUploadIds, activeUploadRequests,
  optimisticMessagesByChat, failedSendsByChat, outboxOperationsByChat, conversationCache, messageArea,
  putOutboxItem, listOutboxItems, deleteOutboxItem, renderOutboxItem, removeOutboxVisual, registerOutboxOperation,
  removeOutboxOperation, applyConfirmedOutboxResponse, releaseOutboxPreview, prepareOutboxPreviewFrames,
  markComposerDraftSynced, recordOperationalMetric, uploadErrorDimension, loadState, openChat,
}) => {
  let outboxStorageErrorShown = false;
  let outboxFlushPromise = null;
  let outboxFlushWake = null;
  let outboxRestoreToken = 0;
  let outboxRetryTimer = 0;
  let outboxRetryAt = 0;
  let outboxFlushRequested = false;

  const retryDelay = (attempts) => Math.min(30000, 800 * (2 ** Math.min(5, Math.max(0, attempts - 1))));
  const transientOutboxError = (error) => !error.status || [408, 425, 429].includes(error.status) || error.status >= 500;
  // Keep transient sends visibly queued while a mobile connection settles.
  // After this threshold the retry control appears, but background retries continue.
  const TRANSIENT_ATTEMPT_LIMIT = 12;
  const scheduleOutboxFlush = (delay = 0) => {
    const target = Date.now() + Math.max(0, delay);
    if (outboxRetryAt && target >= outboxRetryAt) return;
    window.clearTimeout(outboxRetryTimer); outboxRetryAt = target;
    outboxRetryTimer = window.setTimeout(() => {
      outboxRetryAt = 0;
      if (outboxFlushPromise) { outboxFlushRequested = true; outboxFlushWake?.(); return; }
      void flushOutbox().then(() => { outboxStorageErrorShown = false; }).catch(() => {
        if (!outboxStorageErrorShown) showToast(tr('Очередь отправки временно недоступна. Сообщения сохранены; повторим попытку.', 'The outbox is temporarily unavailable. Saved messages will be retried.'));
        outboxStorageErrorShown = true;
        scheduleOutboxFlush(30000);
      });
    }, Math.max(0, delay));
  };

  const withOutboxLock = async (operation) => {
    if (navigator.locks?.request) {
      let result;
      await navigator.locks.request('takt-outbox-flush', { ifAvailable: true }, async (lock) => {
        if (lock) result = await operation(); else scheduleOutboxFlush(250);
      });
      return result;
    }
    const key = 'takt.outbox.lease';
    const now = Date.now();
    try {
      const lease = JSON.parse(localStorage.getItem(key) || 'null');
      if (lease?.expiresAt > now && lease.owner !== outboxTabId) { scheduleOutboxFlush(250); return undefined; }
      localStorage.setItem(key, JSON.stringify({ owner: outboxTabId, expiresAt: now + 120000 }));
      return await operation();
    } finally {
      try { const lease = JSON.parse(localStorage.getItem(key) || 'null'); if (lease?.owner === outboxTabId) localStorage.removeItem(key); } catch {}
    }
  };

  async function flushOutbox() {
    if (outboxFlushPromise) { outboxFlushWake?.(); return outboxFlushPromise; }
    if (isPaused() || !getState()?.current_user?.id || !canReachServer()) return null;
    const userId = Number(getState().current_user.id);
    const ownsSession = () => !isPaused() && Number(getState()?.current_user?.id) === userId;
    outboxFlushPromise = withOutboxLock(async () => {
      let changed = false;
      const blockedChats = new Set();
      const activeChats = new Map();
      const failures = [];
      let activeUploads = 0;
      const send = async (item) => {
        item.status = 'sending'; item.progress = ['attachment', 'album'].includes(item.type) ? Number(item.progress || 0) : 0;
        await putOutboxItem(item, false);
        if (!ownsSession()) return;
        if (item.type !== 'operation') renderOutboxItem(item);
        pendingSendsByChat.set(item.chatId, (pendingSendsByChat.get(item.chatId) || 0) + 1);
        let operationResponse;
        try {
          const response = await sendOutboxItem(item);
          if (!ownsSession()) return;
          markComposerDraftSynced(item, response);
          if (item.type !== 'operation') {
            removeOutboxVisual(item);
            applyConfirmedOutboxResponse(item, response);
          }
          await deleteOutboxItem(item, false);
          if (!ownsSession()) return;
          removeOutboxVisual(item);
          removeOutboxOperation(item);
          releaseOutboxPreview(item.clientId);
          changed = true;
          if (item.type === 'operation' && item.operation !== 'draft') operationResponse = response;
        } catch (error) {
          if (!ownsSession()) return;
          if (error.cancelled) return;
          if (['attachment', 'album'].includes(item.type)) {
            recordOperationalMetric('upload_error', uploadErrorDimension(error));
          }
          item.attempts = Number(item.attempts || 0) + 1;
          const retryable = transientOutboxError(error);
          item.autoRetry = retryable;
          if (item.type === 'operation' && !retryable) {
            await deleteOutboxItem(item, false); removeOutboxOperation(item); changed = true;
            showToast(error.message); blockedChats.add(item.chatId); return;
          }
          item.status = retryable && item.attempts < TRANSIENT_ATTEMPT_LIMIT ? 'queued' : 'failed';
          if (item.type === 'operation' && retryable) item.status = 'queued';
          if (item.type === 'attachment') item.uploadState = item.status;
          if (item.type === 'album' && item.attachments?.length) {
            const currentAttachment = item.attachments[Math.max(0, Number(item.uploadIndex || 1) - 1)];
            if (currentAttachment) currentAttachment.uploadState = item.status;
          }
          // Honour the server's Retry-After: a rate-limited upload retried after
          // 800 ms is just another wasted attempt against a closed window.
          const waitMs = Math.max(retryDelay(item.attempts), retryAfterSeconds(error.retryAfter) * 1000);
          item.error = error.message; item.nextAttemptAt = retryable ? Date.now() + waitMs : 0;
          await putOutboxItem(item, false); if (item.type !== 'operation') renderOutboxItem(item);
          if (!retryable) blockedChats.add(item.chatId);
          if (retryable) scheduleOutboxFlush(waitMs);
        } finally {
          const remaining = Math.max(0, (pendingSendsByChat.get(item.chatId) || 1) - 1);
          if (remaining) pendingSendsByChat.set(item.chatId, remaining); else pendingSendsByChat.delete(item.chatId);
        }
        // Keep newer taps queued above the confirmed row. A rendering error
        // here must never make the transport retry an acknowledged operation.
        if (operationResponse) applyConfirmedOutboxResponse(item, operationResponse);
      };
      // One ordered lane per chat. Two media uploads leave capacity for text in
      // other chats, including messages queued after this flush already began.
      try {
        while (ownsSession() && !failures.length) {
          let wake;
          const awakened = new Promise((resolve) => { wake = resolve; });
          outboxFlushWake = wake;
          const items = (await listOutboxItems(userId)).sort((left, right) => String(left.createdAt || '').localeCompare(String(right.createdAt || '')));
          if (!ownsSession()) break;
          const visitedChats = new Set(blockedChats);
          for (const item of items) {
            if (cancelledUploadIds.has(item.clientId)) continue;
            if (visitedChats.has(item.chatId) || (item.status === 'failed' && !item.autoRetry)) continue;
            visitedChats.add(item.chatId);
            if (activeChats.has(item.chatId)) continue;
            const retryIn = Number(item.nextAttemptAt || 0) - Date.now();
            if (retryIn > 0) { scheduleOutboxFlush(retryIn); continue; }
            const upload = ['attachment', 'album'].includes(item.type);
            if (activeChats.size >= 4 || (upload && activeUploads >= 2)) continue;
            if (upload) activeUploads += 1;
            const pending = send(item).catch((error) => { failures.push(error); }).finally(() => {
              activeChats.delete(item.chatId);
              if (upload) activeUploads -= 1;
            });
            activeChats.set(item.chatId, pending);
          }
          if (!activeChats.size) break;
          await Promise.race([...activeChats.values(), awakened]);
        }
      } finally {
        outboxFlushWake = null;
        // Do not release the cross-tab lock while a sibling lane still writes.
        await Promise.all(activeChats.values());
      }
      if (failures.length) throw failures[0];
      if (changed && ownsSession()) {
        outboxChannel?.postMessage({ type: 'settled', userId, source: outboxTabId });
        await loadState(true).catch(() => {});
        const refreshChatId = Number(getChatId());
        if (refreshChatId) await openChat(refreshChatId, true, app.classList.contains('chat-open')).catch(() => {});
      }
    }).finally(() => {
      outboxFlushPromise = null;
      if (outboxFlushRequested) { outboxFlushRequested = false; scheduleOutboxFlush(); }
    });
    return outboxFlushPromise;
  }

  const restoreOutbox = async () => {
    const userId = Number(getState()?.current_user?.id || 0);
    if (!userId) return;
    const token = ++outboxRestoreToken;
    const generation = getGeneration();
    const ownsRestore = () => token === outboxRestoreToken && generation === getGeneration()
      && Number(getState()?.current_user?.id || 0) === userId;
    const items = (await listOutboxItems(userId)).sort((left, right) => String(left.createdAt || '').localeCompare(String(right.createdAt || '')));
    if (!ownsRestore()) return;
    optimisticMessagesByChat.clear(); failedSendsByChat.clear(); outboxOperationsByChat.clear();
    for (const item of items) {
      if (item.status === 'sending') { item.status = 'queued'; item.nextAttemptAt = 0; await putOutboxItem(item, false); }
      if (!ownsRestore()) return;
      if (item.type === 'operation' && item.operation === 'draft') {
        const state = getState();
        const drafts = state.drafts || (state.drafts = []);
        const draftIndex = drafts.findIndex((draft) => draft.chat_id === item.chatId);
        if (item.method === 'DELETE') { if (draftIndex >= 0) drafts.splice(draftIndex, 1); }
        else {
          const draft = { chat_id: item.chatId, body: item.payload?.body || '', reply_to_id: item.payload?.reply_to_id || null, reply: item.reply || null, updated_at: item.createdAt };
          if (draftIndex >= 0) drafts[draftIndex] = draft; else drafts.push(draft);
        }
      }
      registerOutboxOperation(item);
      if (item.type !== 'operation') renderOutboxItem(item);
    }
  };

  const enqueueOutboxItem = async (item) => {
    // An already running flush can consume a durable item immediately.
    // Publish it only after its first visible frame is ready.
    await prepareOutboxPreviewFrames(item); await putOutboxItem(item);
    if (Number(getState()?.current_user?.id) !== Number(item.userId)) return;
    renderOutboxItem(item, true); scheduleOutboxFlush();
    if (Number(getChatId()) === Number(item.chatId) && conversationCache.get(Number(item.chatId))?.focus_message_id) {
      void openChat(item.chatId, false, true, true, 0);
    }
  };

  const reactionOperationWrites = new Map();
  const enqueueOutboxOperation = async ({ key, chatId, method, url, payload, operation, reply = null, draftRevision = null }) => {
    const userId = Number(getState().current_user.id);
    const item = {
      clientId: crypto.randomUUID(), coalesceKey: key || '', userId, chatId: Number(chatId || 0),
      type: 'operation', operation, method, url, payload, reply, draftRevision, createdAt: new Date().toISOString(),
      status: 'queued', attempts: 0, nextAttemptAt: 0,
    };
    // Protect the painted reaction from history/SSE while IndexedDB is still writing.
    if (operation === 'reaction') registerOutboxOperation(item);
    const writeKey = `${userId}:${key}`;
    const previous = operation === 'reaction' ? reactionOperationWrites.get(writeKey) : null;
    const persist = async () => {
      if (previous) await previous.catch(() => {});
      if (key) {
        const superseded = (await listOutboxItems(userId)).filter(candidate => candidate.coalesceKey === key && candidate.status !== 'sending');
        await Promise.all(superseded.map(async candidate => { await deleteOutboxItem(candidate, false); removeOutboxOperation(candidate); }));
      }
      await putOutboxItem(item);
      if (Number(getState()?.current_user?.id) !== userId) return;
      if (operation !== 'reaction') registerOutboxOperation(item);
      scheduleOutboxFlush();
    };
    const writing = persist();
    if (operation === 'reaction') reactionOperationWrites.set(writeKey, writing);
    try { await writing; }
    catch (error) { removeOutboxOperation(item); throw error; }
    finally { if (reactionOperationWrites.get(writeKey) === writing) reactionOperationWrites.delete(writeKey); }
  };

  const retryOutboxItem = async (clientId) => {
    cancelledUploadIds.delete(clientId);
    const item = (await listOutboxItems(Number(getState()?.current_user?.id || 0))).find((candidate) => candidate.clientId === clientId);
    if (!item) return;
    item.status = 'queued'; item.attempts = 0; item.nextAttemptAt = 0; item.error = ''; item.progress = 0; item.autoRetry = true;
    item.uploadState = 'queued'; item.uploadProgress = 0;
    item.attachments?.forEach((attachment) => {
      if (attachment.uploadState === 'sent') return;
      attachment.uploadState = 'queued'; attachment.uploadProgress = 0;
    });
    await putOutboxItem(item); renderOutboxItem(item); scheduleOutboxFlush();
  };

  const cancelOutboxItem = async (clientId) => {
    const items = await listOutboxItems(Number(getState()?.current_user?.id || 0));
    const item = items.find((candidate) => candidate.clientId === clientId);
    if (!item) return;
    cancelledUploadIds.add(clientId);
    activeUploadRequests.get(clientId)?.abort();
    item.status = 'failed'; item.autoRetry = false; item.error = tr('Отменено — можно повторить', 'Cancelled — ready to retry'); item.nextAttemptAt = 0;
    item.uploadState = 'failed';
    if (item.attachments?.length) {
      const current = item.attachments[Math.max(0, Number(item.uploadIndex || 1) - 1)];
      if (current) current.uploadState = 'failed';
    }
    await putOutboxItem(item); renderOutboxItem(item);
    void (outboxFlushPromise || Promise.resolve()).finally(() => cancelledUploadIds.delete(clientId)).catch(() => {});
  };

  const discardOutboxItem = async (clientId) => {
    const items = await listOutboxItems(Number(getState()?.current_user?.id || 0));
    const item = items.find((candidate) => candidate.clientId === clientId);
    if (!item) return;
    cancelledUploadIds.add(clientId);
    activeUploadRequests.get(clientId)?.abort();
    await deleteOutboxItem(item); removeOutboxVisual(item); releaseOutboxPreview(clientId);
    void (outboxFlushPromise || Promise.resolve()).finally(() => cancelledUploadIds.delete(clientId)).catch(() => {});
    messageArea.querySelector(`[data-message-id="pending-${clientId}"]`)?.remove();
    if (Number(getChatId()) === Number(item.chatId)) await openChat(item.chatId, true, false).catch(() => {});
  };

  return { scheduleOutboxFlush, flushOutbox, restoreOutbox, enqueueOutboxItem, enqueueOutboxOperation,
    retryOutboxItem, cancelOutboxItem, discardOutboxItem };
};
})();
