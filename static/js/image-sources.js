(() => {
'use strict';

  const isAvatarImage = (value) => /^(?:blob:|data:image\/|(?:(?:https?:\/\/takt-api\.localhost|takt-api:\/\/localhost))?\/api\/users\/\d+\/avatar(?:\?|$))/i.test(String(value || ''));
  const avatarUserId = (value) => {
    const match = String(value || '').match(/^(?:(?:https?:\/\/takt-api\.localhost|takt-api:\/\/localhost))?\/api\/users\/(\d+)\/avatar(?:\?|$)/i);
    return match ? Number(match[1]) : 0;
  };
  const isNativeApiImageSource = (value) => /^(?:https?:\/\/takt-api\.localhost|takt-api:\/\/localhost)\/api\//i.test(String(value || ''));
  const isNativeApiResource = (value) => isNativeApiImageSource(value);
  // Share protected requests without changing their exact, authenticated URLs.
  const protectedImageLoads = new Map();
  const delayedAvatars = new Map();
  const readyAvatars = new Map();
  const maxAvatarBytes = 4 * 1024 * 1024;
  const maxReadyAvatars = 32;
  let readyAvatarBytes = 0;
  let avatarGeneration = 0;
  const releaseProtectedImage = (source, entry) => {
    if (entry.users || readyAvatars.get(source) === entry) return;
    if (protectedImageLoads.get(source) === entry) protectedImageLoads.delete(source);
    if (entry.url) URL.revokeObjectURL(entry.url);
  };
  const forgetAvatar = (source, entry) => {
    readyAvatars.delete(source);
    readyAvatarBytes -= entry.bytes;
    releaseProtectedImage(source, entry);
  };
  const clearAvatarImageCache = () => {
    avatarGeneration++;
    delayedAvatars.clear();
    for (const [source, entry] of readyAvatars) forgetAvatar(source, entry);
    // Detach pending requests as well, so they cannot refill a cleared cache.
    for (const source of protectedImageLoads.keys()) {
      if (avatarUserId(source)) protectedImageLoads.delete(source);
    }
  };
  const rememberAvatar = (source, entry) => {
    if (!avatarUserId(source) || !/[?&]v=[^&#]+/.test(source)
      || protectedImageLoads.get(source) !== entry || entry.bytes > maxAvatarBytes) return;
    if (!readyAvatars.delete(source)) readyAvatarBytes += entry.bytes;
    readyAvatars.set(source, entry);
    while (readyAvatars.size > maxReadyAvatars || readyAvatarBytes > maxAvatarBytes) {
      const [oldSource, oldEntry] = readyAvatars.entries().next().value;
      forgetAvatar(oldSource, oldEntry);
    }
  };
  const fetchImageBlob = async (source, reload, avatar) => {
    const options = { cache: reload ? 'reload' : 'force-cache', credentials: 'include' };
    const controller = avatar && typeof AbortController === 'function' ? new AbortController() : null;
    if (controller) options.signal = controller.signal;
    const read = fetch(source, options).then(response => {
      if (!response.ok) throw Object.assign(new Error(`Image request failed (${response.status})`), {status: response.status});
      return response.blob();
    });
    if (!controller) return read;
    // A suspended WebView can also stall after headers. Bound the complete
    // shared read so all copies can retry, even if the bridge ignores abort.
    let timer;
    try {
      return await Promise.race([read, new Promise((_, reject) => {
        timer = window.setTimeout(() => {
          reject(new Error('Avatar read timed out'));
          controller.abort();
        }, 10000);
      })]);
    } finally { window.clearTimeout(timer); }
  };
  const acquireProtectedImage = (source, reload) => {
    const avatar = Boolean(avatarUserId(source));
    let entry = protectedImageLoads.get(source);
    if (!entry) {
      entry = { users: 0, url: '', bytes: 0, promise: null };
      protectedImageLoads.set(source, entry);
      entry.promise = fetchImageBlob(source, avatar && reload, avatar).then(blob => {
        if (!String(blob.type || '').toLowerCase().startsWith('image/') || !Number(blob.size) || Number(blob.size) > 4 * 1024 * 1024) {
          throw new Error('Invalid protected image response');
        }
        entry.bytes = blob.size;
        entry.url = URL.createObjectURL(blob);
        return entry.url;
      }).catch((error) => {
        if (protectedImageLoads.get(source) === entry) protectedImageLoads.delete(source);
        throw error;
      });
    }
    entry.users += 1;
    let released = false;
    return {
      url: entry.url, promise: entry.promise, rememberAvatar: () => rememberAvatar(source, entry),
      invalidate: () => {
        if (!avatar || protectedImageLoads.get(source) !== entry) return;
        protectedImageLoads.delete(source);
        if (readyAvatars.get(source) === entry) forgetAvatar(source, entry);
      },
      release: () => {
        if (released) return;
        released = true;
        entry.users -= 1;
        releaseProtectedImage(source, entry);
      },
    };
  };
  // The list, header and message rows can mount between attempts. Keep a
  // single retry budget for the exact URL, including its owner and revision.
  const retryAvatar = (source, attempt, retries, delay) => {
    let pending = delayedAvatars.get(source);
    if (!pending) {
      pending = {retries, attempts: []};
      delayedAvatars.set(source, pending);
      window.setTimeout(() => {
        if (delayedAvatars.get(source) === pending) delayedAvatars.delete(source);
        for (const run of pending.attempts) run();
      }, delay);
    }
    pending.attempts.push(attempt);
  };
  const loadImageSource = (image, value, options = {}) => {
    const token = crypto.randomUUID();
    image.dataset.imageLoadToken = token;
    const generation = avatarGeneration;
    const retryLimit = Math.max(0, Number(options.retries ?? 2));
    let retries = retryLimit;
    const attempt = () => {
      if (image.dataset.imageLoadToken !== token) return;
      if (options.retainAvatar && generation !== avatarGeneration) { options.onError?.({name:'AbortError'}); return; }
      const source = String(value || '');
      const pending = options.retainAvatar && delayedAvatars.get(source);
      if (pending) {
        retries = Math.min(retries, pending.retries);
        pending.attempts.push(attempt);
        return;
      }
      let imageLease = null;
      const releaseObjectUrl = () => {
        imageLease?.release();
        imageLease = null;
      };
      const loaded = () => {
        image.removeEventListener?.('error', failed);
        if (image.dataset.imageLoadToken === token && options.retainAvatar) imageLease?.rememberAvatar();
        if (imageLease) window.setTimeout(releaseObjectUrl, 0);
      };
      const failed = (error) => {
        image.removeEventListener?.('load', loaded);
        image.removeEventListener?.('error', failed);
        const lease = imageLease;
        if (image.dataset.imageLoadToken === token) lease?.invalidate();
        releaseObjectUrl();
        if (image.dataset.imageLoadToken !== token) return;
        const permanent = options.retainAvatar && [401, 403, 404].includes(error?.status);
        if (retries > 0 && !permanent) {
          retries -= 1;
          const delay = 240 * (3 - retries);
          if (lease && options.retainAvatar) retryAvatar(source, attempt, retries, delay);
          else window.setTimeout(attempt, delay);
        } else options.onError?.(error);
      };
      if (!options.protectedBlob || (!isNativeApiImageSource(source) && !/^\/api\/users\/\d+\/avatar(?:\?|$)/i.test(source))) {
        image.addEventListener('load', loaded, { once: true });
        image.addEventListener('error', failed, { once: true });
        image.src = source;
        return;
      }
      imageLease = acquireProtectedImage(source, options.reload || retries < retryLimit);
      const assign = (objectUrl) => {
        if (!imageLease) return;
        if (image.dataset.imageLoadToken !== token) {
          releaseObjectUrl();
          return;
        }
        image.addEventListener('load', loaded, { once: true });
        image.addEventListener('error', failed, { once: true });
        image.src = objectUrl;
      };
      if (imageLease.url) assign(imageLease.url);
      else void imageLease.promise.then(assign).catch(failed);
    };
    attempt();
    return image;
  };
  const rasterImageExtensions = {
    jpe:'image/jpeg', pjpeg:'image/jpeg', jpg:'image/jpeg', jpeg:'image/jpeg', jfif:'image/jpeg', png:'image/png', apng:'image/png',
    gif:'image/gif', webp:'image/webp', avif:'image/avif', heic:'image/heic', heif:'image/heic',
    bmp:'image/bmp', dib:'image/bmp', tif:'image/tiff', tiff:'image/tiff',
    ico:'image/vnd.microsoft.icon', cur:'image/vnd.microsoft.icon', jp2:'image/jp2', j2k:'image/jp2',
    jpc:'image/jp2', jpx:'image/jp2', jpf:'image/jp2', pcx:'image/x-pcx', tga:'image/x-tga',
    ppm:'image/x-portable-pixmap', pgm:'image/x-portable-pixmap', pbm:'image/x-portable-pixmap',
    pnm:'image/x-portable-pixmap', qoi:'image/qoi', dds:'image/vnd-ms.dds', psd:'image/vnd.adobe.photoshop',
  };
  const imageMimeAliases = {
    'image/jpg':'image/jpeg', 'image/pjpeg':'image/jpeg', 'image/x-png':'image/png', 'image/apng':'image/png',
    'image/x-heic':'image/heic', 'image/x-heif':'image/heic', 'application/heic':'image/heic', 'application/heif':'image/heic', 'image/heif':'image/heic', 'image/heif-sequence':'image/heic', 'image/heic-sequence':'image/heic',
    'image/x-windows-bmp':'image/bmp', 'image/x-ms-bmp':'image/bmp', 'image/x-bmp':'image/bmp', 'image/x-tiff':'image/tiff',
    'image/x-icon':'image/vnd.microsoft.icon', 'image/ico':'image/vnd.microsoft.icon',
    'image/jpeg2000':'image/jp2', 'image/jpx':'image/jp2', 'image/x-pcx':'image/x-pcx',
    'image/x-portable-bitmap':'image/x-portable-pixmap', 'image/x-portable-graymap':'image/x-portable-pixmap',
    'image/x-portable-anymap':'image/x-portable-pixmap', 'image/tga':'image/x-tga', 'image/x-targa':'image/x-tga',
    'image/vnd.adobe.photoshop':'image/vnd.adobe.photoshop', 'application/vnd.adobe.photoshop':'image/vnd.adobe.photoshop',
    'image/dds':'image/vnd-ms.dds',
  };
  const imageAttachmentType = (value) => {
    const raw = typeof value === 'string' ? value : value?.content_type || value?.fileType || value?.type || '';
    const type = String(raw).toLowerCase().split(';', 1)[0].trim();
    if (type && !['application/octet-stream', 'binary/octet-stream', 'application/unknown'].includes(type)) return imageMimeAliases[type] || type;
    const name = typeof value === 'object' ? value?.name || value?.fileName || '' : '';
    return rasterImageExtensions[String(name).split('.').at(-1).toLowerCase()] || type;
  };
  const rasterImageTypes = new Set(Object.values(rasterImageExtensions));
  const normalizedImageFile = (file) => {
    const type = imageAttachmentType(file);
    return file && type !== file.type && rasterImageTypes.has(type)
      ? new File([file], file.name, {type, lastModified:file.lastModified}) : file;
  };
  const previewableAttachmentKind = (contentType) => {
    const normalized = imageAttachmentType(contentType);
    if (normalized.startsWith('video/')) return 'video';
    return rasterImageTypes.has(normalized) ? 'image' : '';
  };
  const attachmentPreviewUrl = (attachment, variant = 'display') => {
    // Prepared outbox previews keep a large original available to the viewer
    // without decoding it again in every pending bubble. They are local-only.
    if (String(attachment?.local_preview_url || '').startsWith('blob:')) return attachment.local_preview_url;
    const value = String(attachment?.url || '');
    if (!/\/api\/attachments\/\d+(?:\?|$)/.test(value)) return value;
    const url = new URL(value, location.href);
    url.searchParams.set('preview', variant === 'thumb' ? 'thumb' : 'display');
    return url.href;
  };
  const attachmentViewUrl = (attachment) => {
    const value = String(attachment?.url || '');
    const type = imageAttachmentType(attachment);
    if (previewableAttachmentKind(type) !== 'image' || ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif'].includes(type)
        || !/\/api\/attachments\/\d+(?:\?|$)/.test(value)) return value;
    const url = new URL(value, location.href);
    url.searchParams.set('preview', 'full');
    return url.href;
  };
  const attachmentPlaybackUrl = (attachment) => {
    const value = String(attachment?.url || '');
    if (!/\/api\/attachments\/\d+(?:\?|$)/.test(value)) return value;
    const url = new URL(value, location.href);
    url.searchParams.set('playback', '1');
    url.searchParams.set('playback_ready', '1');
    return url.href;
  };

  // A uniform fade-in makes a poor video cover. Sample just 256 pixels
  // and use the same brightness and contrast thresholds as the server.
  const laterPosterTime = (video) => {
    const target = Math.min(2.5, video.duration * .65);
    if (!Number.isFinite(video.duration) || target < video.currentTime + .15) return 0;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 16;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(video, 0, 0, 16, 16);
      const { data } = ctx.getImageData(0, 0, 16, 16);
      let sum = 0, squares = 0;
      for (let i = 0; i < data.length; i += 4) {
        const y = data[i] * .299 + data[i + 1] * .587 + data[i + 2] * .114;
        sum += y;
        squares += y * y;
      }
      const mean = sum / 256;
      return mean < 12 && squares / 256 - mean * mean < 16 ? target : 0;
    } catch { return 0; } // A cross-origin video may forbid pixel access.
  };

  window.TaktImageSources = {
    laterPosterTime,
    isAvatarImage, avatarUserId, isNativeApiResource, loadImageSource, clearAvatarImageCache, imageAttachmentType, normalizedImageFile,
    previewableAttachmentKind, attachmentPreviewUrl, attachmentViewUrl, attachmentPlaybackUrl,
  };
})();
