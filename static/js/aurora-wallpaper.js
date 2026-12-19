// The bundled wallpaper follows local choices. Account themes and personal
// overrides can suspend the scene without changing either device preference.
(() => {
  const root = document.documentElement;
  const app = document.getElementById('messenger-app');
  if (!app) return;

  // Other themes never fetch or parse the renderer. Profile covers and
  // wallpapers share a single load, even if both are opened at once.
  let loading;
  globalThis.TaktLoadAurora = () => {
    if (globalThis.TaktAurora) return Promise.resolve(globalThis.TaktAurora);
    if (loading) return loading;
    const src = document.querySelector('[data-aurora-scene]')?.dataset.auroraScene;
    if (!src) return Promise.resolve(null);
    loading = new Promise(resolve => {
      const script = document.createElement('script');
      script.src = src;
      script.onload = () => resolve(globalThis.TaktAurora || null);
      script.onerror = () => { script.remove(); loading = null; resolve(null); };
      document.head.append(script);
    });
    return loading;
  };

  const desktop = matchMedia('(min-width: 821px)');
  // Keep the scene mounted under both panels, including throughout swipe-back.
  let canvas, stop;
  function sync() {
    const data = root.dataset;
    const wallpaper = desktop.matches && data.nativePlatform !== 'android'
      ? data.desktopWallpaper : data.mobileWallpaper;
    // Keep old, independently chosen KDA wallpapers intact when moving
    // between themes. Both routes use the same single canvas and renderer.
    const legacy = wallpaper === 'aurora' && data.themeVariant === 'kda-firestar';
    const enabled = (data.themeVariant === 'aurora' || legacy) && data.theme === 'dark'
      && data.personalWallpaper === undefined && data.customTheme === undefined;
    if (!enabled) {
      if (!canvas) return;
      stop?.();
      canvas.remove();
      canvas = stop = null;
      return;
    }
    if (canvas) return;
    if (!globalThis.TaktAurora) {
      // Re-read the selected theme after a slow download.
      void globalThis.TaktLoadAurora().then(scene => { if (scene) sync(); });
      return;
    }
    canvas = document.createElement('canvas');
    canvas.className = 'aurora-wallpaper';
    canvas.setAttribute('aria-hidden', 'true');
    app.append(canvas);
    try {
      stop = globalThis.TaktAurora.mount(canvas, {input: window, wallpaper: true});
    } catch (error) {
      // A failed graphics context must not interrupt messenger startup.
      canvas.remove();
      canvas = null;
      console.warn('Aurora wallpaper unavailable', error);
    }
  }

  new MutationObserver(sync).observe(root, {attributeFilter: [
    'data-theme', 'data-theme-variant', 'data-custom-theme', 'data-personal-wallpaper',
    'data-native-platform', 'data-mobile-wallpaper', 'data-desktop-wallpaper',
  ]});
  desktop.addEventListener('change', sync);
  sync();
})();
