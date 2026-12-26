/* Device and account appearance preferences, including offline and cross-window saves. */
(() => {
'use strict';

window.TaktAppearanceSync = ({
  getState, currentTheme, normalizeMessageColor, themeSequence, messageColorSequence,
  setTheme, setMessageColor, requestJson, showToast, tr,
}) => {
  let appearanceSyncUserId = null;
  let appearanceDirty = false;
  let appearanceSaveRunning = null;
  let appearanceSaveTimer = 0;
  let appearanceRetryMs = 1000;

  const currentAppearance = () => ({
    theme: currentTheme(),
    message_color: normalizeMessageColor(document.documentElement.dataset.messageColor || 'auto'),
  });
  let appearanceIntentSequence = 0;
  let appearanceLiveIntent = '';
  const appearanceWindowId = globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2);

  const pendingAppearanceKey = (userId) => `takt.appearance-pending.v1:${userId}`;
  const deviceAppearanceKey = (userId) => `takt.appearance-device.v1:${userId}`;
  const scopeKey = userId => 'takt.appearance-scope.v1:' + userId;
  // Capture ownership before startup saves the incoming account snapshot.
  const previous = (() => {
    try {
      return {userId:Number(localStorage.getItem('takt.startup.account.v1')),
        theme:localStorage.getItem('takt.theme'), message_color:localStorage.getItem('takt.message-color')};
    } catch { return {}; }
  })();
  const readDeviceAppearance = (userId) => {
    try {
      const value = JSON.parse(localStorage.getItem(deviceAppearanceKey(userId)) || 'null');
      return themeSequence.includes(value?.theme) && messageColorSequence.includes(value?.message_color)
        ? { theme: value.theme, message_color: value.message_color } : null;
    } catch { return null; }
  };
  const syncAppearanceScopeControl = (userId) => {
    const control = document.querySelector?.('[data-appearance-scope]');
    if (control) control.value = readDeviceAppearance(userId) ? 'device' : 'account';
  };
  const setAppearanceScope = (scope) => {
    const userId = Number(getState()?.current_user?.id || 0);
    if (!userId || !['device', 'account'].includes(scope)) return false;
    try {
      localStorage.setItem(scopeKey(userId),scope);
      if (scope === 'device') {
        localStorage.setItem(deviceAppearanceKey(userId), JSON.stringify(currentAppearance()));
        localStorage.removeItem(pendingAppearanceKey(userId));
        appearanceDirty = false;
        window.clearTimeout(appearanceSaveTimer); appearanceSaveTimer = 0;
      } else {
        localStorage.removeItem(deviceAppearanceKey(userId));
        scheduleAppearanceSave();
      }
    } catch { syncAppearanceScopeControl(userId); return false; }
    syncAppearanceScopeControl(userId);
    return true;
  };
  // A state request started before PATCH can finish after it. Keep the last
  // acknowledged revision per account, including across a process restart.
  const appearanceRevisionKey = (userId) => `takt.appearance-revision.v1:${userId}`;
  const appearanceRevisionValue = (appearance) => {
    const text = String(appearance?.updated_at || '');
    const milliseconds = Date.parse(text) || 0;
    if (milliseconds <= 0) return 0;
    // Flask timestamps have microseconds; Date.parse discards the last three
    // digits. Preserve them so delayed state cannot look as new as our choice.
    const fraction = text.match(/\.(\d+)(?:Z|[+-]\d{2}:?\d{2})$/i)?.[1] || '';
    return milliseconds * 1000 + Number((fraction + '000000').slice(3, 6));
  };
  const readAcknowledgedAppearance = (userId) => {
    try {
      const value = JSON.parse(localStorage.getItem(appearanceRevisionKey(userId)) || 'null');
      return themeSequence.includes(value?.theme) && messageColorSequence.includes(value?.message_color)
        && Date.parse(value?.updated_at) > 0 ? value : null;
    } catch { return null; }
  };
  const appearanceRevision = (userId) => {
    return appearanceRevisionValue(readAcknowledgedAppearance(userId));
  };
  const rememberAppearanceRevision = (userId, appearance) => {
    const revision = appearanceRevisionValue(appearance);
    if (revision > appearanceRevision(userId)) {
      try { localStorage.setItem(appearanceRevisionKey(userId), JSON.stringify({
        theme: appearance.theme, message_color: appearance.message_color, updated_at: appearance.updated_at,
      })); } catch {}
    }
  };
  const readPendingAppearance = (userId) => {
    try {
      const value = JSON.parse(localStorage.getItem(pendingAppearanceKey(userId)) || 'null');
      if (!themeSequence.includes(value?.theme) || !messageColorSequence.includes(value?.message_color)) return null;
      return {
        theme: value.theme, message_color: value.message_color,
        fields: Array.isArray(value.fields) && value.fields.length && value.fields.every(field => ['theme', 'message_color'].includes(field))
          ? value.fields : ['theme', 'message_color'],
        rebase_fields: Array.isArray(value.rebase_fields) && value.rebase_fields.length
          && value.rebase_fields.every(field => ['theme', 'message_color'].includes(field)) ? value.rebase_fields : [],
        base_appearance: themeSequence.includes(value.base_appearance?.theme)
          && messageColorSequence.includes(value.base_appearance?.message_color)
          ? {theme: value.base_appearance.theme, message_color: value.base_appearance.message_color} : null,
        expected_updated_at: Object.hasOwn(value, 'expected_updated_at') ? value.expected_updated_at
          : readAcknowledgedAppearance(userId)?.updated_at || getState()?.appearance?.updated_at || null,
        intent_id: String(value.intent_id || ''),
      };
    } catch { return null; }
  };
  const persistPendingAppearance = (userId, desired = currentAppearance()) => {
    if (!userId) return;
    try { localStorage.setItem(pendingAppearanceKey(userId), JSON.stringify(desired)); } catch {}
  };
  const acknowledgePendingAppearance = (userId, desired) => {
    const pending = readPendingAppearance(userId);
    // An older request must not erase a newer choice made while it was saving.
    if (pending?.theme !== desired.theme || pending?.message_color !== desired.message_color
        || (pending.intent_id && pending.intent_id !== desired.intent_id)) return false;
    try { localStorage.removeItem(pendingAppearanceKey(userId)); } catch {}
    return true;
  };

  const flushAppearanceSave = async () => {
    appearanceSaveTimer = 0;
    const userId = Number(getState()?.current_user?.id || 0);
    if (readDeviceAppearance(userId)) { appearanceDirty = false; return; }
    if (!userId || !appearanceDirty || appearanceSaveRunning) return;
    const queued = readPendingAppearance(userId);
    let desired = queued || { ...currentAppearance(), fields: ['theme', 'message_color'],
      expected_updated_at: readAcknowledgedAppearance(userId)?.updated_at || getState()?.appearance?.updated_at || null, intent_id: '' };
    const canRebase = appearanceLiveIntent === `${userId}:${desired.intent_id}`;
    if (canRebase) appearanceLiveIntent = '';
    appearanceDirty = false;
    const save = {};
    appearanceSaveRunning = save;
    const active = () => appearanceSaveRunning === save && Number(getState()?.current_user?.id || 0) === userId;
    let failed = false;
    let settledElsewhere = false;
    let applied = true;
    try {
      let result;
      try {
        result = await requestJson('/api/preferences/appearance', { method: 'PATCH', body: JSON.stringify(desired) });
      } catch (conflict) {
        const latest = conflict.appearance;
        if (conflict.status !== 409 || conflict.code !== 'APPEARANCE_CONFLICT'
            || !themeSequence.includes(latest?.theme) || !messageColorSequence.includes(latest?.message_color)) throw conflict;
        if (!active()) return;
        rememberAppearanceRevision(userId, latest);
        const pending = readPendingAppearance(userId);
        const sameIntent = pending?.intent_id === desired.intent_id;
        // A new revision is not necessarily a conflicting choice: another
        // device may have changed only color, or saved the same values again.
        // Compare against the persisted base so offline/restarted edits retain
        // unchanged fields without overwriting genuinely newer remote choices.
        const unchangedFields = desired.base_appearance
          ? desired.fields.filter(field => latest[field] === desired.base_appearance[field]) : [];
        const freshFields = canRebase ? (desired.rebase_fields.length ? desired.rebase_fields : desired.fields) : [];
        const fields = [...new Set([...freshFields, ...unchangedFields])];
        if (fields.length && sameIntent && !readDeviceAppearance(userId)) {
          desired = { ...desired, fields, theme: fields.includes('theme') ? desired.theme : latest.theme,
            message_color: fields.includes('message_color') ? desired.message_color : latest.message_color,
            expected_updated_at: latest.updated_at, base_appearance: {theme: latest.theme, message_color: latest.message_color} };
          persistPendingAppearance(userId, desired);
          result = await requestJson('/api/preferences/appearance', { method: 'PATCH', body: JSON.stringify(desired) });
        } else {
          if (sameIntent) { acknowledgePendingAppearance(userId, desired); appearanceDirty = false; }
          applied = false;
          result = { appearance: latest };
        }
      }
      if (!active()) return;
      // A reload can interrupt the body after HTTP 200. requestJson then
      // returns an empty object. Retain the intent until a valid reply arrives.
      if (!themeSequence.includes(result?.appearance?.theme)
          || !messageColorSequence.includes(result?.appearance?.message_color)
          || (appearanceRevision(userId) && !appearanceRevisionValue(result.appearance))) {
        throw Error('Incomplete appearance acknowledgement');
      }
      rememberAppearanceRevision(userId, result.appearance);
      const acknowledged = readAcknowledgedAppearance(userId);
      const effective = acknowledged && appearanceRevisionValue(acknowledged) >= appearanceRevisionValue(result.appearance)
        ? acknowledged : result.appearance;
      getState().appearance = effective;
      if (!acknowledgePendingAppearance(userId, desired) && applied && acknowledged
          && acknowledged.updated_at === result.appearance.updated_at) {
        // Another selection was queued while this PATCH was in flight. A
        // restart loses in-memory rebase privileges. Record our confirmed
        // intermediate write as its base, never a conflicting remote choice.
        const next = readPendingAppearance(userId);
        if (next && next.intent_id !== desired.intent_id && next.expected_updated_at === desired.expected_updated_at) {
          persistPendingAppearance(userId, { ...next, expected_updated_at: acknowledged.updated_at,
            base_appearance: {theme: acknowledged.theme, message_color: acknowledged.message_color} });
        }
      }
      if (!readPendingAppearance(userId) && !appearanceDirty && !readDeviceAppearance(userId)) {
        // A matching acknowledgement must not skip the user's active reveal.
        if (currentTheme() !== effective.theme) setTheme(effective.theme, { animate: false, persist: true, sync: false });
        setMessageColor(effective.message_color, { persist: true, sync: false });
      }
      appearanceRetryMs = 1000;
    } catch {
      if (active() && !readDeviceAppearance(userId)) {
        // A newer save in another window may have already consumed this queue.
        // Its success survives our older request failing: retrying a fallback
        // whole pair here would publish this window's stale untouched fields.
        settledElsewhere = Boolean(queued && !readPendingAppearance(userId));
        appearanceDirty = !settledElsewhere;
        failed = !settledElsewhere;
      }
    } finally {
      // A reply from before logout cannot unlock another session's writer.
      if (active()) {
        appearanceSaveRunning = null;
        if (settledElsewhere) syncAppearanceFromState(getState().appearance);
        if (appearanceDirty && !appearanceSaveTimer) {
          const delay = failed ? appearanceRetryMs : 0;
          appearanceRetryMs = failed ? Math.min(15000, appearanceRetryMs * 2) : 1000;
          appearanceSaveTimer = window.setTimeout(flushAppearanceSave, delay);
        }
      }
    }
  };

  const scheduleAppearanceSave = ({ markDirty = true, delay = 180, desired = currentAppearance(), fields = ['theme', 'message_color'], userInitiated = true } = {}) => {
    const userId = Number(getState()?.current_user?.id || 0);
    const local = readDeviceAppearance(userId);
    if (local) {
      // Local mode neither queues account PATCHes nor lets a remote snapshot
      // replace this device's selection. Persist before animated DOM changes.
      // Another live window can still display the previous pair. Only the
      // field explicitly changed here may replace that window's saved choice.
      const next = { ...local };
      for (const field of fields) next[field] = desired[field];
      try { localStorage.setItem(deviceAppearanceKey(userId), JSON.stringify(next)); } catch {}
      appearanceDirty = false;
      window.clearTimeout(appearanceSaveTimer); appearanceSaveTimer = 0;
      return;
    }
    if (markDirty) {
      if (userInitiated && userId) {
        try { localStorage.setItem(scopeKey(userId), 'account'); } catch {}
      }
      appearanceDirty = true;
      // The signed Windows updater replaces the process. Keep an unsent theme
      // per account until PATCH succeeds, so its old server snapshot cannot
      // replace the saved background on the first launch of the new version.
      const previous = readPendingAppearance(userId);
      const merged = { ...desired };
      for (const field of previous?.fields || []) {
        if (!fields.includes(field)) merged[field] = previous[field];
      }
      const intentId = `${Date.now()}:${appearanceWindowId}:${++appearanceIntentSequence}`;
      const freshFields = previous && appearanceLiveIntent === `${userId}:${previous.intent_id}` ? previous.rebase_fields : [];
      persistPendingAppearance(userId, { ...merged, fields: [...new Set([...(previous?.fields || []), ...fields])],
        rebase_fields: [...new Set([...freshFields, ...fields])],
        base_appearance: previous?.base_appearance || (previous ? null : readAcknowledgedAppearance(userId) || getState()?.appearance || null),
        expected_updated_at: previous ? previous.expected_updated_at
          : readAcknowledgedAppearance(userId)?.updated_at || getState()?.appearance?.updated_at || null,
        intent_id: intentId });
      appearanceLiveIntent = userInitiated ? `${userId}:${intentId}` : '';
    }
    window.clearTimeout(appearanceSaveTimer);
    appearanceSaveTimer = 0;
    if (!getState()?.current_user?.id || appearanceSaveRunning) return;
    appearanceSaveTimer = window.setTimeout(flushAppearanceSave, delay);
  };

  const syncAppearanceFromState = (appearance) => {
    const userId = Number(getState()?.current_user?.id || 0);
    if (!userId) return;
    const firstSync = appearanceSyncUserId !== userId;
    if (firstSync) {
      if (appearanceSyncUserId) resetAppearanceSync();
      appearanceSyncUserId = userId;
      appearanceDirty = false;
      appearanceRetryMs = 1000;
      window.clearTimeout(appearanceSaveTimer);
      appearanceSaveTimer = 0;
    }
    // Older native clients saved an unscoped pair in addition to the account
    // revision. Migrate a local difference once, without publishing it to peers.
    const shell = document.documentElement.dataset;
    if (firstSync && shell.appShell === 'native' && shell.shellVersion && previous.userId === userId
        && themeSequence.includes(previous.theme) && !readPendingAppearance(userId) && !readDeviceAppearance(userId)) {
      try {
        const known = readAcknowledgedAppearance(userId) || appearance;
        if (!localStorage.getItem(scopeKey(userId)) && themeSequence.includes(known?.theme)) {
          const color = messageColorSequence.includes(previous.message_color) ? previous.message_color : 'auto';
          const different = previous.theme !== known.theme || color !== known.message_color;
          if (different) localStorage.setItem(deviceAppearanceKey(userId), JSON.stringify({theme:previous.theme,message_color:color}));
          localStorage.setItem(scopeKey(userId),different ? 'device' : 'account');
        }
      } catch {}
    }
    syncAppearanceScopeControl(userId);
    const validRemote = themeSequence.includes(appearance?.theme) && messageColorSequence.includes(appearance?.message_color);
    if (validRemote) rememberAppearanceRevision(userId, appearance);
    const acknowledged = readAcknowledgedAppearance(userId);
    // Equal revisions are immutable, including native cache snapshots and an
    // acknowledgement already received by another window of this account.
    const effective = acknowledged && (!validRemote || appearanceRevisionValue(appearance) <= appearanceRevisionValue(acknowledged))
      ? acknowledged : validRemote ? appearance : null;
    const local = readDeviceAppearance(userId);
    if (local) {
      // Read the shared device choice on every refresh, not only at startup.
      // Account revisions still advance above for a later return to sync mode.
      if (currentTheme() !== local.theme) setTheme(local.theme, { animate: false, persist: true, sync: false });
      setMessageColor(local.message_color, { persist: true, sync: false });
      appearanceDirty = false;
      window.clearTimeout(appearanceSaveTimer); appearanceSaveTimer = 0;
      return;
    }
    const pending = readPendingAppearance(userId);
    if (firstSync && (pending || effective)) {
      // This account has completed migration even on its first install,
      // when no startup marker or legacy pair was present yet.
      try { localStorage.setItem(scopeKey(userId), 'account'); } catch {}
    }
    if (pending) {
      // A different live window can own an unsent edit. Overlay only its changed
      // fields; untouched fields must follow the latest acknowledged revision.
      const visible = { ...(effective || pending) };
      for (const field of pending.fields) visible[field] = pending[field];
      if (currentTheme() !== visible.theme) setTheme(visible.theme, { animate: false, persist: true, sync: false });
      setMessageColor(visible.message_color, { persist: true, sync: false });
      // Recover pending delivery after restart, but observing another live
      // window's edit must not create a fresh intent or take over its writer.
      if (firstSync) appearanceDirty = true;
      if (appearanceDirty && !appearanceSaveRunning && !appearanceSaveTimer) scheduleAppearanceSave({ markDirty: false });
      return;
    }
    if (appearanceDirty || appearanceSaveRunning) {
      if (appearanceDirty && !appearanceSaveRunning && !appearanceSaveTimer) scheduleAppearanceSave({ markDirty: false });
      return;
    }
    if (!effective) {
      scheduleAppearanceSave({ userInitiated: false });
      return;
    }
    const remoteTheme = effective.theme, remoteColor = effective.message_color;
    if (currentTheme() !== remoteTheme) setTheme(remoteTheme, { animate: false, persist: true, sync: false });
    setMessageColor(remoteColor, { persist: true, sync: false });
  };

  document.querySelector?.('[data-appearance-scope]')?.addEventListener('change', (event) => {
    if (!setAppearanceScope(event.target.value)) {
      showToast(tr('Не удалось сохранить настройку оформления.', 'Could not save the appearance setting.'));
    }
  });

  globalThis.window?.addEventListener?.('storage', (event) => {
    const userId = Number(getState()?.current_user?.id || 0);
    if (!userId || (event.storageArea && event.storageArea !== localStorage)
      || ![deviceAppearanceKey(userId), pendingAppearanceKey(userId), appearanceRevisionKey(userId)].includes(event.key)) return;
    if (event.key === pendingAppearanceKey(userId) && !readPendingAppearance(userId)) {
      // Another window acknowledged this exact queued choice. Do not let an
      // old timer fall back to publishing this window's previous whole pair.
      appearanceDirty = false;
      window.clearTimeout(appearanceSaveTimer); appearanceSaveTimer = 0;
    }
    syncAppearanceFromState(getState().appearance);
  });

  globalThis.window?.addEventListener?.('online', () => {
    if (appearanceDirty && !appearanceSaveRunning) scheduleAppearanceSave({markDirty:false, delay:0});
  });

  const resetAppearanceSync = () => {
    appearanceSyncUserId = null;
    appearanceLiveIntent = '';
    appearanceDirty = false;
    appearanceSaveRunning = null;
    window.clearTimeout(appearanceSaveTimer);
    appearanceSaveTimer = 0;
  };

  return { currentAppearance, scheduleAppearanceSave, syncAppearanceFromState, resetAppearanceSync };
};
})();
