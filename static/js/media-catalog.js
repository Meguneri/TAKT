(() => {
'use strict';

window.TaktMediaCatalog = ({ requestJson, motionPreference, tr }) => {
  let configPromise = null;
  let pendingSearch = null;

  const giphyRendition = (item, preview = false, kind = 'gif') => {
    const images = item?.images || {};
    const candidates = preview
      ? motionPreference.matches
        ? ['fixed_width_small_still', 'fixed_height_small_still', 'fixed_width_still', 'fixed_width_small', 'fixed_width']
        : ['fixed_width_small', 'fixed_width', 'fixed_height_small', 'downsized']
      : kind === 'sticker'
        ? ['original', 'downsized', 'fixed_width']
        : ['downsized_medium', 'downsized', 'original'];
    for (const name of candidates) {
      const rendition = images[name];
      const value = rendition?.webp || rendition?.url;
      if (!preview && kind === 'sticker' && Number(rendition?.webp ? rendition.webp_size : rendition?.size) > 8 * 1024 * 1024) continue;
      if (typeof value === 'string' && value.startsWith('https://')) return {
        url: value,
        width: Number(rendition.width) || null,
        height: Number(rendition.height) || null,
      };
    }
    return null;
  };

  const giphyPoster = (item) => {
    const images = item?.images || {};
    for (const name of ['downsized_still', 'original_still', 'fixed_width_still', 'fixed_width_small_still', 'fixed_height_small_still']) {
      const rendition = images[name];
      const value = rendition?.url;
      if (Number(rendition?.size) > 1024 * 1024) continue;
      if (typeof value === 'string' && value.startsWith('https://')) return {
        url: value, width: Number(rendition.width) || null, height: Number(rendition.height) || null,
      };
    }
    return null;
  };

  const normalizeGiphyItem = (item, kind) => {
    const preview = giphyRendition(item, true, kind);
    const poster = giphyPoster(item) || preview;
    const media = giphyRendition(item, false, kind);
    if (!preview?.url || !media?.url || !item?.id) return null;
    return {
      id: String(item.id), title: String(item.title || ''), url: media.url, previewUrl: poster.url,
      catalogPreviewUrl: preview.url, kind, width: media.width || poster.width, height: media.height || poster.height,
      analytics: item.analytics?.onsent?.url || '',
    };
  };

  function cancelSearch() {
    pendingSearch?.abort();
    pendingSearch = null;
  }

  async function search({ kind, lang, query }) {
    cancelSearch();
    const controller = new AbortController();
    pendingSearch = controller;
    const { signal } = controller;
    try {
      if (!configPromise) configPromise = requestJson('/api/media/config').catch(error => {
        configPromise = null;
        throw error;
      });
      const config = await configPromise;
      if (signal.aborted) return null;
      if (!config.enabled) throw new Error(tr('Каталог GIPHY пока не подключён', 'The GIPHY catalog is not connected yet'));
      const params = new URLSearchParams({ kind, lang });
      if (query) params.set('q', query);
      const data = await requestJson('/api/media/giphy?' + params, { signal });
      if (signal.aborted) return null;
      return Array.isArray(data.data) ? data.data.map(item => normalizeGiphyItem(item, kind)).filter(Boolean) : [];
    } catch (error) {
      if (signal.aborted) return null;
      throw error;
    } finally {
      if (pendingSearch === controller) pendingSearch = null;
    }
  }

  return { search, cancelSearch };
};
})();
