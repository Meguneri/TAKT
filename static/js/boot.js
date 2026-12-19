(() => {
  // The same early script runs before the editor, native bridge and app in
  // every shell. Fill only missing APIs on older system WebViews.
  const provide = (target, key, value) => {
    if (typeof target[key] !== 'function') {
      Object.defineProperty(target, key, {value, configurable: true, writable: true});
    }
  };
  if (typeof window.crypto?.getRandomValues === 'function') {
    provide(window.crypto, 'randomUUID', () => {
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      bytes[6] = (bytes[6] & 15) | 64;
      bytes[8] = (bytes[8] & 63) | 128;
      const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
      return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
    });
  }
  provide(Object, 'hasOwn', (object, key) => Object.prototype.hasOwnProperty.call(object, key));
  const at = function (index) {
    const offset = Math.trunc(index) || 0;
    const position = offset < 0 ? this.length + offset : offset;
    return position >= 0 && position < this.length ? this[position] : undefined;
  };
  provide(Array.prototype, 'at', at);
  provide(String.prototype, 'at', at);
  if (typeof Element === 'function') {
    provide(Element.prototype, 'replaceChildren', function (...children) {
      this.textContent = '';
      if (children.length) this.append(...children);
    });
  }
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
    if (['cosmos', 'graphite', 'kda-firestar', 'aurora', 'aestryon'].includes(theme)) root.dataset.themeVariant = theme;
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
      if (image.dataset.cosmosSrcset && (image.getAttribute('sizes') !== image.dataset.cosmosSizes
          || image.getAttribute('srcset') !== image.dataset.cosmosSrcset)) {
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
