(() => {
'use strict';

window.TaktLinkPreviews = ({
  firstMessageUrl, youtubeVideoId, requestJson, loadImageSource, make, tr, messageArea,
}) => {
  const youtubePreviewTitleRequests = new Map();
  const youtubePreviewTitles = new Map();
  const youtubePreviewTitleLimit = 128;
  const youtubePreviewTitle = (videoId) => {
    if (!videoId) return Promise.resolve('');
    if (youtubePreviewTitles.has(videoId)) {
      const title = youtubePreviewTitles.get(videoId);
      youtubePreviewTitles.delete(videoId);
      youtubePreviewTitles.set(videoId, title);
      return Promise.resolve(title);
    }
    const pending = youtubePreviewTitleRequests.get(videoId);
    if (pending) return pending;
    const request = requestJson(`/api/link-preview/youtube/${videoId}/metadata`)
      .then((payload) => {
        const title = String(payload?.title || '').replace(/\s+/g, ' ').trim().slice(0, 300);
        youtubePreviewTitles.set(videoId, title);
        if (youtubePreviewTitles.size > youtubePreviewTitleLimit) {
          youtubePreviewTitles.delete(youtubePreviewTitles.keys().next().value);
        }
        return title;
      })
      .catch(() => '')
      .finally(() => youtubePreviewTitleRequests.delete(videoId));
    youtubePreviewTitleRequests.set(videoId, request);
    return request;
  };

  const loadYoutubePreview = (media) => {
    const videoId = media.dataset.youtubePreviewId;
    const image = media.querySelector('img');
    if (!image || !videoId) return;
    media.classList.remove('is-unavailable');
    const path = `/api/link-preview/youtube/${videoId}`;
    // WebViews load protected thumbnails through the same authenticated Blob
    // path as avatars. Keep the node so focus/online recovery can retry it.
    loadImageSource(image, window.taktNativeApiResourceUrl?.(path) || path, {
      protectedBlob: true,
      onError: () => media.classList.add('is-unavailable'),
    });
    void youtubePreviewTitle(videoId).then((title) => {
      const card = media.closest('.youtube-preview');
      const heading = card?.querySelector('.youtube-preview-title');
      if (!title || !heading) return;
      heading.textContent = title;
      heading.title = title;
      card.setAttribute('aria-label', `${tr('Открыть видео на YouTube', 'Open video on YouTube')}: ${title}`);
    });
  };

  const spotifyTrackId = (url) => url?.protocol === 'https:' && url.hostname === 'open.spotify.com'
    && !url.username && !url.password && !url.port
    ? url.pathname.match(/^\/(?:intl-[a-z]{2}\/)?track\/([A-Za-z0-9]{22})\/?$/)?.[1] || '' : '';
  const spotifyRequests = new Map();
  const spotifySelector = '.spotify-preview[data-spotify-track]';
  const spotifyPreview = (id) => {
    const cached = spotifyRequests.get(id);
    if (cached && (!cached.failedAt || Date.now() - cached.failedAt < 30000)) return cached.promise;
    spotifyRequests.delete(id);
    if (spotifyRequests.size >= 128) spotifyRequests.delete(spotifyRequests.keys().next().value);
    const entry = { failedAt: 0 };
    entry.promise = requestJson(`/api/link-preview/spotify/track/${id}`).catch((error) => {
      entry.failedAt = Date.now();
      throw error;
    });
    spotifyRequests.set(id, entry);
    return entry.promise;
  };
  const loadSpotifyCard = async (card) => {
    const id = card.dataset.spotifyTrack;
    if (card.dataset.spotifyState === 'loading' || card.dataset.spotifyState === 'ready') return;
    card.dataset.spotifyState = 'loading';
    try {
      const data = await spotifyPreview(id);
      card.querySelector('strong').textContent = data.title || tr('Трек Spotify', 'Spotify track');
      card.querySelector('small').textContent = data.artist || 'Spotify';
      if (data.cover_url === `/api/link-preview/spotify/track/${id}/cover`) {
        loadImageSource(card.querySelector('img'), window.taktNativeApiResourceUrl?.(data.cover_url) || data.cover_url, { protectedBlob: true });
      }
      card.dataset.spotifyState = 'ready';
      delete card.dataset.spotifyUnavailable;
    } catch {
      card.dataset.spotifyState = 'unavailable';
      card.dataset.spotifyUnavailable = 'true';
    }
  };
  const observedSpotifyCards = new WeakSet();
  const spotifyObserver = messageArea && typeof IntersectionObserver === 'function' && typeof MutationObserver === 'function'
    ? new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting || !messageArea.contains(entry.target)) continue;
        spotifyObserver.unobserve(entry.target);
        observedSpotifyCards.delete(entry.target);
        void loadSpotifyCard(entry.target);
      }
    }, { rootMargin: '160px' }) : null;
  if (spotifyObserver) {
    new MutationObserver((records) => {
      const roots = new Set();
      for (const record of records) {
        record.removedNodes.forEach((node) => roots.add(node));
        record.addedNodes.forEach((node) => roots.add(node));
      }
      const cards = new Set();
      for (const root of roots) {
        if (root.matches?.(spotifySelector)) cards.add(root);
        root.querySelectorAll?.(spotifySelector).forEach((card) => cards.add(card));
      }
      for (const card of cards) {
        const observed = observedSpotifyCards.has(card);
        if (!messageArea.contains(card)) {
          if (observed) spotifyObserver.unobserve(card);
          observedSpotifyCards.delete(card);
        } else if (!observed && !card.dataset.spotifyState) {
          spotifyObserver.observe(card);
          observedSpotifyCards.add(card);
        }
      }
    }).observe(messageArea, { childList: true, subtree: true });
  }
  if (messageArea) {
    window.addEventListener('online', () => {
      for (const [id, entry] of spotifyRequests) if (entry.failedAt) spotifyRequests.delete(id);
      for (const card of messageArea.querySelectorAll('[data-spotify-unavailable]')) void loadSpotifyCard(card);
    });
  }

  const spotifyLinkCard = (card, id) => {
    card.href = `https://open.spotify.com/track/${id}`;
    card.classList.add('spotify-preview');
    card.dataset.spotifyTrack = id;
    const artwork = make('span', 'spotify-preview-artwork', '♪');
    const image = make('img');
    image.alt = '';
    image.width = 96;
    image.height = 96;
    image.decoding = 'async';
    image.loading = 'lazy';
    image.addEventListener('load', () => artwork.classList.add('is-ready'), { once: true });
    artwork.append(image);
    const copy = make('span', 'message-link-preview-copy');
    copy.append(make('strong', '', tr('Трек Spotify', 'Spotify track')), make('small', '', 'Spotify'),
      make('span', 'spotify-preview-open', tr('Открыть в Spotify ↗', 'Open in Spotify ↗')));
    card.append(artwork, copy);
    if (!spotifyObserver) void loadSpotifyCard(card);
    return card;
  };

  const messageLinkPreview = (body) => {
    const url = firstMessageUrl(body);
    if (!url) return null;
    const card = make('a', 'message-link-preview');
    card.href = url.href;
    card.target = '_blank';
    card.rel = 'noopener noreferrer';
    const trackId = spotifyTrackId(url);
    if (trackId) return spotifyLinkCard(card, trackId);
    const videoId = youtubeVideoId(url);
    const directVideo = /\.(mp4|webm|ogv|mov|m4v)$/i.test(url.pathname);
    if (videoId) {
      card.classList.add('youtube-preview');
      const media = make('span', 'youtube-preview-media');
      media.dataset.youtubePreviewId = videoId;
      const play = make('span', 'youtube-preview-play');
      play.setAttribute('aria-hidden', 'true');
      const image = make('img');
      image.alt = '';
      image.width = 480;
      image.height = 270;
      image.loading = 'lazy';
      image.decoding = 'async';
      image.addEventListener('load', () => media.classList.add('is-ready'), { once: true });
      media.append(image, play);
      card.append(media);
    } else if (directVideo) {
      card.classList.add('youtube-preview');
      const preview = make('span', 'direct-video-preview');
      preview.setAttribute('aria-hidden', 'true');
      const play = make('span', 'youtube-preview-play');
      play.setAttribute('aria-hidden', 'true');
      card.append(preview, play);
    } else {
      card.append(make('span', 'message-link-preview-icon', '↗'));
      card.classList.add('without-image');
    }
    const copy = make('span', 'message-link-preview-copy');
    const isShort = videoId && url.pathname.startsWith('/shorts/');
    const title = make('strong', videoId ? 'youtube-preview-title' : '', videoId ? (isShort ? 'YouTube Shorts' : 'YouTube') : directVideo ? tr('Видео', 'Video') : url.hostname.replace(/^www\./, ''));
    copy.append(
      title,
      make('small', '', `${url.hostname.replace(/^www\./, '')}${url.pathname === '/' ? '' : url.pathname}`),
    );
    // Keep the video title at the top of the card. It remains a direct link
    // to YouTube while the thumbnail opens the in-chat player.
    if (videoId) card.prepend(copy);
    else card.append(copy);
    if (videoId) {
      loadYoutubePreview(card.querySelector('.youtube-preview-media'));
    }
    return card;
  };

  return { youtubePreviewTitle, loadYoutubePreview, messageLinkPreview };
};
})();
