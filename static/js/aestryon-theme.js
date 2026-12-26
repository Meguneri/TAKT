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

  // Sample the decoded frame once, including when restoring it from the cache.
  const artworkPalette = image => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 32;
    const context = canvas.getContext('2d', {willReadFrequently: true});
    context.drawImage(image, 0, 0, 32, 32);
    const pixels = context.getImageData(0, 0, 32, 32).data;
    const weights = new Float32Array(24);
    let chroma = 0, total = 0, light = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      const [r, g, b, alpha] = pixels.subarray(index, index + 4);
      light += .2126 * r + .7152 * g + .0722 * b;
      const max = Math.max(r, g, b), min = Math.min(r, g, b), difference = max - min;
      if (alpha < 128 || difference < 14 || max < 36 || min > 230) continue;
      const turn = max === r ? (g - b) / difference : max === g ? 2 + (b - r) / difference : 4 + (r - g) / difference;
      const bucket = Math.floor(((turn + 6) % 6) * 4);
      weights[bucket] += difference;
      total += difference;
      chroma += difference * difference / (255 - Math.abs(max + min - 255));
    }
    // Adjacent bins vote together so reds either side of 0° are one accent.
    const scores = weights.map((weight, i) => weight + .5 * (weights[(i + 23) % 24] + weights[(i + 1) % 24]));
    const main = scores.indexOf(Math.max(...scores));
    let detail = main;
    for (let i = 0; i < scores.length; i++) {
      const distance = Math.abs(i - main);
      if (Math.min(distance, 24 - distance) >= 3 && scores[i] > scores[main] * .30
        && (detail === main || scores[i] > scores[detail])) detail = i;
    }
    const sat = total < 200 ? 0 : Math.min(78, Math.round(chroma / total * 100));
    const color = (bin, saturation, lightness) => `hsl(${bin * 15 + 7.5} ${Math.round(sat * saturation)}% ${lightness}%)`;
    const secondary = scores.reduce((best, weight, i) => {
      const gap = Math.abs(i - main);
      return Math.min(gap, 24 - gap) >= 4 && weight > scores[main] * .10
        && (best === main || weight > scores[best]) ? i : best;
    }, main);
    const brightness = light / (32 * 32 * 255);
    // Test the composited fill over white, the brightest possible part of the art.
    const bubble = (bin, saturation, lightness, opacity) => {
      for (; lightness > 10; lightness--) {
        const l = lightness / 100, s = Math.round(sat * saturation) / 100;
        const channel = offset => {
          const k = (offset + (bin * 15 + 7.5) / 30) % 12;
          const raw = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
          const value = raw * opacity + 1 - opacity;
          return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
        };
        if (.2126 * channel(0) + .7152 * channel(8) + .0722 * channel(4) <= .14) break;
      }
      return color(bin, saturation, lightness);
    };
    return {
      surface: color(main, .55, 10), accent: color(main, 1, 49),
      ink: color(main, 1, 83), detail: color(detail, 1, 78),
      incoming: bubble(main, .84, Math.round(14 + brightness * 13), .78),
      outgoing: bubble(secondary, 1, Math.round(20 + brightness * 18), .82),
    };
  };

  const originalUrl = value => {
    try {
      if (typeof value !== 'string' || value.length > 2048) return '';
      const url = new URL(value);
      return sourcePages.has(url.hostname) && url.origin === `https://${url.hostname}` && !url.username && !url.password
        && !url.search && !url.hash && /\.(?:jpe?g|png|webp)$/i.test(url.pathname) ? url.href : '';
    } catch { return ''; }
  };

  // Native transport rewrites API paths and adds a process-local token.
  // Keep only the signed path in history and IndexedDB, including on restart.
  const originalPath = value => {
    if (typeof value !== 'string') return '';
    const match = value.match(/^(?:(?:https?:\/\/takt-api\.localhost|takt-api:\/\/localhost))?(\/api\/appearance\/aestryon\/original\/[A-Za-z0-9._-]{1,3072})(?:\?__takt_native_token=[A-Za-z0-9%_.~-]+)?$/);
    return match?.[1] || '';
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

  const create = ({root, layer, controls, mobile, onUnavailable, onOriginalChange}) => {
    let enabled = false, request = null, current = null, outgoing = null;
    // Keep compressed blobs, not decoded frames. Only the displayed art is
    // persisted, and no portrait can leak into the landscape history.
    const history = [];
    let position = -1;
    let timer = 0, fadeTimer = 0, due = 0, generation = 0;
    const layout = () => root.dataset.nativePlatform === 'android' || mobile.matches ? 'mobile' : 'desktop';
    // A single low-priority request at a time. Keep only compressed display
    // images ahead of the cursor; decoding and palette sampling stay in paint.
    const ahead = new Map();
    let pending = null, idle = null, collection = new WeakSet();
    const visited = slot => history.find(item => item.slot === slot && collection.has(item));
    const stopWarming = (clear = false) => {
      if (idle !== null) {
        if (window.cancelIdleCallback) window.cancelIdleCallback(idle);
        else clearTimeout(idle);
        idle = null;
      }
      pending?.controller.abort();
      pending = null;
      if (clear) { ahead.clear(); collection = new WeakSet(); }
    };
    const fetchArt = async (mode, offset, signal, background = false) => {
      const url = `/api/appearance/aestryon?layout=${mode}` + (offset ? '&slot=' + offset : '');
      const response = await fetch(url, {signal, cache:'no-cache', priority:background ? 'low' : 'auto'});
      if (!response.ok || signal.aborted) return null;
      const {image, type, original, source_page: page, slot: index, slots, download} = await response.json();
      const source = originalUrl(original);
      if (signal.aborted || !source || !types.has(type) || typeof image !== 'string' || image.length > 5_592_408) return null;
      let bytes;
      if (Uint8Array.fromBase64) bytes = Uint8Array.fromBase64(image);
      else {
        const binary = atob(image);
        bytes = new Uint8Array(binary.length);
        for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
      }
      const size = Number.isInteger(slots) && slots >= 1 && slots <= 8 ? slots : 8;
      const slot = Number.isInteger(index) && index >= 0 && index < size ? index : (offset + 8*size) % size;
      return {source, slot, slots:size, page:artworkPage(source, page), download:originalPath(download), blob:new Blob([bytes], {type})};
    };
    const canWarm = () => enabled && !request && !document.hidden && navigator.onLine !== false
      && !navigator.connection?.saveData && current && !current.cached && current.mode === layout();
    const warmNext = () => {
      if (!canWarm() || idle !== null || pending) return;
      const {slot, slots} = history[position];
      const wanted = Array.from({length: Math.min(5, slots-1)}, (_, i) => (slot+i+1) % slots);
      for (const key of ahead.keys()) if (!wanted.includes(key)) ahead.delete(key);
      const todo = wanted.filter(key => !ahead.has(key) && !visited(key));
      const scheduleOne = () => {
        if (!todo.length || !canWarm()) return;
        const run = async () => {
          idle = null;
          if (!canWarm()) return;
          const key = todo.shift(), controller = new AbortController();
          const deadline = setTimeout(() => controller.abort(), 22_000);
          const task = fetchArt(layout(), key, controller.signal, true).catch(() => null);
          pending = {key, controller, task};
          const art = await task;
          clearTimeout(deadline);
          if (pending?.task !== task) return;
          pending = null;
          if (art && art.slots === slots && art.source !== current?.source) ahead.set(key, art);
          scheduleOne();
        };
        idle = window.requestIdleCallback ? window.requestIdleCallback(run, {timeout:1200}) : setTimeout(run, 180);
      };
      scheduleOne();
    };
    const dispose = image => {
      if (!image) return;
      image.parentElement?.remove();
      URL.revokeObjectURL(image.src);
    };
    const clearOutgoing = () => {
      clearTimeout(fadeTimer);
      dispose(outgoing);
      outgoing = null;
    };
    const showSource = url => {
      onOriginalChange?.(current?.original);
      for (const control of controls) {
        control.hidden = control.dataset.action === 'save-aestryon-original' ? !current?.original : !url;
      }
    };
    const resetImage = () => {
      clearOutgoing();
      dispose(current?.image);
      current = null;
      history.length = 0;
      position = -1;
      root.style.removeProperty('--aestryon-surface');
      root.style.removeProperty('--aestryon-ink');
      root.style.removeProperty('--aestryon-accent');
      root.style.removeProperty('--aestryon-detail');
      root.style.removeProperty('--aestryon-incoming');
      root.style.removeProperty('--aestryon-outgoing');
      showSource('');
    };
    const schedule = delay => {
      due = Date.now() + delay;
      timer = setTimeout(() => void refresh(), delay);
    };
    const paint = async (art, mode, controller, cached = false, direction = 0) => {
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
        const palette = artworkPalette(candidate);
        const page = artworkPage(source, art.page);
        clearOutgoing();
        outgoing = current?.image || null;
        const frame = document.createElement('div');
        frame.className = 'aestryon-frame';
        frame.append(candidate);
        layer.append(frame);
        const url = originalPath(art.download);
        const original = url ? {url, kind:'image', download:'Aestryon.' + source.split('.').at(-1).toLowerCase()} : null;
        current = {image: candidate, source, page, mode, cached, original};
        const known = history.indexOf(art);
        if (known >= 0) position = known;
        else if (history[position]?.source === source) history[position] = art;
        else if (direction < 0) {
          history.unshift(art);
          if (history.length > 8) history.pop();
          position = 0;
        } else {
          history.splice(position + 1);
          history.push(art);
          if (history.length > 8) history.shift();
          position = history.length - 1;
        }
        mounted = true;
        for (const [role, color] of Object.entries(palette)) root.style.setProperty('--aestryon-' + role, color);
        showSource(page);
        if (outgoing) fadeTimer = setTimeout(clearOutgoing, 700);
        return true;
      } finally {
        if (!mounted) dispose(candidate);
      }
    };
    const refresh = async (direction = 0) => {
      if (!enabled || document.hidden) return;
      // A manual choice takes precedence over a delayed automatic refresh.
      if (request) {
        if (!direction || root.dataset.artLoading) return;
        request.abort();
      }
      clearTimeout(timer);
      const controller = new AbortController();
      request = controller;
      if (direction) root.dataset.artLoading = 'true';
      const mode = layout();
      if (!direction) stopWarming(true);
      if (!direction && !current) {
        const revision = generation;
        void cachedWallpaper(mode).then(art => revision === generation && paint(art, mode, controller, true)).catch(() => {});
      }
      const deadline = setTimeout(() => controller.abort(), 22_000);
      let delay = retryDelay;
      const display = async art => {
        if (await paint(art, mode, controller, false, direction)) {
          void cachedWallpaper(mode, art).catch(() => {});
          delay = rotationDelay;
        }
      };
      try {
        const adjacent = direction && history[position + direction];
        if (adjacent) { stopWarming(); await display(adjacent); return; }
        const previous = history[position];
        const count = previous?.slots || 8;
        const next = direction ? ((previous?.slot || 0) + direction + count) % count : 0;
        // A negative offset also tells the server which way to skip unavailable images.
        const offset = direction < 0 && next ? next - count : next;
        // A wrapped slot can already be in history. Reuse its Blob but give
        // the new visit its own cursor position, so Back still works.
        const previousVisit = direction > 0 && visited(next);
        let art = previousVisit ? {...previousVisit} : direction > 0 && ahead.get(next);
        if (direction > 0 && pending?.key === next) {
          // Promote the already started request, without fetching the slot twice.
          const shared = pending;
          pending = null;
          controller.signal.addEventListener('abort', () => shared.controller.abort(), {once:true});
          art = await shared.task;
          if (request !== controller || controller.signal.aborted) return;
        }
        stopWarming();
        ahead.delete(next);
        if (!art) art = await fetchArt(mode, offset, controller.signal);
        if (!art || request !== controller || (current?.source === art.source && (direction || !current.cached))) return;
        collection.add(art);
        await display(art);
      } catch { /* Keep the current art and retry when the service recovers. */ }
      finally {
        clearTimeout(deadline);
        if (request === controller) {
          request = null;
          delete root.dataset.artLoading;
          if (direction && delay === retryDelay) onUnavailable?.();
          if (enabled) schedule(delay);
          if (delay === rotationDelay) warmNext();
        }
      }
    };
    const cancel = () => {
      generation += 1;
      stopWarming(true);
      clearTimeout(timer);
      request?.abort();
      request = null;
      delete root.dataset.artLoading;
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
      if (document.hidden) stopWarming();
      else if (enabled && Date.now() >= due) void refresh();
      else warmNext();
    });
    window.addEventListener('offline', () => stopWarming());
    navigator.connection?.addEventListener?.('change', () => {
      if (navigator.connection.saveData) stopWarming();
      else warmNext();
    });
    window.addEventListener('online', () => {
      if (enabled && (!current || Date.now() >= due)) void refresh();
      else warmNext();
    });
    return {
      setActive(active) {
        if (enabled === active) return;
        enabled = active;
        if (active) { due = 0; void refresh(); }
        else { cancel(); resetImage(); }
      },
      original: () => current?.original || null,
      source: () => current?.page || '',
      step: direction => refresh(direction),
    };
  };
  window.TaktAestryonTheme = {create};
})();
