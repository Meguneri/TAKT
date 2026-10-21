(() => {
  'use strict';
  const key = 'takt.startup.account.v1';
  const epochKey = `${key}.epoch`;
  // This is display state only. Authentication, event cursors and live calls
  // always come from the server, never from this cache.
  const snapshot = (state) => {
    const user = state?.current_user;
    if (!Number.isSafeInteger(Number(user?.id)) || Number(user.id) < 1 || !Array.isArray(state.chats)) return null;
    return structuredClone({
      current_user: { id: Number(user.id), username: user.username, display_name: user.display_name, avatar: user.avatar, bio: user.bio },
      chats: state.chats, inbox: state.inbox || [], drafts: state.drafts || [], feeds: state.feeds || [],
      appearance: state.appearance || {}, session_count: state.session_count || 1,
      event_cursor: 0, calls: [], incoming_call: null,
    });
  };
  window.TaktStartupCache = {
    create({ storage, read, write }) {
      let generation = 0, writes = Promise.resolve();
      const marker = () => { try { return storage.getItem(key); } catch { return null; } };
      const epoch = () => { try { return storage.getItem(epochKey); } catch { return null; } };
      const invalidateEpoch = () => {
        try { storage.setItem(epochKey, `${Date.now()}:${Math.random()}`); } catch {}
      };
      return {
        key,
        clear(userId = null) {
          ++generation;
          invalidateEpoch();
          try { if (userId === null || Number(marker()) === Number(userId)) storage.removeItem(key); } catch {}
        },
        invalidate() { ++generation; },
        settled() { return writes.catch(() => {}); },
        async load() {
          const owner = marker(), version = generation, persistedEpoch = epoch();
          const userId = Number(owner);
          if (!Number.isSafeInteger(userId) || userId < 1) return null;
          try {
            const cached = await read(userId);
            if (version !== generation || persistedEpoch !== epoch() || marker() !== owner || Number(cached?.current_user?.id) !== userId) return null;
            return snapshot(cached);
          } catch { return null; }
        },
        save(state) {
          const cached = snapshot(state);
          if (!cached) return Promise.resolve();
          const version = generation, userId = cached.current_user.id;
          if (marker() && Number(marker()) !== userId) invalidateEpoch();
          const persistedEpoch = epoch();
          // Keep disk writes ordered; an older /state must not replace a newer
          // snapshot. Logout invalidates writes before they activate a cache.
          const pending = writes.catch(() => {}).then(async () => {
            if (version !== generation || persistedEpoch !== epoch()) return;
            await write(userId, cached);
            if (version !== generation || persistedEpoch !== epoch()) return;
            try { storage.setItem(key, String(userId)); } catch {}
          });
          writes = pending;
          return pending;
        },
      };
    },
  };
})();
