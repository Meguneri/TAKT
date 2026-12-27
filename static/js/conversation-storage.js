(() => {
'use strict';

window.TaktConversationStorage = ({
  getState, openClientDatabase, indexedRequest, resetMediaAndViews,
  conversationCache, conversationDirty, conversationCacheLimit, mediaDimensionCache, mediaDimensionCacheLimit,
}) => {
  let conversationDatabasePromise = null;
  let conversationCacheUserId = null;
  let conversationHydrationGeneration = 0;

  const openConversationDatabase = () => {
    if (!window.indexedDB) return Promise.resolve(null);
    if (!conversationDatabasePromise) conversationDatabasePromise = openClientDatabase('takt-conversations', (database) => {
        if (!database.objectStoreNames.contains('snapshots')) {
          const snapshots = database.createObjectStore('snapshots', { keyPath: 'key' });
          snapshots.createIndex('userId', 'userId');
        }
        if (!database.objectStoreNames.contains('mediaDimensions')) {
          const dimensions = database.createObjectStore('mediaDimensions', { keyPath: 'key' });
          dimensions.createIndex('userId', 'userId');
        }
    }).catch(() => null);
    return conversationDatabasePromise;
  };

  const conversationSnapshotKey = (userId, chatId) => `${Number(userId)}:${Number(chatId)}`;
  const persistConversationSnapshot = async (payload) => {
    const state = getState();
    const userId = Number(state?.current_user?.id);
    const chatId = Number(payload?.chat?.id);
    if (!userId || !chatId) return;
    const historyAfter = Number(payload.chat.history_after || 0);
    const eventsAfter = Number(payload.chat.events_after || 0);
    // A preview can be appended to an old disk window while /state is
    // already newer. Only a history fetch can replace that window's cursor.
    const eventCursor = Number(payload.snapshotCursor ?? state.event_cursor ?? 0);
    const allowed = () => {
      const current = getState();
      const chat = current?.chats?.find(item => Number(item.id) === chatId);
      return chat && Number(current.current_user?.id) === userId
        && historyAfter === Number(chat.history_after || 0) && eventsAfter === Number(chat.events_after || 0)
        && eventCursor >= Number(current.replay_floor || 0);
    };
    if (!allowed()) return;
    if (payload.messages.length > 500) {
      const messages = payload.messages.slice(-500);
      payload = { ...payload, messages, next_before: messages[0].id };
    }
    const database = await openConversationDatabase();
    if (!database || !allowed()) return;
    const transaction = database.transaction('snapshots', 'readwrite');
    transaction.objectStore('snapshots').put({
      key: conversationSnapshotKey(userId, chatId), userId, chatId,
      eventCursor, historyAfter, eventsAfter,
      payload, updatedAt: Date.now(),
    });
    await new Promise((resolve) => {
      transaction.addEventListener('complete', resolve, { once: true });
      transaction.addEventListener('error', resolve, { once: true });
      transaction.addEventListener('abort', resolve, { once: true });
    });
    const count = await indexedRequest(database.transaction('snapshots').objectStore('snapshots').index('userId').count(userId)).catch(() => 0);
    if (count <= conversationCacheLimit) return;
    const records = await indexedRequest(database.transaction('snapshots').objectStore('snapshots').index('userId').getAll(userId)).catch(() => []);
    const stale = records.sort((left, right) => Number(right.updatedAt || 0) - Number(left.updatedAt || 0)).slice(conversationCacheLimit);
    if (!stale.length) return;
    const prune = database.transaction('snapshots', 'readwrite');
    stale.forEach((record) => prune.objectStore('snapshots').delete(record.key));
  };

  const persistMediaDimensions = async (key, width, height) => {
    const userId = Number(getState()?.current_user?.id);
    if (!userId || !key) return;
    const database = await openConversationDatabase();
    if (!database) return;
    database.transaction('mediaDimensions', 'readwrite').objectStore('mediaDimensions').put({
      key: `${userId}:${key}`, userId, mediaKey: key, width, height, updatedAt: Date.now(),
    });
  };

  const deletePersistedMediaDimensions = async (key) => {
    const userId = Number(getState()?.current_user?.id);
    if (!userId || !key) return;
    const database = await openConversationDatabase();
    if (!database) return;
    database.transaction('mediaDimensions', 'readwrite').objectStore('mediaDimensions').delete(`${userId}:${key}`);
  };

  const hydrateConversationCache = async (userId, chats, { priorityChatId = null } = {}) => {
    const normalizedUserId = Number(userId);
    if (!normalizedUserId || Number(getState()?.current_user?.id) !== normalizedUserId) return;
    const generation = ++conversationHydrationGeneration;
    if (conversationCacheUserId !== normalizedUserId) {
      resetMediaAndViews();
      conversationCacheUserId = normalizedUserId;
    }
    const current = () => generation === conversationHydrationGeneration
      && conversationCacheUserId === normalizedUserId && Number(getState()?.current_user?.id) === normalizedUserId;
    const database = await openConversationDatabase();
    if (!database || !current()) return;
    const chatIds = new Set((chats || []).map((chat) => Number(chat.id)));
    const eligible = (record) => record && Number(record.userId) === normalizedUserId && chatIds.has(Number(record.chatId))
      && Number(record.payload?.chat?.id) === Number(record.chatId)
      && Number(record.eventCursor || 0) >= Number(getState().replay_floor || 0)
      && getState().chats.some((chat) => Number(chat.id) === Number(record.chatId)
        && Number(record.historyAfter || 0) === Number(chat.history_after || 0)
        && Number(record.eventsAfter || 0) === Number(chat.events_after || 0))
      && !conversationCache.has(Number(record.chatId)) && !conversationDirty.has(Number(record.chatId));
    const restoreSnapshot = (record) => {
      if (current() && eligible(record) && conversationCache.size < conversationCacheLimit) {
        const payload = window.taktNativeNormalizeApiUrls?.(record.payload) || record.payload;
        conversationCache.set(Number(record.chatId), { ...payload, snapshotCursor: Number(record.eventCursor || 0) });
      }
    };
    const restoreRemaining = async () => {
      if (!current()) return;
      const snapshotsRequest = database.transaction('snapshots').objectStore('snapshots').index('userId').getAll(normalizedUserId);
      const dimensionsRequest = database.transaction('mediaDimensions').objectStore('mediaDimensions').index('userId').getAll(normalizedUserId);
      await Promise.all([
        indexedRequest(snapshotsRequest).then((snapshots) => {
          if (!current()) return;
          const slots = Math.max(0, conversationCacheLimit - conversationCache.size);
          if (!slots) return;
          const recentEntries = [...conversationCache];
          snapshots.filter(eligible)
            .sort((left, right) => Number(left.updatedAt || 0) - Number(right.updatedAt || 0))
            .slice(-slots).forEach(restoreSnapshot);
          // Old disk snapshots must stay behind already-used chats in the LRU.
          recentEntries.forEach(([key, payload]) => { conversationCache.delete(key); conversationCache.set(key, payload); });
        }).catch(() => {}),
        indexedRequest(dimensionsRequest).then((dimensions) => {
          if (!current()) return;
          const recentDimensions = dimensions
            .filter((record) => record.mediaKey && Number(record.width) > 0 && Number(record.height) > 0)
            .sort((left, right) => Number(left.updatedAt || 0) - Number(right.updatedAt || 0))
            .slice(-mediaDimensionCacheLimit);
          // Dimensions learned from newly loaded media take precedence over disk.
          const slots = Math.max(0, mediaDimensionCacheLimit - mediaDimensionCache.size);
          const recentEntries = [...mediaDimensionCache];
          if (slots) recentDimensions.filter((record) => !mediaDimensionCache.has(record.mediaKey)).slice(-slots).forEach((record) => {
            mediaDimensionCache.set(record.mediaKey, { width: Number(record.width), height: Number(record.height) });
          });
          recentEntries.forEach(([key, dimensions]) => { mediaDimensionCache.delete(key); mediaDimensionCache.set(key, dimensions); });
          if (dimensions.length > recentDimensions.length) {
            const retained = new Set(recentDimensions.map((record) => record.key));
            const prune = database.transaction('mediaDimensions', 'readwrite');
            dimensions.forEach((record) => {
              if (!retained.has(record.key) && !mediaDimensionCache.has(record.mediaKey)) prune.objectStore('mediaDimensions').delete(record.key);
            });
          }
        }).catch(() => {}),
      ]);
    };
    if (priorityChatId !== null) {
      // A point read lets the visible conversation and realtime start before a
      // large archive or image metadata has finished loading on a slow device.
      if (chatIds.has(Number(priorityChatId))) {
        const request = database.transaction('snapshots').objectStore('snapshots').get(conversationSnapshotKey(normalizedUserId, priorityChatId));
        restoreSnapshot(await indexedRequest(request).catch(() => null));
      }
      void restoreRemaining().catch(() => {});
      return;
    }
    await restoreRemaining();
  };


  const isConversationCacheOwner = (userId) => conversationCacheUserId === Number(userId);

  const resetConversationCacheOwner = () => {
    conversationCacheUserId = null;
    conversationHydrationGeneration++;
  };

  const resetConversationDatabase = () => { conversationDatabasePromise = null; };

  return { openConversationDatabase, persistConversationSnapshot, persistMediaDimensions, deletePersistedMediaDimensions,
    hydrateConversationCache, isConversationCacheOwner, resetConversationCacheOwner, resetConversationDatabase };
};
})();
