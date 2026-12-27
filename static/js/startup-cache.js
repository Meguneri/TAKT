(() => {
  'use strict';
  const key = 'takt.startup.account.v1';
  const epochKey = `${key}.epoch`;
  // This is display state only. Authentication, event cursors and live calls
  // always come from the server, never from this cache.
  const snapshot = (state, clone = true) => {
    const user = state?.current_user;
    if (!Number.isSafeInteger(Number(user?.id)) || Number(user.id) < 1 || !Array.isArray(state.chats)) return null;
    const result = {
      current_user: { id: Number(user.id), username: user.username, display_name: user.display_name, avatar: user.avatar, bio: user.bio },
      chats: state.chats, inbox: state.inbox || [], drafts: state.drafts || [], feeds: state.feeds || [],
      appearance: state.appearance || {}, session_count: state.session_count || 1,
      // The floor rejects expired offline history, but cannot advance replay.
      replay_floor: Number(state.replay_floor || 0), event_cursor: 0, calls: [], incoming_call: null,
    };
    if (!clone) return result;
    // The persisted snapshot is already restricted to JSON display data.
    return typeof structuredClone === 'function' ? structuredClone(result) : JSON.parse(JSON.stringify(result));
  };
  window.TaktStartupCache = {
    create({ storage, read, write }) {
      let generation = 0, writes = Promise.resolve(), sequence = 0, committed = null;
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
          const cached = snapshot(state, false);
          if (!cached) return Promise.resolve();
          const version = generation, userId = cached.current_user.id;
          if (marker() && Number(marker()) !== userId) invalidateEpoch();
          const persistedEpoch = epoch();
          const serialized = JSON.stringify(cached), ticket = ++sequence;
          // Keep disk writes ordered; an older /state must not replace a newer
          // snapshot. Logout invalidates writes before they activate a cache.
          const pending = writes.catch(() => {}).then(async () => {
            if (ticket !== sequence || version !== generation || persistedEpoch !== epoch()) return;
            if (committed?.serialized === serialized && committed.version === version
                && committed.epoch === persistedEpoch && Number(marker()) === userId) return;
            await write(userId, JSON.parse(serialized));
            if (version !== generation || persistedEpoch !== epoch()) return;
            try { storage.setItem(key, String(userId)); } catch {}
            committed = { serialized, version, epoch: persistedEpoch };
          });
          writes = pending;
          return pending;
        },
      };
    },
  };
})();
