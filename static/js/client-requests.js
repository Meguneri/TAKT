(() => {
'use strict';

window.TaktClientRequests = ({
  session, tr, app, authError, deviceId, deviceLabel, getDevicePublicKey, setAuthMode, showAuth, waitForClientOperation, wait,
}) => {
  // A 429 tells us exactly how long to wait. Without it the retry budget burns in
  // milliseconds while the server window is still closed.
  const retryAfterSeconds = (value) => {
    const seconds = Number(String(value ?? '').trim());
    return Number.isFinite(seconds) && seconds > 0 ? Math.min(3600, Math.ceil(seconds)) : 0;
  };

  let passwordChange = null;
  const requestJson = async (url, options = {}, changingPassword = false) => {
    const generation = session.startupViewGeneration;
    const csrfToken = session.csrfToken;
    // A cached account is not proof that the current cookie still belongs to
    // it. Keep reads/receipts and mutations local until /state verifies it.
    if (session.cachedStartupPending && !/^\/api\/(session$|state$|auth\/|sessions\/renew$|health$)/.test(url)) {
      const error = new Error(tr('Подключаемся. Сообщение будет отправлено после восстановления связи.', 'Connecting. Your message will be sent when the connection returns.'));
      error.code = 'SESSION_PENDING';
      throw error;
    }
    const headers = new Headers(options.headers || {});
    if (options.body && !(options.body instanceof FormData) && !headers.has('content-type')) {
      headers.set('content-type', 'application/json');
    }
    if (csrfToken) headers.set('X-CSRF-Token', csrfToken);
    headers.set('X-Takt-Features', 'feeds-v1');
    headers.set('X-Takt-Device-Id', deviceId);
    headers.set('X-Takt-Device-Label', deviceLabel);
    const devicePublicKey = getDevicePublicKey();
    if (devicePublicKey) headers.set('X-Takt-Device-Key', devicePublicKey);
    let response;
    try { response = await fetch(url, { ...options, headers, credentials: 'same-origin' }); }
    catch (error) {
      if (options.signal?.aborted || generation !== session.startupViewGeneration) {
        throw new DOMException('Request superseded', 'AbortError');
      }
      if (error.name === 'AbortError') throw error;
      globalThis.TaktConnectionStatus?.failure();
      const networkError = new Error(tr('Не удалось связаться с сервером. Проверьте соединение и повторите попытку.', 'Could not reach the server. Check your connection and retry.'));
      networkError.code = 'NETWORK_UNAVAILABLE';
      throw networkError;
    }
    const data = await response.json().catch(() => ({}));
    // A successful password change revokes the cookie used by older requests.
    // Wait for its response before interpreting a concurrent 401 as sign-out.
    if (!changingPassword && response.status === 401 && passwordChange?.generation === generation) {
      await passwordChange.request.catch(() => {});
    }
    // A native transport can finish after cancellation. An old account's 401
    // must not lock a newly authenticated session or reactivate its login UI.
    if (options.signal?.aborted || generation !== session.startupViewGeneration
        || (!changingPassword && response.status === 401 && csrfToken !== session.csrfToken)) {
      throw new DOMException('Request superseded', 'AbortError');
    }
    if (response.status < 500) globalThis.TaktConnectionStatus?.success();
    if (!response.ok) {
      if (response.status === 401 && data.code === 'SESSION_REVOKED') {
        if (!session.hostedAuth) setAuthMode('login');
        app.querySelector('[data-renew-session]').hidden = !session.hostedAuth;
        app.querySelector('[data-auth-submit]').hidden = session.hostedAuth;
        authError.textContent = tr('Этот сеанс завершён. Войдите заново, чтобы продолжить.', 'This session was ended. Sign in again to continue.');
        authError.hidden = false;
        showAuth();
      } else if (response.status === 401 && !url.startsWith('/api/auth/')) showAuth();
      const error = new Error(data.error || tr('Не удалось выполнить запрос', 'The request could not be completed'));
      error.status = response.status;
      error.code = data.code || '';
      if (error.code === 'APPEARANCE_CONFLICT') error.appearance = data.appearance;
      error.retryAfter = retryAfterSeconds(data.retry_after ?? response.headers.get('Retry-After'));
      throw error;
    }
    return data;
  };

  const requestPasswordChange = (options) => {
    const generation = session.startupViewGeneration;
    if (passwordChange?.generation === generation) return passwordChange.request;
    const request = requestJson('/api/account/password', options, true).then(data => {
      if (generation === session.startupViewGeneration && data.csrf_token) session.csrfToken = data.csrf_token;
      return data;
    }).finally(() => {
      if (passwordChange?.request === request) passwordChange = null;
    });
    passwordChange = { generation, request };
    return request;
  };

  const startupJsonRequests = new Set();
  let startupJsonGeneration = 0;
  const cancelStartupJson = () => {
    ++startupJsonGeneration;
    startupJsonRequests.forEach((controller) => controller.abort());
    startupJsonRequests.clear();
  };
  const requestStartupJson = async (url) => {
    const generation = startupJsonGeneration;
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (generation !== startupJsonGeneration) throw new DOMException('Synchronization superseded', 'AbortError');
      const controller = new AbortController();
      startupJsonRequests.add(controller);
      let rejectCancelled;
      const cancelled = new Promise((resolve, reject) => { rejectCancelled = reject; });
      const onAbort = () => rejectCancelled(new DOMException('Synchronization superseded', 'AbortError'));
      controller.signal.addEventListener('abort', onAbort, { once: true });
      try {
        // The native transport allows up to 15 seconds just to establish a
        // connection. Keep enough room for TLS and the JSON body on weak links.
        const result = await waitForClientOperation(Promise.race([
          requestJson(url, { signal: controller.signal, cache: 'no-store' }), cancelled,
        ]), 20000, () => controller.abort());
        if (controller.signal.aborted || generation !== startupJsonGeneration) throw new DOMException('Synchronization superseded', 'AbortError');
        return result;
      } catch (error) {
        lastError = error;
        const retryable = error?.name !== 'AbortError' && error?.code !== 'CLIENT_TIMEOUT' && generation === startupJsonGeneration
          && (!error?.status || [408, 425, 429].includes(error.status) || error.status >= 500);
        // One bounded retry is worthwhile even when the platform's offline
        // flag is stale; the actual request is the source of truth.
        if (attempt || !retryable) throw error;
        await Promise.race([wait(250 + Math.round(Math.random() * 200)), cancelled]);
      } finally {
        controller.signal.removeEventListener('abort', onAbort);
        startupJsonRequests.delete(controller);
      }
    }
    throw lastError;
  };

  return { requestJson, requestPasswordChange, requestStartupJson, cancelStartupJson, retryAfterSeconds };
};
})();
