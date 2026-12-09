(() => {
'use strict';

window.TaktMessageLinkInteractions = ({
  app, safeMessageUrl, youtubeVideoId, nativeShellDetected, mobileLayoutPreference,
  requestJson, waitForClientOperation, showToast, tr,
}) => {
  const hasSelectedTextWithin = (element) => {
    const selection = window.getSelection?.();
    if (!element || !selection || selection.isCollapsed) return false;
    try { if (!selection.toString()) return false; } catch { return false; }
    for (let index = 0; index < selection.rangeCount; index += 1) {
      try {
        const range = selection.getRangeAt(index);
        if (element.contains(range.commonAncestorContainer)
          || range.intersectsNode?.(element)) return true;
      } catch {}
    }
    return false;
  };

  const clearMobileMessageSelection = () => {
    if (!mobileLayoutPreference.matches) return;
    const selection = window.getSelection?.();
    if (selection && !selection.isCollapsed) selection.removeAllRanges();
  };

  const handleExternalMessageLink = (event) => {
    if (event.defaultPrevented || (event.button !== undefined && event.button !== 0 && event.button !== 1)) return;
    const invoke = window.__TAURI__?.core?.invoke;
    if (typeof invoke !== 'function') return; // Browser links retain normal navigation and modifiers.
    const link = event.target.closest?.('a.message-link, a.message-link-preview, .shared-links a, a.settings-download-link');
    if (!link || link.hasAttribute('download')) return;
    if (hasSelectedTextWithin(link.closest?.('.message-row') || link)) return;
    event.preventDefault();
    const url = safeMessageUrl(link.href);
    if (!url || url.username || url.password) { showToast(tr('Эту ссылку открыть нельзя', 'This link cannot be opened')); return; }
    const isDownloadLink = link.matches?.('a.settings-download-link') === true;
    const controller = isDownloadLink ? new AbortController() : null;
    let openingBrowser = false;
    const prepare = isDownloadLink
      ? requestJson('/api/downloads/link', { method: 'POST', body: '{}', signal: controller.signal }).then((grant) => {
          if (typeof grant.token !== 'string' || !grant.token) throw new Error(tr('Не удалось создать ссылку', 'Could not create a link'));
          url.pathname = '/downloads';
          url.hash = grant.token;
          return url.href;
        })
      : Promise.resolve(url.href);
    void waitForClientOperation(prepare.then((externalUrl) => {
      openingBrowser = true;
      return invoke('open_external_url', { url: externalUrl });
    }), 8000, () => controller?.abort())
      .catch((error) => {
        const unsupported = openingBrowser && /not found|unknown command|not allowed|not permitted/i.test(String(error?.message || error));
        showToast(unsupported
          ? tr('Для открытия ссылок обновите приложение «Такт» до 0.8.6 или новее.', 'Update the Takt app to 0.8.6 or newer to open links.')
          : isDownloadLink
            ? tr('Не удалось открыть страницу скачивания. Проверьте соединение и попробуйте ещё раз.', 'Could not open the download page. Check your connection and retry.')
            : tr('Не удалось открыть браузер. Попробуйте ещё раз или скопируйте ссылку.', 'Could not open the browser. Retry or copy the link.'));
      });
  };

  const handleYoutubeMessageLink = (event) => {
    if (!nativeShellDetected || event.defaultPrevented || (event.button !== undefined && event.button !== 0) || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest?.('a.message-link, a.message-link-preview, .shared-links a');
    if (!link || link.hasAttribute('download') || link.hasAttribute('data-youtube-external')) return;
    if (hasSelectedTextWithin(link.closest?.('.message-row') || link)) return;
    const url = safeMessageUrl(link.href);
    if (!url || (!youtubeVideoId(url) && !/\.(mp4|webm|ogv|mov|m4v)$/i.test(url.pathname))) return;
    const invoke = window.__TAURI__?.core?.invoke;
    if (typeof invoke !== 'function') return;
    event.preventDefault();
    void waitForClientOperation(Promise.resolve().then(() => invoke('open_external_url', { url: url.href })), 8000)
      .catch(() => showToast(tr('Не удалось открыть видео. Попробуйте снова.', 'Could not open the video. Try again.')));
  };

  const bindMessageLinks = () => {
    app.addEventListener('click', handleYoutubeMessageLink);
    app.addEventListener('click', handleExternalMessageLink);
    app.addEventListener('auxclick', handleExternalMessageLink);
  };

  return { hasSelectedTextWithin, clearMobileMessageSelection, bindMessageLinks };
};
})();
