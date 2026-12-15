(() => {
  if (/Android/i.test(navigator.userAgent)) return;
  const invoke = window.__TAURI__?.core?.invoke;
  const Channel = window.__TAURI__?.core?.Channel;
  if (typeof invoke !== 'function' || typeof Channel !== 'function') return;

  const installedVersion = String(document.documentElement?.dataset?.shellVersion || '');
  let state = { status: 'idle', error: '', progress: 0, installed_version: installedVersion, version: '' };
  let lastCheck = 0;
  let operation = null;
  const publish = (patch) => {
    state = { ...state, ...patch };
    window.dispatchEvent(new Event('takt-native-update'));
  };
  const failureKind = (error) => {
    const detail = String(error);
    if (/auth|session|401|403/i.test(detail)) return 'auth';
    if (/signature|minisign|base64|updater format|invalid updater/i.test(detail)) return 'invalid';
    if (/space|storage|disk full/i.test(detail)) return 'storage';
    if (/installer|install failed/i.test(detail)) return 'installer';
    return 'network';
  };

  const check = async (force) => {
    if (operation || ['ready', 'installing'].includes(state.status)) return;
    const now = Date.now();
    if (!force && lastCheck && now - lastCheck < 5 * 60 * 1000) return;
    lastCheck = now;
    publish({ status: 'checking', error: '', progress: 0, version: '' });
    let received = 0;
    let total = 0;
    const onEvent = new Channel();
    // Channel events can arrive after the command result. Never regress
    // a verified package to downloading or revive an earlier attempt.
    let finished = false;
    onEvent.onmessage = (message) => {
      if (finished) return;
      if (message?.event === 'started') {
        total = Math.max(0, Number(message.data?.contentLength) || 0);
        received = 0;
        publish({ status: 'downloading', progress: 0, error: '' });
      } else if (message?.event === 'progress') {
        received += Math.max(0, Number(message.data?.chunkLength) || 0);
        const progress = total ? Math.min(100, Math.round(received * 100 / total)) : 0;
        if (progress !== state.progress) publish({ status: 'downloading', progress });
      } else if (message?.event === 'finished') {
        publish({ status: 'verifying', progress: 100 });
      }
    };
    try {
      operation = invoke('desktop_update_check', { onEvent });
      const update = await operation;
      const current = String(update?.currentVersion || state.installed_version || installedVersion);
      if (update?.version) {
        publish({ status: 'ready', installed_version: current, version: String(update.version), progress: 100 });
      } else {
        publish({ status: 'current', installed_version: current, version: '', progress: 0 });
      }
    } catch (error) {
      publish({ status: 'error', error: failureKind(error), version: '', progress: 0 });
    } finally {
      finished = true;
      operation = null;
    }
  };

  const install = async () => {
    if (operation || state.status !== 'ready' || !state.version) return;
    publish({ status: 'installing', progress: 100, error: '' });
    try {
      operation = invoke('desktop_update_install', { version: state.version });
      await operation;
    } catch (error) {
      publish({ status: 'ready', error: 'installer', progress: 100 });
    } finally {
      operation = null;
    }
  };

  window.TaktAppUpdates = {
    getState: () => JSON.stringify(state),
    checkForUpdate: (force = false) => { void check(Boolean(force)); },
    downloadUpdate: () => { void check(true); },
    installUpdate: () => { void install(); },
  };
})();
