(() => {
'use strict';

window.TaktLinkPreviews = ({
  firstMessageUrl, youtubeVideoId, requestJson, loadImageSource, make, tr,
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

  const messageLinkPreview = (body) => {
    const url = firstMessageUrl(body);
    if (!url) return null;
    const card = make('a', 'message-link-preview');
    card.href = url.href;
    card.target = '_blank';
    card.rel = 'noopener noreferrer';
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
