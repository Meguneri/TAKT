(() => {
'use strict';

window.TaktMediaDownload = ({
  getItem, mediaViewerDownload, mediaViewerVideoDownload, waitForClientOperation, heroStickerBlob, formatSize, showToast, tr,
}) => {
  const extensionByMime = {
    'image/gif': 'gif', 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/png': 'png',
    'video/mp4': 'mp4', 'video/webm': 'webm',
  };
  const notifyDownload = (label, tone) => showToast(label, { tone, placement: 'bottom' });
  const downloadViewerMedia = async (providedItem = null, downloadButton = mediaViewerDownload) => {
    const item = providedItem || getItem();
    const downloadButtons = providedItem ? [downloadButton] : [mediaViewerDownload, mediaViewerVideoDownload];
    const bundledSticker = item?.kind === 'sticker' && /\/(?:api|static)\/packs\/hots\/stickers-(?:v1|heroes-v2-0[1-7])\.svg#/.test(item.url || '');
    if (!item?.url || downloadButtons.some((button) => button.disabled)) return;
    const originalTitles = downloadButtons.map((button) => button.title);
    downloadButtons.forEach((button) => { button.disabled = true; button.dataset.downloadBusy = 'true'; });
    try {
      const sourceUrl = new URL(item.originalUrl || item.url, location.href);
      const guessedExtension = item.kind === 'video' ? 'mp4' : item.kind === 'gif' ? 'gif' : 'jpg';
      const guessedMime = item.mime || (item.kind === 'video' ? 'video/mp4' : item.kind === 'gif' ? 'image/gif' : 'image/jpeg');
      const rawName = String(item.download || item.title || `takt-${item.kind}`);
      const safeBaseName = rawName.replace(/\.[a-z0-9]{2,5}$/i, '')
        .replace(/[^\p{L}\p{N}._-]+/gu, '-').slice(0, 80) || 'takt-media';
      const existingExtension = rawName.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase();
      const nativeFileName = item.kind === 'file' ? rawName : `${safeBaseName}.${existingExtension || guessedExtension}`;
      let lastProgress;
      const nativeResult = await window.TaktNativeDownloads?.download?.(sourceUrl.href, nativeFileName, ({ received, total }) => {
        const progress = total ? `${Math.min(100, Math.round(received / total * 100))}%` : formatSize(received);
        if (progress === lastProgress) return;
        lastProgress = progress;
        downloadButtons.forEach((button) => {
          button.title = `${tr('Скачивание', 'Downloading')} · ${progress}`;
          button.dataset.downloadProgress = progress;
        });
      });
      if (nativeResult) {
        if (nativeResult.status === 'saved') notifyDownload(tr('Файл сохранён', 'File saved'), 'success');
        return;
      }
      const nativeUrl = new URL(sourceUrl);
      if (nativeUrl.origin === location.origin) nativeUrl.searchParams.set('download', '1');
      if (nativeUrl.origin === location.origin && /^\/api\/attachments\/\d+$/.test(nativeUrl.pathname)) {
        const controller = new AbortController();
        const metadata = await waitForClientOperation(fetch(nativeUrl, { method: 'HEAD', credentials: 'same-origin', cache: 'no-store', signal: controller.signal }), 15000, () => controller.abort());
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
      const controller = new AbortController();
      const blob = bundledSticker ? await waitForClientOperation(heroStickerBlob(item.url), 15000) : await waitForClientOperation((async () => {
        const response = await fetch(sourceUrl, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal });
        if (!response.ok) throw new Error('download');
        return response.blob();
      })(), 60000, () => controller.abort());
      const extension = extensionByMime[blob.type] || existingExtension || guessedExtension;
      const fileName = `${safeBaseName}.${extension}`;
      if (bundledSticker) {
        const result = await window.TaktNativeDownloads?.saveStickerPng?.(blob, fileName);
        if (result) {
          if (result.status === 'saved') notifyDownload(tr('Стикер сохранён в «Загрузки/Такт»', 'Sticker saved to Downloads/Takt'), 'success');
          return;
        }
      }
      if (typeof File === 'function' && navigator.share && navigator.canShare) {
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
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl; link.download = fileName;
      document.body.append(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
    } catch {
      notifyDownload(tr('Не удалось скачать файл. Проверьте соединение и повторите попытку.', 'Could not download the file. Check your connection and retry.'));
    } finally {
      downloadButtons.forEach((button, index) => {
        button.disabled = false;
        button.title = originalTitles[index] || '';
        delete button.dataset.downloadProgress;
        delete button.dataset.downloadBusy;
      });
    }
  };

  return { downloadViewerMedia };
};
})();
