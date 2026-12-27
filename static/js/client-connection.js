(() => {
'use strict';

window.TaktClientConnection = ({
  app, motionPreference, tr, cancelMotion, playMotion, waitForClientOperation, getUser,
  isStartupPending, resumeStartupSession, scheduleOutboxFlush, poll, restartRealtime, hasQueuedMessages = () => false,
}) => {
  let connectionState = 'connecting';
  let connectionProbe = null;
  let connectionGeneration = 0;
  let connectionNoticeTimer = 0;
  let connectionDisplayState = null;
  let connectionHadDisruption = false;
  let connectionRetryTimer = 0;
  const connectionBrandSpins = new WeakMap();
  const syncConnectionBrandAnimation = (lost = app.classList.contains('is-connection-lost')) => {
    app.querySelectorAll('.brand-icon, .mobile-list-brand .takt-brand').forEach(element => {
      if (typeof element.animate !== 'function') return;
      const current = connectionBrandSpins.get(element);
      if (document.hidden || motionPreference.matches) { current?.spin?.cancel(); current?.settle?.cancel(); connectionBrandSpins.delete(element); return; }
      const spinning = lost && !document.hidden && !motionPreference.matches;
      if (spinning) {
        if (current?.spin) return;
        const angle = parseFloat(window.getComputedStyle(element).rotate) || 0;
        current?.settle?.cancel();
        const spin = element.animate([{rotate: `${angle}deg`}, {rotate: `${angle + 360}deg`}], {duration: 4200, iterations: Infinity, easing: 'linear'});
        connectionBrandSpins.set(element, {spin, angle});
      } else if (current?.spin) {
        const angle = (current.angle + (Number(current.spin.currentTime) || 0) / 4200 * 360) % 360;
        current.spin.cancel();
        const target = angle > 180 ? 360 : 0;
        if (motionPreference.matches || document.hidden) { connectionBrandSpins.delete(element); return; }
        const settle = element.animate([{rotate: `${angle}deg`}, {rotate: `${target}deg`}], {duration: Math.max(240, Math.min(900, Math.abs(target - angle) * 6)), easing: 'cubic-bezier(.16,.72,.25,1)'});
        connectionBrandSpins.set(element, {settle});
        const finish = () => {
          if (connectionBrandSpins.get(element)?.settle === settle) { settle.cancel(); connectionBrandSpins.delete(element); }
        };
        if (settle.finished) settle.finished.then(finish).catch(() => {});
        else settle.onfinish = finish;
      }
    });
  };
  function canReachServer() {
    // Android WebView and desktop network monitors can report offline while
    // the app's actual API transport still reaches the server.
    return navigator.onLine !== false || connectionState === 'connected';
  }
  const renderConnectionState = (state, { refresh = false } = {}) => {
    connectionState = state;
    app.classList.toggle('is-offline', state === 'offline');
    app.classList.toggle('is-connection-lost', state === 'offline' || state === 'unavailable' || (state === 'connecting' && connectionHadDisruption));
    syncConnectionBrandAnimation(state === 'offline' || state === 'unavailable' || (state === 'connecting' && connectionHadDisruption));
    // Routine probes must not replay an announcement or restart its timers.
    if (connectionDisplayState === state && !refresh) return;
    connectionDisplayState = state;
    window.clearTimeout(connectionNoticeTimer);
    const notices = [...app.querySelectorAll('[data-connection-notice]')];
    const alreadyVisible = notices.some((notice) => !notice.hidden);
    const recovered = state === 'connected' && (connectionHadDisruption || (refresh && alreadyVisible));
    if (state === 'offline' || state === 'unavailable') connectionHadDisruption = true;
    if (state === 'connected') connectionHadDisruption = false;
    const labels = {
      offline: tr('Нет интернета', 'You’re offline'),
      unavailable: tr('Связь прервалась', 'Connection interrupted'),
      connecting: tr('Подключаемся…', 'Connecting…'),
      connected: tr('Снова на связи', 'Back online'),
    };
    const offlineDetail = (state === 'offline' || state === 'unavailable') && hasQueuedMessages()
      ? tr('Сообщения в очереди', 'Messages are queued')
      : tr('Подключимся автоматически', 'Will reconnect automatically');
    const details = {
      offline: offlineDetail,
      unavailable: offlineDetail,
      connecting: tr('Восстанавливаем связь', 'Restoring connection'),
      connected: '',
    };
    notices.forEach((notice) => {
      cancelMotion(notice);
      notice.dataset.state = state;
      notice.querySelector('[data-connection-copy]').textContent = labels[state] || '';
      notice.querySelector('[data-connection-detail]').textContent = details[state] || '';
      const retry = notice.querySelector('button');
      retry.disabled = state === 'connecting';
      retry.hidden = state === 'connected';
      const retryLabel = retry.querySelector('span');
      if (retryLabel) retryLabel.textContent = tr('Повторить', 'Retry');
      retry.setAttribute('aria-label', state === 'connecting' ? labels.connecting : tr('Повторить подключение', 'Retry connection'));
      retry.title = details[state] || '';
      notice.hidden = (state === 'connected' && !recovered) || (state === 'connecting' && !alreadyVisible);
    });
    if (state === 'connecting' && !alreadyVisible) {
      // A fast startup or successful check needs no flashing connection warning.
      connectionNoticeTimer = window.setTimeout(() => {
        if (connectionState === 'connecting') notices.forEach((notice) => { notice.hidden = false; });
      }, 1200);
    }
    if (recovered) {
      connectionNoticeTimer = window.setTimeout(() => {
        notices.forEach((notice) => {
          const animation = playMotion(notice, [{ opacity: 1 }, { opacity: 0 }], { duration: 180 });
          const finish = () => { if (connectionState === 'connected') notice.hidden = true; };
          if (animation) animation.addEventListener('finish', finish, { once: true });
          else finish();
        });
      }, 0);
    }
  };
  const cancelConnectionProbe = () => {
    ++connectionGeneration;
    connectionProbe?.abort();
    connectionProbe = null;
  };
  const checkConnection = async ({interactive = false} = {}) => {
    // Successful authenticated traffic is already evidence of reachability.
    // Never suppress an explicit retry or recovery from an error.
    if (!interactive && connectionState === 'connected'
        && Date.now() - (globalThis.TaktConnectionStatus?.lastSuccess || 0) < 15000) return;
    if (connectionProbe) {
      if (!interactive) return;
      cancelConnectionProbe();
    }
    window.clearTimeout(connectionRetryTimer); connectionRetryTimer = 0;
    const generation = ++connectionGeneration;
    const controller = new AbortController(); connectionProbe = controller;
    const wasDisconnected = connectionState !== 'connected';
    if (wasDisconnected && (interactive || connectionState === 'connecting')) renderConnectionState('connecting');
    try {
      const response = await waitForClientOperation((async () => {
        const result = await fetch(`/api/version?connection=${Date.now()}`, { cache: 'no-store', signal: controller.signal, credentials: 'same-origin' });
        if (result.status === 404 || result.status === 405) {
          // Pre-version APIs can still authenticate and synchronize chats.
          const session = await fetch('/api/session', {cache:'no-store', signal:controller.signal, credentials:'same-origin'});
          if (session.ok && typeof (await session.json()).authenticated === 'boolean') return {legacy:true};
        }
        if (!result.ok) throw new Error('Server unavailable');
        const data = await result.json();
        if (typeof data.release !== 'string' || !data.release) throw new Error('Invalid server response');
        return data;
      })(), 3000, () => controller.abort());
      if (generation !== connectionGeneration || !response) return;
      renderConnectionState('connected');
      if (isStartupPending()) { void resumeStartupSession(); return; }
      if (wasDisconnected && getUser()) {
        scheduleOutboxFlush(); void poll();
        restartRealtime();
      }
    } catch {
      if (generation === connectionGeneration) renderConnectionState(navigator.onLine === false ? 'offline' : 'unavailable');
    } finally {
      if (connectionProbe === controller) connectionProbe = null;
      if (generation === connectionGeneration && connectionState !== 'connected') {
        connectionRetryTimer = window.setTimeout(() => { if (!document.hidden) void checkConnection(); }, 2000);
      }
    }
  };
  globalThis.TaktConnectionStatus = {
    lastSuccess: 0,
    success() {
      this.lastSuccess = Date.now();
      if (connectionState === 'connected') return;
      cancelConnectionProbe();
      window.clearTimeout(connectionRetryTimer); connectionRetryTimer = 0;
      renderConnectionState('connected');
      if (getUser() && !isStartupPending()) {
        const userId = Number(getUser().id); scheduleOutboxFlush();
        // Let the successful event response finish applying its cursor before
        // waking a stream that might still be sleeping in reconnect backoff.
        window.setTimeout(() => {
          if (connectionState === 'connected' && !isStartupPending() && Number(getUser()?.id) === userId) { restartRealtime(); void poll(); }
        }, 0);
      }
    },
    failure() {
      if (connectionState !== 'connected') return;
      renderConnectionState(navigator.onLine === false ? 'offline' : 'unavailable');
      window.clearTimeout(connectionRetryTimer);
      connectionRetryTimer = window.setTimeout(() => { if (!document.hidden) void checkConnection(); }, 1000);
    },
  };

  return { canReachServer, renderConnectionState, getConnectionState: () => connectionState,
    syncConnectionBrandAnimation, checkConnection, cancelConnectionProbe };
};
})();
