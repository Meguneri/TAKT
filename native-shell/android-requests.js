(() => {
  const {invoke, Channel} = window.__TAURI__.core;
  const originalFetch = window.fetch.bind(window);
  const mutation = (method) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(String(method).toUpperCase());
  const androidSyncRead = (path) => /Android/i.test(navigator.userAgent)
    && /^\/api\/(?:events|state|sessions?|account\/security|notifications\/settings|privacy|version|chats\/\d+\/messages)(?:\?|$)/.test(path || '');
  const apiPath = (input) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href);
    const local = url.origin === location.origin || (['http:', 'https:'].includes(url.protocol) && url.hostname === 'takt-api.localhost') || (url.protocol === 'takt-api:' && url.hostname === 'localhost');
    if (!local || !url.pathname.startsWith('/api/')) return null;
    url.searchParams.delete('__takt_native_token');
    return url.pathname + url.search;
  };
  const decode = (value) => Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
  const throwIfAborted = (signal) => {
    if (signal.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
  };
  const encode = (bytes) => {
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    return btoa(binary);
  };
  let binarySupport;
  const supportsBinary = () => binarySupport || (binarySupport = invoke('native_request_capabilities', new Uint8Array([84,65,75,84]), {headers:{'x-takt-request-id':'probe'}}).then(value => value === true, () => false));
  const send = async (input, init = {}, progress) => {
    const request = new Request(new URL(input instanceof Request ? input.url : input, location.href), input instanceof Request ? input : init);
    const effective = input instanceof Request ? new Request(request, init) : request;
    const effectivePath = apiPath(effective);
    const signal = effective.signal;
    throwIfAborted(signal);
    // Blob keeps multipart bytes and its generated boundary together. Only one
    // 64 KiB slice crosses IPC at a time; Rust applies bounded backpressure.
    let blob;
    try { blob = await effective.blob(); }
    catch {
      const error = new TypeError('Upload body could not be read');
      error.code = 'UPLOAD_BODY_READ';
      throw error;
    }
    if (blob.size > 105 * 1024 * 1024) throw new TypeError('Request is too large');
    throwIfAborted(signal);
    const id = crypto.randomUUID();
    const events = new Channel();
    let settled = false;
    let earlyResponseTimer = 0;
    let resolveResult, rejectResult;
    const result = new Promise((resolve, reject) => { resolveResult = resolve; rejectResult = reject; });
    const cancel = () => { void invoke('native_request_cancel', {id}).catch(() => {}); };
    const fail = (error) => { if (!settled) { settled = true; cancel(); rejectResult(error); } };
    const abort = () => fail(signal.reason || new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', abort, {once: true});
    events.onmessage = (event) => {
      if (settled) return;
      if (event.type === 'progress') progress?.(event);
      if (event.type === 'response') {
        try {
          const transportError = event.headers?.['x-takt-transport-error'];
          if (['timeout', 'connect', 'network'].includes(transportError)) {
            window.taktNativeConnectionInfo = {readTransport:nativeReads || androidSyncRead(effectivePath) ? 'ipc' : 'webview', error:transportError};
          } else if (event.status >= 200 && event.status < 300) {
            window.taktNativeConnectionInfo = {readTransport:nativeReads || androidSyncRead(effectivePath) ? 'ipc' : 'webview'};
          }
          const response = new Response([204, 205, 304].includes(event.status) ? null : decode(event.body), {status:event.status, headers:event.headers});
          settled = true; resolveResult(response);
        } catch (error) { fail(error); }
      }
    };
    void (async () => {
      try {
        const binary = blob.size > 0 && await supportsBinary();
        throwIfAborted(signal);
        await invoke('native_request_start', {id, path:effectivePath, method:effective.method, headers:Object.fromEntries(effective.headers), total:blob.size, events});
        if (signal.aborted) { cancel(); return; }
        for (let offset = 0; offset < blob.size && !settled; offset += 65536) {
          const bytes = new Uint8Array(await blob.slice(offset, offset + 65536).arrayBuffer());
          if (settled) break;
          // Capability negotiation happens before uploading. Never retry a
          // failed binary chunk via base64: the server may already have it.
          if (binary) await invoke('native_request_binary_chunk', bytes, {headers:{'x-takt-request-id':id}});
          else await invoke('native_request_chunk', {id, body:encode(bytes)});
        }
      } catch (error) {
        // An upstream 4xx may stop reading the multipart body early. Rust can
        // remove that request while a chunk call is in flight, before its HTTP
        // response reaches this channel. Let the response win that short race.
        if (!settled && /(?:Request finished|Upload interrupted)/.test(String(error))) {
          earlyResponseTimer = setTimeout(() => fail(new TypeError('Native upload interrupted')), 1500);
        } else fail(error);
      }
    })();
    try { return await result; } finally { clearTimeout(earlyResponseTimer); signal.removeEventListener('abort', abort); }
  };
  // WKWebView's custom-protocol fetch can remain suspended after macOS wakes
  // or the app regains focus. Route API reads through the same cancellable IPC
  // transport as mutations from the start; media keeps its cached WebView path.
  const macOS = /Macintosh|Mac OS X/i.test(navigator.userAgent);
  let nativeReads = macOS;
  window.fetch = async (input, init = {}) => {
    const path = apiPath(input);
    const method = String(init.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (path && mutation(method)) return send(input, init);
    // Android may suspend both history/state and long polls across sleep.
    // Sync reads use genuinely cancellable native requests immediately;
    // images/video keep their existing cached resource path.
    if (method === 'GET' && androidSyncRead(path)) {
      const signal = init.signal || (input instanceof Request ? input.signal : null);
      try {
        const response = await send(input, init);
        if (response.status !== 401 && !response.headers.has('x-takt-transport-error')) return response;
      } catch (error) {
        if (signal?.aborted || error?.name === 'AbortError') throw error;
      }
      // A WebView session may still be valid if the native cookie jar or
      // network path fails. This is a read-only request, safe to try again.
      if (signal?.aborted) throw signal.reason || new DOMException('Aborted', 'AbortError');
      return originalFetch(input, init);
    }
    // WKWebView cannot reliably fetch the custom media protocol into a Blob.
    // Only the explicit complete macOS playback request crosses IPC; ordinary
    // previews and Range media retain the cached WebView transport.
    const completeMacMedia = macOS && method === 'GET'
      && /^\/api\/attachments\/\d+(?:\?|$)/.test(path || '')
      && new URL(path, location.href).searchParams.get('__takt_native_complete') === '1';
    if (completeMacMedia) return send(path, init);
    // Keep images/video on the cached resource transport. Only API reads may
    // retry; mutations must never be sent twice after an ambiguous failure.
    if (!path || method !== 'GET' || /^\/api\/(?:attachments\/\d+|users\/\d+\/avatar)(?:\?|$)/.test(path)) return originalFetch(input, init);
    const signal = init.signal || (input instanceof Request ? input.signal : null);
    if (signal?.aborted) throw signal.reason || new DOMException('Aborted', 'AbortError');
    if (!nativeReads) {
      const controller = new AbortController();
      const abort = () => controller.abort(signal.reason);
      signal?.addEventListener('abort', abort, {once:true});
      let timer;
      try {
        const result = originalFetch(input, {...init, signal:controller.signal});
        // Leave enough of startup's deadline for the independent native path.
        if (!/^\/api\/(?:version|session|state)(?:\?|$)/.test(path)
          && !/^\/api\/chats\/\d+\/messages(?:\?|$)/.test(path)) return await result;
        return await Promise.race([result, new Promise((_, reject) => {
          timer = setTimeout(() => { reject(new TypeError('WebView request timed out')); controller.abort(); }, 3500);
        })]);
      } catch (error) {
        if (signal?.aborted || error?.name === 'AbortError') throw error;
        nativeReads = true;
        window.taktNativeConnectionInfo = {readTransport:'ipc'};
      } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
    }
    return send(input, init);
  };

  // Preserve the upload XHR interface used by the outbox, including progress,
  // cancellation and JSON error responses. Ordinary GETs retain native XHR.
  const prototype = XMLHttpRequest.prototype;
  const original = {open:prototype.open, send:prototype.send, abort:prototype.abort,
    setRequestHeader:prototype.setRequestHeader, getResponseHeader:prototype.getResponseHeader};
  const requests = new WeakMap();
  prototype.open = function (method, url, ...rest) {
    requests.delete(this);
    original.open.call(this, method, url, ...rest);
    if (apiPath(url) && mutation(method)) requests.set(this, {method, url, headers:new Headers(), controller:new AbortController(), started:false, done:false});
  };
  prototype.setRequestHeader = function (name, value) {
    const state = requests.get(this);
    if (state) state.headers.append(name, value);
    else original.setRequestHeader.call(this, name, value);
  };
  prototype.getResponseHeader = function (name) {
    const state = requests.get(this);
    if (state) return state.responseHeaders?.get(name) || null;
    return original.getResponseHeader?.call(this, name) || null;
  };
  prototype.abort = function () {
    const state = requests.get(this);
    if (state?.started && !state.done) state.controller.abort();
    else original.abort.call(this);
  };
  prototype.send = function (body) {
    const state = requests.get(this);
    if (!state) return original.send.call(this, body);
    if (state.started) throw new DOMException('Already sent', 'InvalidStateError');
    state.started = true;
    const dispatch = (type) => this.dispatchEvent(new Event(type));
    const assign = (values) => { for (const [name, value] of Object.entries(values)) Object.defineProperty(this, name, {value, configurable:true}); };
    let timeout;
    let timedOut = false;
    if (this.timeout) timeout = setTimeout(() => { timedOut = true; state.controller.abort(); }, this.timeout);
    dispatch('loadstart');
    void send(state.url, {method:state.method, headers:state.headers, body, signal:state.controller.signal}, (value) => {
      this.upload.dispatchEvent(new ProgressEvent('progress', {lengthComputable:true, loaded:value.loaded, total:value.total}));
    }).then(async (response) => {
      const text = await response.text();
      let value = text;
      if (this.responseType === 'json') {
        try { value = JSON.parse(text); } catch { value = null; }
        // Upload acknowledgements must use the same authenticated resource
        // URLs as fetch/Response.json history. Otherwise the next refresh
        // replaces a visible local photo with a new, empty preview request.
        value = window.taktNativeNormalizeApiUrls?.(value) ?? value;
      }
      state.responseHeaders = response.headers;
      assign({status:response.status, statusText:response.statusText, response:value, responseText:text, readyState:4});
      state.done = true;
      dispatch('readystatechange'); dispatch('load');
    }).catch((error) => {
      assign({status:0, response:null, readyState:4,
        taktTransportFailureCode:error?.code === 'UPLOAD_BODY_READ' ? 'UPLOAD_BODY_READ' : 'NETWORK'}); state.done = true;
      dispatch(timedOut ? 'timeout' : state.controller.signal.aborted ? 'abort' : 'error');
    }).finally(() => { clearTimeout(timeout); dispatch('loadend'); });
  };
})();
