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
    if (['cosmos', 'graphite', 'kda-firestar'].includes(theme)) root.dataset.themeVariant = theme;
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
    // After an installed update, native transport/session startup can outlast
    // the image preload. Attach its pixels as soon as the parser creates the
    // panorama instead of waiting for the much later messenger entry point.
    const showPanorama = () => {
      const image = document.querySelector?.('[data-cosmos-panorama]');
      if (!image) return false;
      image.fetchPriority = 'high';
      if (image.dataset.cosmosSrcset) {
        image.sizes = image.dataset.cosmosSizes;
        image.srcset = image.dataset.cosmosSrcset;
      }
      if (!image.getAttribute('src')) image.src = image.dataset.cosmosSrc;
      return true;
    };
    if (!showPanorama()) {
      let observer;
      if (typeof MutationObserver === 'function') {
        observer = new MutationObserver(() => {
          if (showPanorama()) observer.disconnect();
        });
        observer.observe(root, { childList: true, subtree: true });
      }
      document.addEventListener('DOMContentLoaded', () => {
        showPanorama(); observer?.disconnect();
      }, { once: true });
    }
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

// Wallpaper preferences belong to this device, independently of account theme.
(() => {
  const names = ['evelynn', 'kaisa', 'ahri', 'akali', 'nebula', 'milky-way', 'stars'];
  const labels = ['Эвелинн', 'Кай’Са', 'Ари', 'Акали', 'Фиолетовая дымка', 'Млечный Путь', 'Звёзды'];
  const read = key => { try { return localStorage.getItem(key); } catch { return null; } };
  const save = (key,value) => { try { localStorage.setItem(key,value); } catch {} };
  let rotating = read('takt.wallpaper.rotate') !== 'false';
  let selected = read('takt.wallpaper.selected');
  if (!names.includes(selected)) selected = 'evelynn';
  const last = names.indexOf(read('takt.wallpaper.last'));
  let current = rotating ? names[last >= 0 && last < 4 ? (last + 1) % 4 : 0] : selected;
  const paint = () => { document.documentElement.dataset.mobileWallpaper = current; save('takt.wallpaper.last', current); };
  paint();
  document.addEventListener('DOMContentLoaded', () => {
    const host = document.querySelector('[data-wallpaper-settings]');
    if (!host) return;
    const toggle = host.querySelector('input'); toggle.checked = rotating;
    const select = host.querySelector('select');
    names.forEach((name,i) => { const option = document.createElement('option'); option.value=name; option.textContent=labels[i]; select.append(option); });
    select.value = current;
    toggle.addEventListener('change', () => {
      rotating=toggle.checked; save('takt.wallpaper.rotate',String(rotating));
      selected=current;save('takt.wallpaper.selected',selected);
    });
    select.addEventListener('change', () => {
      selected=select.value;current=selected;rotating=false;toggle.checked=false;
      save('takt.wallpaper.selected',selected);save('takt.wallpaper.rotate','false');paint();
    });
  });
})();
