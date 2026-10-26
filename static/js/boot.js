(() => {
  const root = document.documentElement;
  // Paint the macOS titlebar layout before the stylesheet loads. The native
  // transport repeats this value after its async handshake; this avoids a
  // visible jump in the first frame without affecting web or PWA layouts.
  if (root.dataset.appShell === 'native') {
    root.dataset.nativePlatform = /Android/i.test(navigator.userAgent) ? 'android'
      : /Macintosh|Mac OS X/i.test(navigator.userAgent) ? 'macos'
        : /Windows/i.test(navigator.userAgent) ? 'windows' : 'other';
  }
  try {
    const theme = localStorage.getItem('takt.theme');
    root.dataset.theme = theme === 'light' ? 'light' : 'dark';
    if (theme === 'cosmos' || theme === 'graphite') root.dataset.themeVariant = theme;
    const messageColor = localStorage.getItem('takt.message-color');
    if (['blue', 'violet', 'teal', 'green', 'coral', 'graphite', 'rose', 'amber', 'cyan', 'indigo', 'mint', 'raspberry', 'plum'].includes(messageColor)) root.dataset.messageColor = messageColor;
  } catch { /* The default theme remains usable when storage is blocked. */ }
  // The selected Cosmos theme keeps its eager, full-quality panorama. Other
  // themes leave bandwidth to the UI; choosing Cosmos later loads this URL.
  const cosmosData = document.currentScript?.dataset;
  const cosmosImage = cosmosData?.cosmosImage;
  const mobileCosmos = window.matchMedia?.('(max-width: 820px), (pointer: coarse) and (max-height: 520px)')?.matches;
  if (root.dataset.themeVariant === 'cosmos' && cosmosImage && !mobileCosmos) {
    const preload = document.createElement('link');
    preload.rel = 'preload'; preload.as = 'image'; preload.href = cosmosImage;
    if (cosmosData.cosmosSrcset) {
      preload.imageSrcset = cosmosData.cosmosSrcset;
      preload.imageSizes = cosmosData.cosmosSizes;
    }
    preload.fetchPriority = 'high';
    document.head.append(preload);
  }
  document.addEventListener('click', (event) => {
    if (event.target.closest?.('.boot-retry')) {
      event.preventDefault();
      const url = new URL(location.href);
      url.searchParams.set('reload', String(Date.now()));
      location.replace(url.href);
    }
  });
  window.setTimeout(() => {
    const screen = document.querySelector('.is-booting [data-boot-screen]');
    const label = screen?.querySelector('strong');
    if (label) label.textContent = 'Загрузка затянулась. Проверьте соединение и повторите.';
  }, 15000);
})();
