(() => {
  const sourcePages = new Map([
    ['konachan.net', /^https:\/\/konachan\.net\/post\/show\/[0-9]+$/],
    ['files.yande.re', /^https:\/\/yande\.re\/post\/show\/[0-9]+$/],
    ['safebooru.org', /^https:\/\/safebooru\.org\/index\.php\?page=post&s=view&id=[0-9]+$/],
    ['w.wallhaven.cc', /^https:\/\/wallhaven\.cc\/w\/[a-z0-9]+$/],
  ]);
  const types = new Set(['image/jpeg', 'image/png', 'image/webp']);
  const minimumSize = {desktop: [2560, 1440], mobile: [1080, 1440]};
  const rotationDelay = 5 * 60_000;
  const retryDelay = 60_000;

  // Vote for the dominant chromatic hue, ignoring washed-out pixels.
  const artworkHue = image => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 32;
    const context = canvas.getContext('2d', {willReadFrequently: true});
    context.drawImage(image, 0, 0, 32, 32);
    const pixels = context.getImageData(0, 0, 32, 32).data;
    const weights = new Float32Array(24);
    for (let index = 0; index < pixels.length; index += 4) {
      const [r, g, b, alpha] = pixels.subarray(index, index + 4);
      const max = Math.max(r, g, b), min = Math.min(r, g, b), difference = max - min;
      if (alpha < 128 || difference < 20 || max < 36 || min > 225) continue;
      const turn = max === r ? (g - b) / difference : max === g ? 2 + (b - r) / difference : 4 + (r - g) / difference;
      const bucket = Math.floor(((turn + 6) % 6) * 4);
      weights[bucket] += difference;
    }
    const strongest = weights.indexOf(Math.max(...weights));
    return weights[strongest] ? strongest * 15 + 7.5 : 226;
  };

  const originalUrl = value => {
    try {
      if (typeof value !== 'string' || value.length > 2048) return '';
      const url = new URL(value);
      return sourcePages.has(url.hostname) && url.origin === `https://${url.hostname}` && !url.username && !url.password
        && !url.search && !url.hash && /\.(?:jpe?g|png|webp)$/i.test(url.pathname) ? url.href : '';
    } catch { return ''; }
  };

  const artworkPage = (original, page) => typeof page === 'string' && page.length <= 2048
    && sourcePages.get(new URL(original).hostname).test(page) ? page : original;

  const cachedWallpaper = (mode, value) => new Promise((resolve, reject) => {
    const open = indexedDB.open('takt-aestryon-wallpapers', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('wallpapers');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const transaction = db.transaction('wallpapers', value ? 'readwrite' : 'readonly');
        const store = transaction.objectStore('wallpapers');
        const operation = value ? store.put(value, mode) : store.get(mode);
        transaction.oncomplete = () => { db.close(); resolve(operation.result); };
        transaction.onabort = () => { db.close(); reject(transaction.error); };
      } catch (error) { db.close(); reject(error); }
    };
  });

  const create = ({root, layer, controls, mobile}) => {
    let enabled = false, request = null, current = null, outgoing = null;
    let timer = 0, fadeTimer = 0, due = 0, generation = 0;
    const layout = () => root.dataset.nativePlatform === 'android' || mobile.matches ? 'mobile' : 'desktop';
    const dispose = image => {
      if (!image) return;
      image.remove();
      URL.revokeObjectURL(image.src);
    };
    const clearOutgoing = () => {
      clearTimeout(fadeTimer);
      dispose(outgoing);
      outgoing = null;
    };
    const showSource = url => {
      for (const control of controls) control.hidden = !url;
    };
    const resetImage = () => {
      clearOutgoing();
      dispose(current?.image);
      current = null;
      root.style.removeProperty('--aestryon-surface');
      root.style.removeProperty('--aestryon-ink');
      root.style.removeProperty('--aestryon-accent');
      showSource('');
    };
    const schedule = delay => {
      due = Date.now() + delay;
      timer = setTimeout(() => void refresh(), delay);
    };
    const paint = async (art, mode, controller, cached = false) => {
      const revision = generation;
      const source = originalUrl(art?.source);
      const blob = art?.blob;
      if (!source || !(blob instanceof Blob) || !types.has(blob.type) || blob.size > 4 * 1024 * 1024) return false;
      const candidate = new Image();
      candidate.alt = '';
      candidate.decoding = 'async';
      candidate.src = URL.createObjectURL(blob);
      let mounted = false;
      try {
        await candidate.decode();
        const {naturalWidth: w, naturalHeight: h} = candidate;
        const [minWidth, minHeight] = minimumSize[mode];
        if (w < minWidth || h < minHeight || w > 8192 || h > 8192 || w * h > 24_000_000
          || (mode === 'desktop' ? w * 9 + 16 < h * 16 : w * 4 > h * 3 + 4)) return false;
        if (!enabled || revision !== generation || controller.signal.aborted || layout() !== mode || (cached && current)) return false;
        const hue = artworkHue(candidate);
        const page = artworkPage(source, art.page);
        clearOutgoing();
        outgoing = current?.image || null;
        layer.append(candidate);
        current = {image: candidate, source, page, mode, cached};
        mounted = true;
        root.style.setProperty('--aestryon-surface', `hsl(${hue} 27% 12%)`);
        root.style.setProperty('--aestryon-ink', `hsl(${hue} 72% 84%)`);
        root.style.setProperty('--aestryon-accent', `hsl(${hue} 52% 43%)`);
        showSource(page);
        if (outgoing) fadeTimer = setTimeout(clearOutgoing, 700);
        return true;
      } finally {
        if (!mounted) dispose(candidate);
      }
    };
    const refresh = async () => {
      if (!enabled || document.hidden || request) return;
      clearTimeout(timer);
      const controller = new AbortController();
      request = controller;
      const mode = layout();
      if (!current) {
        const revision = generation;
        void cachedWallpaper(mode).then(art => revision === generation && paint(art, mode, controller, true)).catch(() => {});
      }
      const deadline = setTimeout(() => controller.abort(), 22_000);
      let delay = retryDelay;
      try {
        const response = await fetch(`/api/appearance/aestryon?layout=${mode}`, {signal: controller.signal, cache: 'no-cache'});
        if (!response.ok) return;
        const {image, type, original, source_page: page} = await response.json();
        const source = originalUrl(original);
        if (!source || !types.has(type) || typeof image !== 'string' || image.length > 5_592_408) return;
        if (current?.source === source && !current.cached) return;
        const bytes = Uint8Array.from(atob(image), char => char.charCodeAt(0));
        const art = {source, page: artworkPage(source, page), blob: new Blob([bytes], {type})};
        // A restarted client can restore the same URL with new, sharper bytes.
        if (await paint(art, mode, controller)) {
          void cachedWallpaper(mode, art).catch(() => {});
          delay = rotationDelay;
        }
      } catch { /* Keep the current art and retry when the service recovers. */ }
      finally {
        clearTimeout(deadline);
        if (request === controller) {
          request = null;
          if (enabled) schedule(delay);
        }
      }
    };
    const cancel = () => {
      generation += 1;
      clearTimeout(timer);
      request?.abort();
      request = null;
    };
    mobile.addEventListener('change', () => {
      if (!enabled) return;
      if (current?.mode === layout()) return;
      cancel();
      resetImage();
      due = 0;
      void refresh();
    });
    document.addEventListener('visibilitychange', () => {
      if (enabled && !document.hidden && Date.now() >= due) void refresh();
    });
    window.addEventListener('online', () => {
      if (enabled && (!current || Date.now() >= due)) void refresh();
    });
    return {
      setActive(active) {
        if (enabled === active) return;
        enabled = active;
        if (active) { due = 0; void refresh(); }
        else { cancel(); resetImage(); }
      },
      source: () => current?.page || '',
    };
  };
  window.TaktAestryonTheme = {create};
})();
