(() => {
  const invoke = window.__TAURI__?.core?.invoke;
  const Channel = window.__TAURI__?.core?.Channel;
  if (typeof invoke !== 'function' || typeof Channel !== 'function') return;
  // Android's document chooser can handle only one destination at a
  // time. Fetches stay parallel, only their final OS handoffs wait here.
  let publication = Promise.resolve();
  const finish = async (result, current = () => true) => {
      if (result.handoffId) {
        const previous = publication;
        let release;
        publication = new Promise(resolve => { release = resolve; });
        await previous;
        try {
          if (!current()) return {status:'cancelled', fileName:result.fileName};
          if (!window.TaktDownloads?.publish?.(result.handoffId, result.fileName, result.mime)) throw new Error('Download destination unavailable');
          const deadline = Date.now() + 10 * 60 * 1000;
          while (true) {
            const status = window.TaktDownloads.takeStatus(result.handoffId);
            if (status === 'saved' || status === 'cancelled') return { status, fileName: result.fileName };
            if (status !== 'pending') throw new Error('Download could not be saved');
            if (Date.now() >= deadline) throw new Error('Download destination timed out');
            await new Promise((resolve) => window.setTimeout(resolve, 500));
          }
        } finally { release(); }
      }
      return { status: 'saved', fileName: result.fileName };
  };
  window.TaktNativeDownloads = {
    finish,
    async saveStickerPng(blob, fileName) {
      if (typeof window.TaktDownloads?.saveStickerPng !== 'function') return null;
      if (blob.type !== 'image/png' || blob.size > 2 * 1024 * 1024) throw new Error('Invalid sticker export');
      const bytes = new Uint8Array(await blob.arrayBuffer());
      let binary = '';
      for (let offset = 0; offset < bytes.length; offset += 16384) binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
      const id = window.TaktDownloads.saveStickerPng(btoa(binary), fileName);
      if (!id) throw new Error('Sticker destination unavailable');
      const deadline = Date.now() + 10 * 60 * 1000;
      while (true) {
        const status = window.TaktDownloads.takeStatus(id);
        if (status === 'saved' || status === 'cancelled') return {status, fileName};
        if (status !== 'pending') throw new Error('Sticker could not be saved');
        if (Date.now() >= deadline) throw new Error('Sticker destination timed out');
        await new Promise(resolve => window.setTimeout(resolve, 500));
      }
    },
    async download(value, fileName, onProgress, current = () => true) {
      const url = new URL(value, location.href);
      const local = url.origin === location.origin
        || (url.protocol === 'takt-api:' && url.hostname === 'localhost')
        || (['http:', 'https:'].includes(url.protocol) && url.hostname === 'takt-api.localhost');
      const match = local && url.pathname.match(/^\/api\/attachments\/(\d+)$/);
      const wallpaper = local && url.pathname.match(/^\/api\/appearance\/aestryon\/original\/([A-Za-z0-9._-]{1,3072})$/);
      if (!match && !wallpaper) return null;
      const attachmentId = match && Number(match[1]);
      if (match && (!Number.isSafeInteger(attachmentId) || attachmentId <= 0)) throw new Error('Invalid attachment');
      const source = wallpaper ? {wallpaperTicket: wallpaper[1]} : {attachmentId};
      const progress = new Channel();
      progress.onmessage = (value) => onProgress?.(value);
      const result = await invoke('native_download_attachment', { ...source, fileName, onProgress: progress });
      return finish(result, current);
    },
  };
})();
