(() => {
  const sources = new Set(['konachan.net', 'files.yande.re', 'safebooru.org', 'w.wallhaven.cc']);
  const types = new Set(['image/jpeg', 'image/png', 'image/webp']);
  const rotationDelay = 30 * 60_000;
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
      return sources.has(url.hostname) && url.origin === `https://${url.hostname}` && !url.username && !url.password
        && !url.search && !url.hash && /\.(?:jpe?g|png|webp)$/i.test(url.pathname) ? url.href : '';
    } catch { return ''; }
  };

  const create = ({root, layer, controls, mobile}) => {
    let enabled = false, request = null, current = null, outgoing = null;
    let timer = 0, fadeTimer = 0, due = 0;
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
    const refresh = async () => {
      clearTimeout(timer);
      if (!enabled || document.hidden || request) return;
      const controller = new AbortController();
      request = controller;
      const mode = layout();
      const deadline = setTimeout(() => controller.abort(), 16_000);
      let candidate = null, delay = retryDelay;
      try {
        const response = await fetch(`/api/appearance/aestryon?layout=${mode}`, {signal: controller.signal});
        if (!response.ok) return;
        const {image, type, original} = await response.json();
        const source = originalUrl(original);
        if (!source || !types.has(type) || typeof image !== 'string' || image.length > 5_592_408) return;
        if (current?.source === source && current.mode === mode) {
          delay = rotationDelay;
          return;
        }
        const bytes = Uint8Array.from(atob(image), char => char.charCodeAt(0));
        if (bytes.length > 4 * 1024 * 1024) return;
        candidate = new Image();
        candidate.alt = '';
        candidate.decoding = 'async';
        candidate.src = URL.createObjectURL(new Blob([bytes], {type}));
        await candidate.decode();
        const {naturalWidth: w, naturalHeight: h} = candidate;
        // The upstream sample may round a scaled dimension to a whole pixel.
        if (!w || !h || w > 8192 || h > 8192 || w * h > 24_000_000
          || (mode === 'desktop' ? w * 9 + 16 < h * 16 : w * 4 > h * 3 + 4)) return;
        if (!enabled || controller.signal.aborted || request !== controller || layout() !== mode) return;
        const hue = artworkHue(candidate);
        clearOutgoing();
        outgoing = current?.image || null;
        layer.append(candidate);
        current = {image: candidate, source, mode};
        candidate = null;
        root.style.setProperty('--aestryon-surface', `hsl(${hue} 27% 12%)`);
        root.style.setProperty('--aestryon-ink', `hsl(${hue} 72% 84%)`);
        root.style.setProperty('--aestryon-accent', `hsl(${hue} 52% 43%)`);
        showSource(source);
        if (outgoing) fadeTimer = setTimeout(clearOutgoing, 700);
        delay = rotationDelay;
      } catch { /* Keep the current art and retry when the service recovers. */ }
      finally {
        clearTimeout(deadline);
        dispose(candidate);
        if (request === controller) {
          request = null;
          if (enabled) schedule(delay);
        }
      }
    };
    const cancel = () => {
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
      original: () => current?.source || '',
    };
  };
  window.TaktAestryonTheme = {create};
})();
