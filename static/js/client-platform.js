(() => {
'use strict';

window.TaktClientPlatform = () => {
  const userAgent = String(navigator.userAgent || '');
  const nativeShellDetected = document.documentElement.dataset.appShell === 'native'
    || Boolean(window.__TAURI__?.core?.invoke || window.__TAURI_INTERNALS__?.invoke);
  const packagedAndroid = nativeShellDetected && /Android/i.test(userAgent);
  const packagedDesktop = nativeShellDetected && !packagedAndroid;
  const packagedMac = packagedDesktop && /Macintosh|Mac OS X/i.test(userAgent);

  const deviceId = (() => {
    try {
      const saved = localStorage.getItem('takt.device.id');
      if (saved) return saved;
      const created = crypto.randomUUID().replaceAll('-', '');
      localStorage.setItem('takt.device.id', created);
      return created;
    } catch { return crypto.randomUUID().replaceAll('-', ''); }
  })();

  const deviceLabel = (() => {
    const ua = userAgent;
    const packaged = document.documentElement.dataset.appShell === 'native';
    const browser = packaged ? 'Takt' : /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
    const system = /Windows/.test(ua) ? 'Windows' : /Macintosh/.test(ua) ? 'macOS' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Linux/.test(ua) ? 'Linux' : 'device';
    // Fetch header values must remain ASCII in every WebView implementation.
    return `${browser} / ${system}`;
  })();

  return { nativeShellDetected, packagedAndroid, packagedDesktop, packagedMac, deviceId, deviceLabel };
};
})();
