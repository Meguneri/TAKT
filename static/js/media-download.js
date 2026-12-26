(() => {
'use strict';

// Transfers outlive the viewer. Never reparent their panel into another dialog.
function createDownloadStatus(app, topAppDialog, iconMarkup, tr) {
  const active = new Set(), results = [];
  const panel = document.createElement('div');
  panel.dataset.downloadStatus = '';
  panel.innerHTML = `<span class="download-symbol"></span>
    <div class="download-caption"><strong role="status"></strong><bdi dir="auto"></bdi>
      <progress max="100"></progress></div>
    <span class="download-amount"></span>
    <button type="button" data-download-dismiss>${iconMarkup('close')}</button>`;
  const icon = panel.querySelector('.download-symbol'), title = panel.querySelector('strong');
  const file = panel.querySelector('bdi'), bar = panel.querySelector('progress');
  const amount = panel.querySelector('.download-amount'), dismiss = panel.querySelector('button');
  dismiss.setAttribute('aria-label', tr('Закрыть', 'Dismiss'));
  const chat = app.querySelector('.chat-header'), list = app.querySelector('.list-header');
  const corner = app.querySelector('.art-corner');
  let timer, current;
  const place = () => {
    if (!current) return;
    const dialog = topAppDialog();
    const fullscreen = document.fullscreenElement || document.webkitFullscreenElement;
    if (dialog && !dialog.matches('[data-media-viewer]')) {
      panel.removeAttribute('popover');
      panel.remove();
      if (current.tone === 'error') clearTimeout(timer);
      return;
    }
    const host = fullscreen || dialog || app;
    if (panel.parentElement !== host) {
      panel.removeAttribute('popover');
      host.append(panel);
      if (current.tone === 'error') schedule();
      panel.classList.toggle('in-dialog', host !== app);
      if (host === app && panel.showPopover) {
        panel.setAttribute('popover', 'manual');
        panel.showPopover();
      }
    }
    if (host !== app) return;
    const header = [chat,list].find(el => el && !el.closest('[hidden], [inert], .has-no-chat')
      && el.offsetWidth && getComputedStyle(el).visibility !== 'hidden');
    const empty = corner?.offsetWidth && corner.closest('.has-no-chat:not([inert])');
    const bounds = (empty || header || app).getBoundingClientRect();
    const top = empty ? corner.getBoundingClientRect().bottom : header ? bounds.bottom : bounds.top;
    panel.style.setProperty('--download-x', (bounds.left + bounds.width/2)+'px');
    panel.style.setProperty('--download-y', (top+10)+'px');
    panel.style.setProperty('--download-width', Math.max(1,bounds.width-24)+'px');
  };
  const resize = new ResizeObserver(place);
  const dialogs = new MutationObserver(place);
  const schedule = () => {
    clearTimeout(timer);
    if (!document.hidden && results.length && (panel.isConnected || results[0].tone !== 'error')) timer = setTimeout(next, results[0].tone === 'error' ? 6500 : 4000);
  };
  const reset = () => {
    clearTimeout(timer);
    current = null;
    active.clear();
    results.length = 0;
    resize.disconnect();
    dialogs.disconnect();
    document.removeEventListener('fullscreenchange', place);
    document.removeEventListener('webkitfullscreenchange', place);
    document.removeEventListener('visibilitychange', schedule);
    panel.remove();
  };
  const render = () => {
    const job = results[0] || Array.from(active).at(-1);
    if (!job) return reset();
    if (!current) {
      for (const el of [app,chat,list,corner]) if (el) resize.observe(el);
      dialogs.observe(app, {subtree:true,attributes:true,attributeFilter:['open','inert']});
      document.addEventListener('fullscreenchange', place);
      document.addEventListener('webkitfullscreenchange', place);
      document.addEventListener('visibilitychange', schedule);
    }
    const finished = job === results[0];
    if (current !== job || panel.dataset.tone !== job.tone) {
      current = job;
      panel.dataset.tone = job.tone;
      icon.innerHTML = iconMarkup(job.tone === 'success' ? 'check' : job.tone === 'error' ? 'close' : 'download');
      file.textContent = job.name;
      bar.setAttribute('aria-label', job.name);
      dismiss.hidden = !finished;
      place();
      schedule();
    }
    if (title.textContent !== job.label) title.textContent = job.label;
    const extra = active.size - (finished ? 0 : 1);
    amount.textContent = [job.amount, extra ? '+' + extra : ''].filter(Boolean).join(' · ');
    bar.hidden = finished || job.percent === 100;
    if (job.percent == null) bar.removeAttribute('value');
    else bar.value = job.percent;
  };
  function next() {
    results.shift();
    render();
  }
  dismiss.addEventListener('click', event => { event.stopPropagation(); next(); });
  const start = name => {
    const job = {name, label:tr('Скачивание', 'Downloading'), tone:'busy'};
    active.add(job);
    render();
    return {
      update(amount, percent) {
        if (!active.has(job)) return;
        Object.assign(job, {amount, percent});
        if (percent === 100) job.label = tr('Сохраняем…', 'Saving…');
        if (job === current) render();
      },
      finish(label, tone = 'info', actualName = name) {
        if (!active.delete(job)) return;
        if (label) results.push({name:actualName, label, tone});
        render();
      },
    };
  };
  return {start, reset};
}

window.TaktMediaDownload = ({
  app, topAppDialog, iconMarkup,
  getItem, mediaViewerDownload, mediaViewerVideoDownload, waitForClientOperation, heroStickerBlob, formatSize, showToast, tr,
}) => {
  const extensionByMime = {
    'image/gif': 'gif', 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/png': 'png',
    'video/mp4': 'mp4', 'video/webm': 'webm',
  };
  const status = app && createDownloadStatus(app, topAppDialog, iconMarkup, tr);
  // A viewer button is reused on every swipe. Keep photo jobs keyed by
  // original, never by the button or by a row that may already be gone.
  const photos = new Map();
  let viewerFileProgress;
  // Rust has two transfer slots shared by all attachment kinds. Reserve a
  // slot before calling it and keep excess requests in submission order.
  const waiting = [], controllers = new Map(), failedPhotos = new Map();
  let session = 0, active = 0, lastFailure = 0, dismissFailure;
  const releaseSlot = () => {
    if (waiting.length) waiting.shift()(true);
    else --active;
  };
  const photoKey = item => {
    if (item?.kind !== 'image' || !item.url) return '';
    const source = item.originalUrl || item.url;
    try { return new URL(source, location.href).href; } catch { return source; }
  };
  // All three wallpaper buttons are reused when the user pages through art.
  // Only the current original owns them, even if another one is still saving.
  const wallpaperButtons = [...(app?.querySelectorAll?.('[data-action="save-aestryon-original"]') || [])];
  let wallpaperKey = '';
  const renderWallpaper = () => {
    const job = photos.get(wallpaperKey);
    for (const button of wallpaperButtons) {
      button.disabled = Boolean(job);
      if (job?.progress) button.dataset.downloadProgress = job.progress;
      else delete button.dataset.downloadProgress;
      if (job) {
        button.setAttribute('aria-busy', 'true');
        button.setAttribute('aria-description', [tr('Скачивание', 'Downloading'),job.progress].filter(Boolean).join(' · '));
      } else {
        button.removeAttribute('aria-busy');
        button.removeAttribute('aria-description');
      }
    }
  };
  const syncWallpaperDownload = item => {
    wallpaperKey = photoKey(item);
    renderWallpaper();
  };
  const syncPhotoDownload = () => {
    const job = photos.get(photoKey(getItem?.()));
    const button = mediaViewerDownload;
    button.disabled = Boolean(job || button.dataset.downloadBusy);
    const progress = job ? job.progress : viewerFileProgress;
    if (progress) button.dataset.downloadProgress = progress;
    else delete button.dataset.downloadProgress;
    if (job) {
      button.setAttribute?.('aria-busy', 'true');
      const label = progress === '100%' ? tr('Сохраняем…', 'Saving…') : tr('Скачивание', 'Downloading');
      button.setAttribute?.('aria-description', progress ? label + ' · ' + progress : label);
    } else {
      button.removeAttribute?.('aria-busy');
      button.removeAttribute?.('aria-description');
    }
  };
  const downloadViewerMedia = async (providedItem = null, downloadButton = mediaViewerDownload) => {
    const item = providedItem || getItem();
    const photo = photoKey(item);
    const epoch = session;
    const current = () => epoch === session;
    if (photo && photos.has(photo)) return;
    const photoJob = photo ? {} : null;
    const downloadButtons = photo
      ? (downloadButton && downloadButton !== mediaViewerDownload && !wallpaperButtons.includes(downloadButton) ? [downloadButton] : [])
      : providedItem ? [downloadButton] : [mediaViewerDownload, mediaViewerVideoDownload];
    const bundledSticker = item?.kind === 'sticker' && /\/(?:api|static)\/packs\/hots\/stickers-(?:v1|heroes-v2-0[1-7])\.svg#/.test(item.url || '');
    if (!item?.url || downloadButtons.some((button) => button.disabled)) return;
    if (photo) {
      failedPhotos.delete(photo);
      photos.set(photo, photoJob);
      if (photo === wallpaperKey) renderWallpaper();
      syncPhotoDownload();
    }
    let transfer;
    const notifyDownload = (label, tone, name) => {
      if (!current()) return;
      if (photo) {
        if (tone !== 'error') return;
        // There is only one toast. Group failures within its seven seconds
        // rather than replacing the previous photo's retry with the next one.
        const now = Date.now();
        if (now - lastFailure > 7000) failedPhotos.clear();
        lastFailure = now;
        failedPhotos.set(photo, { kind:'image', url:photo, download:item.download, title:item.title, mime:item.mime });
        const count = failedPhotos.size;
        const label = count > 1 ? tr('Не загружено фото', 'Failed photos') + ' · ' + count
          : tr('Не удалось скачать фото', 'Photo download failed');
        dismissFailure = showToast(label, {
          tone, actionLabel: count > 1 ? tr('Повторить все','Retry all') : tr('Повторить', 'Retry'),
          onAction: () => {
            if (!current()) return;
            for (const retry of [...failedPhotos.values()]) void downloadViewerMedia(retry, null);
          },
        });
        return;
      }
      if (transfer) transfer.finish(label, tone, name);
      else showToast(label, { tone, placement: 'bottom' });
    };
    const originalTitles = downloadButtons.map((button) => button.title);
    downloadButtons.forEach((button) => { button.disabled = true; button.dataset.downloadBusy = 'true'; });
    const controller = new AbortController();
    const restoreButtons = () => {
      downloadButtons.forEach((button, index) => {
        button.disabled = false;
        button.title = originalTitles[index] || '';
        if (button === mediaViewerDownload) viewerFileProgress = undefined;
        delete button.dataset.downloadProgress;
        delete button.dataset.downloadBusy;
      });
      syncPhotoDownload();
    };
    controllers.set(controller,restoreButtons);
    let acquired = false;
    try {
      if (active < 2) { ++active; acquired = true; }
      else acquired = await new Promise(resolve => waiting.push(resolve));
      if (!acquired || !current()) return;
      const sourceUrl = new URL(item.originalUrl || item.url, location.href);
      const guessedExtension = item.kind === 'video' ? 'mp4' : item.kind === 'gif' ? 'gif' : 'jpg';
      const guessedMime = item.mime || (item.kind === 'video' ? 'video/mp4' : item.kind === 'gif' ? 'image/gif' : 'image/jpeg');
      const rawName = String(item.download || item.title || `takt-${item.kind}`);
      const safeBaseName = rawName.replace(/\.[a-z0-9]{2,5}$/i, '')
        .replace(/[^\p{L}\p{N}._-]+/gu, '-').slice(0, 80) || 'takt-media';
      const existingExtension = rawName.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase();
      const nativeFileName = item.kind === 'file' ? rawName : `${safeBaseName}.${existingExtension || guessedExtension}`;
      if (!photo) transfer = status?.start(nativeFileName);
      let lastProgress;
      const reportProgress = ({received, total}) => {
        // Late native events must not revive a finished transfer or overwrite a retry.
        if (!current() || !controllers.has(controller)) return;
        const percent = total > 0 ? Math.min(100, Math.floor(received / total * 100)) : null;
        if (photo) {
          const progress = percent == null ? undefined : `${percent}%`;
          if (photoJob.progress === progress) return;
          photoJob.progress = progress;
          if (photo === wallpaperKey) renderWallpaper();
          if (photoKey(getItem?.()) === photo) syncPhotoDownload();
          return;
        }
        const progress = percent == null ? formatSize(received) : `${percent}%`;
        if (progress === lastProgress) return;
        lastProgress = progress;
        transfer?.update(progress, percent);
        downloadButtons.forEach((button) => {
          button.title = `${tr('Скачивание', 'Downloading')} · ${progress}`;
          if (button === mediaViewerDownload) {
            viewerFileProgress = progress;
            syncPhotoDownload();
          } else button.dataset.downloadProgress = progress;
        });
      };
      const nativeResult = await window.TaktNativeDownloads?.download?.(sourceUrl.href, nativeFileName, reportProgress, current);
      if (!current()) return;
      if (nativeResult) {
        if (nativeResult.status === 'saved') notifyDownload(tr('Файл сохранён', 'File saved'), 'success', nativeResult.fileName);
        return;
      }
      const wallpaper = sourceUrl.origin === location.origin && sourceUrl.pathname.startsWith('/api/appearance/aestryon/original/');
      const nativeUrl = new URL(sourceUrl);
      if (nativeUrl.origin === location.origin) nativeUrl.searchParams.set('download', '1');
      if (nativeUrl.origin === location.origin && /^\/api\/attachments\/\d+$/.test(nativeUrl.pathname)) {
        const metadata = await waitForClientOperation(fetch(nativeUrl, { method: 'HEAD', credentials: 'same-origin', cache: 'no-store', signal: controller.signal }), 15000, () => controller.abort());
        if (!current()) return;
        if (!metadata.ok || /(?:json|text\/html)/i.test(metadata.headers.get('content-type') || '')) throw new Error('Attachment unavailable');
        const mime = metadata.headers.get('content-type')?.split(';')[0] || guessedMime;
        if (!window.TaktDownloads?.download?.(nativeUrl.href, nativeFileName, mime)) {
          const link = document.createElement('a'); link.href = nativeUrl.href; link.download = nativeFileName;
          document.body.append(link); link.click(); link.remove();
        }
        notifyDownload(tr('Файл передан системному загрузчику', 'File handed to the system download manager'));
        return;
      }
      if (!bundledSticker && window.TaktDownloads?.download?.(nativeUrl.href, nativeFileName, guessedMime)) {
        notifyDownload(tr('Скачивание началось', 'Download started'));
        return;
      }
      const blob = bundledSticker ? await waitForClientOperation(heroStickerBlob(item.url), 15000) : await waitForClientOperation((async () => {
        const response = await fetch(sourceUrl, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
        if (!response.ok) throw new Error('download');
        // Only count bytes the browser actually streams to us. An OS handoff
        // above has no progress callback, and encoded lengths count different bytes.
        if (photo && response.body?.pipeThrough && typeof TransformStream === 'function' && !response.headers.get('content-encoding')) {
          const total = Number(response.headers.get('content-length'));
          if (total > 0) {
            let received = 0;
            const stream = response.body.pipeThrough(new TransformStream({
              transform(chunk, output) {
                received += chunk.byteLength;
                reportProgress({received, total});
                output.enqueue(chunk);
              },
            }));
            return new Response(stream, {headers: response.headers}).blob();
          }
        }
        return response.blob();
      })(), 60000, () => controller.abort());
      if (!current()) return;
      const extension = extensionByMime[blob.type] || existingExtension || guessedExtension;
      const fileName = `${safeBaseName}.${extension}`;
      if (bundledSticker) {
        const result = await window.TaktNativeDownloads?.saveStickerPng?.(blob, fileName);
        if (!current()) return;
        if (result) {
          if (result.status === 'saved') notifyDownload(tr('Стикер сохранён в «Загрузки/Такт»', 'Sticker saved to Downloads/Takt'), 'success', result.fileName);
          return;
        }
      }
      if (!photo && !wallpaper && typeof File === 'function' && navigator.share && navigator.canShare) {
        const file = new File([blob], fileName, { type: blob.type || guessedMime });
        if (navigator.canShare({ files: [file] })) {
          try {
            await navigator.share({ files: [file], title: fileName });
            return;
          } catch (error) {
            if (error?.name === 'AbortError') return;
          }
        }
      }
      if (!current()) return;
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl; link.download = fileName;
      document.body.append(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
      notifyDownload(tr('Скачивание началось', 'Download started'), 'info', fileName);
    } catch {
      notifyDownload(tr('Не удалось скачать файл. Проверьте соединение и повторите попытку.', 'Could not download the file. Check your connection and retry.'), 'error');
    } finally {
      if (acquired) releaseSlot();
      controllers.delete(controller);
      transfer?.finish();
      if (current()) {
        if (photo) photos.delete(photo);
        if (photo && photo === wallpaperKey) renderWallpaper();
        restoreButtons();
      }
    }
  };

  const resetDownloadStatus = () => {
    session++;
    photos.clear();
    syncWallpaperDownload(null);
    failedPhotos.clear();
    if (typeof dismissFailure === 'function') dismissFailure();
    dismissFailure = null;
    for (const pending of waiting.splice(0)) pending(false);
    for (const [controller, restore] of controllers) {
      controller.abort();
      restore();
    }
    controllers.clear();
    syncPhotoDownload();
    status?.reset();
  };
  return { downloadViewerMedia, syncPhotoDownload, syncWallpaperDownload, resetDownloadStatus };
};
})();
