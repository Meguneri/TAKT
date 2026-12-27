(() => {
  // Android's synchronous JavascriptInterface objects are visible in every
  // frame. This shell already opens YouTube externally on Android; prohibit
  // third-party frames before loading application code, without changing the
  // working browser/desktop embed or any native media player.
  if (/Android/i.test(navigator.userAgent)) {
    const policy = document.createElement('meta');
    policy.httpEquiv = 'Content-Security-Policy';
    policy.content = "frame-src 'none'";
    document.head.append(policy);
  }
  const fail = (message) => {
    document.querySelector('[data-boot-screen] strong')?.replaceChildren(message);
    document.querySelector('[data-boot-screen]')?.setAttribute('data-native-transport-error', '');
  };

  const start = async () => {
    const invoke = window.__TAURI__?.core?.invoke;
    if (typeof invoke !== 'function') throw new Error('Native bridge is unavailable');
    document.documentElement.dataset.nativePlatform = /Android/i.test(navigator.userAgent) ? 'android'
      : /Macintosh|Mac OS X/i.test(navigator.userAgent) ? 'macos'
        : /Windows/i.test(navigator.userAgent) ? 'windows' : 'other';
    if (document.documentElement.dataset.nativePlatform === 'windows') {
      const toolbar = document.querySelector('[data-windows-titlebar]');
      if (toolbar) {
        const home = document.createComment('Windows window controls'); toolbar.before(home);
        let dialogs = [...document.querySelectorAll('dialog[open]')];
        const placeControls = (records = []) => {
          for (const record of records) {
            if (record.target.tagName !== 'DIALOG') continue;
            dialogs = dialogs.filter(dialog => dialog !== record.target);
            if (record.target.open && record.target.isConnected) dialogs.push(record.target);
          }
          dialogs = dialogs.filter(dialog => dialog.open && dialog.isConnected);
          const modal = dialogs.at(-1);
          // HTML modal dialogs make the rest of the document inert. Keep the
          // actual controls in the top dialog while it is open, then return
          // the same node; window close/minimize must remain usable everywhere.
          if (modal) { if (toolbar.parentElement !== modal) modal.append(toolbar); }
          else if (toolbar.previousSibling !== home) home.after(toolbar);
        };
        new MutationObserver(placeControls).observe(document.documentElement, {subtree: true, attributes: true, attributeFilter: ['open']});
        document.addEventListener('close', () => placeControls(), true);
        placeControls();
      }
      toolbar?.addEventListener('click', event => {
        const action = event.target.closest('[data-window-control]')?.dataset.windowControl;
        if (!action) return;
        event.stopPropagation(); void invoke('native_window_control', {action}).catch(() => {});
      });
      toolbar?.addEventListener('dblclick', event => {
        if (event.target.closest('button')) return;
        event.preventDefault(); void invoke('native_window_control', {action: 'maximize'}).catch(() => {});
      });
    }

    const token = await invoke('native_transport_token');
    if (typeof token !== 'string' || token.length < 32) throw new Error('Native transport token is unavailable');
    const scheme = location.protocol === 'http:' || location.protocol === 'https:'
      ? location.protocol
      : 'takt-api:';
    const apiOrigin = scheme === 'takt-api:' ? 'takt-api://localhost' : `${scheme}//takt-api.localhost`;
    const originalFetch = window.fetch.bind(window);
    const originalOpen = XMLHttpRequest.prototype.open;

    const apiUrl = (value, includeQueryToken = false) => {
      const string = value instanceof URL ? value.href : String(value);
      const relative = string.startsWith('/api/') || string === '/api' || string.startsWith('/api?');
      if (!relative && !string.startsWith(`${apiOrigin}/api/`) && !string.startsWith(`${apiOrigin}/api?`) && string !== `${apiOrigin}/api`) return string;
      const url = new URL(string, `${apiOrigin}/`);
      // New clients use bundled artwork even offline. Older clients keep the
      // API resource URL and fetch the compatible server copy.
      if (/^\/api\/packs\/hots\/stickers-(?:v1|heroes-v2-0[1-7])\.svg$/.test(url.pathname)) return `/static${url.pathname.slice(4)}${url.hash}`;
      // Snapshots survive process restarts; their local resource token does not.
      if (includeQueryToken) url.searchParams.set('__takt_native_token', token);
      return url.href;
    };

    window.taktNativeApiResourceUrl = (value) => apiUrl(value, true);
    window.fetch = (input, init = {}) => {
      const raw = input instanceof Request ? input.url : input;
      const url = apiUrl(raw, true);
      if (url === raw) return originalFetch(input, init);
      const rewritten = input instanceof Request ? new Request(url, input) : null;
      const headers = new Headers(init.headers || rewritten?.headers || {});
      headers.set('X-Takt-Native-Token', token);
      return originalFetch(rewritten || url, { ...init, headers });
    };
    XMLHttpRequest.prototype.open = function (method, url, ...rest) {
      const rewritten = apiUrl(url, true);
      originalOpen.call(this, method, rewritten, ...rest);
      if (rewritten !== url) this.setRequestHeader('X-Takt-Native-Token', token);
    };

    const normalizeApiUrls = (value, seen = new WeakSet()) => {
      if (typeof value === 'string') return apiUrl(value, true);
      if (!value || typeof value !== 'object' || seen.has(value)) return value;
      seen.add(value);
      if (Array.isArray(value)) {
        for (let index = 0; index < value.length; index += 1) {
          value[index] = normalizeApiUrls(value[index], seen);
        }
      } else {
        for (const key of Object.keys(value)) value[key] = normalizeApiUrls(value[key], seen);
      }
      return value;
    };
    window.taktNativeNormalizeApiUrls = normalizeApiUrls;
    const originalJson = Response.prototype.json;
    Response.prototype.json = async function () {
      return normalizeApiUrls(await originalJson.call(this));
    };

    const loadScript = (source) => new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = source;
      script.addEventListener('load', resolve, { once: true });
      script.addEventListener('error', reject, { once: true });
      document.body.append(script);
    });
    await loadScript('android-requests.js');
    await loadScript('downloads.js');
    await loadScript('private-messaging.js');
    if (await invoke('private_review_available').catch(() => false) === true) {
      const styles = document.createElement('link');
      styles.rel = 'stylesheet';
      styles.href = 'private-review.css';
      document.head.append(styles);
      await loadScript('private-review.js');
    }
    await loadScript('app-updates.js');
    if (!globalThis.TaktWallpaperPreferences) {
      // Wallpaper recovery is optional: unavailable artwork must not block chat startup.
      await loadScript('static/js/wallpaper-preferences.js').catch(() => {});
    }
    await loadScript(`static/js/messenger.js?v=${encodeURIComponent(document.querySelector('#messenger-app')?.dataset.release || 'native')}`);
  };

  start().catch(() => fail('Не удалось запустить защищённый клиент'));
})();
