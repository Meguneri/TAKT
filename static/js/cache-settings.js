(() => {
'use strict';

window.TaktCacheSettings = ({
  app, tr, formatSize, getMediaPreviewBytes, clearReadyMediaPreviews, clearVideoThumbnails, requestOutboxJson, showToast,
}) => {
  const hint = app.querySelector('[data-cache-settings-hint]');
  const cacheCurrent = app.querySelector('[data-cache-current]');
  const result = app.querySelector('[data-cache-result]');
  const native = app.dataset.appShell === 'native';
  const validBytes = (value) => Number.isFinite(value) && value >= 0;
  const staticCacheNames = async () => (await window.caches.keys()).filter((name) => name.startsWith('takt-static-'));
  let pendingMeasurement = null;
  let clearing = false;

  const measureStaticCacheBytes = async () => {
    if (!window.caches) return null;
    try {
      let total = 0;
      for (const name of await staticCacheNames()) {
        const cache = await window.caches.open(name);
        for (const request of await cache.keys()) {
          const response = await cache.match(request);
          if (!response) continue;
          const header = response.headers.get('x-takt-cache-bytes');
          const recorded = header?.trim() ? Number(header) : NaN;
          total += validBytes(recorded) ? recorded : (await response.blob()).size;
        }
      }
      return total;
    } catch { return null; }
  };

  const refreshCacheSettingsHint = ({ fresh = false } = {}) => {
    if (!hint || !cacheCurrent) return Promise.resolve();
    if (!fresh && (pendingMeasurement || clearing)) return pendingMeasurement || Promise.resolve();
    if (fresh) cacheCurrent.textContent = tr('Считаем…', 'Calculating…');
    const base = native
      ? tr('Лимит медиакэша: 128 МБ на диске и 32 МБ в памяти; быстрые превью — ещё до 16 МБ в памяти. Просроченные файлы удаляются при запуске.', 'Media-cache limit: 128 MB on disk and 32 MB in memory; ready previews use up to another 16 MB in memory. Expired files are removed at startup.')
      : tr('Служебный кэш ограничен 32 МБ; быстрые превью — до 16 МБ в памяти. Дисковым HTTP-кэшем управляет браузер.', 'The static cache is limited to 32 MB; ready previews use up to 16 MB in memory. The browser manages its HTTP disk cache.');
    if (!hint.textContent || fresh) hint.textContent = base;
    const measurement = Promise.all([
      navigator.storage?.estimate?.().catch(() => null) || null,
      measureStaticCacheBytes(),
      native && typeof window.__TAURI__?.core?.invoke === 'function'
        ? window.__TAURI__.core.invoke('native_cache_stats').catch(() => null)
        : null,
    ]).then(([estimate, staticCacheBytes, nativeStats]) => {
      if (pendingMeasurement !== measurement) return;
      const readyMediaPreviewBytes = getMediaPreviewBytes();
      const rows = [
        [estimate?.usage, tr('Данные сайта сейчас', 'Site data now')],
        [staticCacheBytes, tr('Служебный кэш', 'Static cache')],
        [nativeStats?.diskBytes, tr('Нативный медиакэш сейчас', 'Native media cache now')],
        [nativeStats?.memoryBytes, tr('В памяти приложения', 'In app memory')],
        [readyMediaPreviewBytes || null, tr('Быстрые превью', 'Ready previews')],
      ];
      const details = rows.filter(([bytes]) => validBytes(bytes)).map(([bytes, label]) => label + ': ' + formatSize(bytes));
      const parts = [staticCacheBytes, nativeStats?.diskBytes, nativeStats?.memoryBytes, readyMediaPreviewBytes].filter(validBytes);
      if (parts.length) {
        const totalBytes = parts.reduce((sum, value) => sum + value, 0);
        cacheCurrent.textContent = formatSize(totalBytes);
      } else cacheCurrent.textContent = tr('Недоступно', 'Unavailable');
      const description = tr('Очистка сохраняет сообщения и черновики.', 'Clearing keeps messages and drafts.');
      const extra = details.length ? details.join(' · ') + '. ' : '';
      hint.textContent = extra + base + ' ' + description;
    }).finally(() => {
      if (pendingMeasurement === measurement) pendingMeasurement = null;
    });
    pendingMeasurement = measurement;
    return measurement;
  };

  const clearCache = async (button) => {
    if (clearing || button.disabled) return;
    clearing = true;
    button.disabled = true;
    if (result) result.textContent = tr('Очищаем кэш…', 'Clearing cache…');
    pendingMeasurement = null;
    try {
      clearReadyMediaPreviews();
      clearVideoThumbnails();
      window.TaktImageSources?.clearAvatarImageCache();
      if (window.caches) {
        const names = await staticCacheNames();
        await Promise.all(names.map((name) => window.caches.delete(name)));
      }
      await requestOutboxJson('/api/cache/clear', { method: 'POST' });
      await refreshCacheSettingsHint({ fresh: true });
      const done = tr('Кэш очищен. Сообщения и черновики сохранены.', 'Cache cleared. Messages and drafts are kept.');
      if (result) result.textContent = done;
      if (!result?.offsetWidth) showToast(done);
    } catch (error) {
      if (result) result.textContent = error.message;
      if (!result?.offsetWidth) showToast(error.message);
      await refreshCacheSettingsHint({ fresh:true });
    }
    finally { button.disabled = false; clearing = false; }
  };

  return { refreshCacheSettingsHint, clearCache };
};
})();
