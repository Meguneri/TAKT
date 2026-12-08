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
  const readyAvatars = new Map();
  const maxAvatarBytes = 4 * 1024 * 1024;
  const maxReadyAvatars = 32;
  let readyAvatarBytes = 0;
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
  const acquireProtectedImage = (source) => {
    let entry = protectedImageLoads.get(source);
    if (!entry) {
      entry = { users: 0, url: '', bytes: 0, promise: null };
      protectedImageLoads.set(source, entry);
      entry.promise = fetch(source, { cache: 'force-cache', credentials: 'include' }).then(async (response) => {
        if (!response.ok) throw new Error(`Image request failed (${response.status})`);
        const blob = await response.blob();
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
    return { url: entry.url, promise: entry.promise, rememberAvatar: () => rememberAvatar(source, entry), release: () => {
      if (released) return;
      released = true;
      entry.users -= 1;
      releaseProtectedImage(source, entry);
    } };
  };
  const loadImageSource = (image, value, options = {}) => {
    const token = crypto.randomUUID();
    image.dataset.imageLoadToken = token;
    let retries = Math.max(0, Number(options.retries ?? 2));
    const attempt = () => {
      if (image.dataset.imageLoadToken !== token) return;
      const source = String(value || '');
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
      const failed = () => {
        image.removeEventListener?.('load', loaded);
        image.removeEventListener?.('error', failed);
        releaseObjectUrl();
        if (image.dataset.imageLoadToken !== token) return;
        if (retries > 0) {
          retries -= 1;
          window.setTimeout(attempt, 240 * (3 - retries));
        } else options.onError?.();
      };
      if (!options.protectedBlob || (!isNativeApiImageSource(source) && !/^\/api\/users\/\d+\/avatar(?:\?|$)/i.test(source))) {
        image.addEventListener('load', loaded, { once: true });
        image.addEventListener('error', failed, { once: true });
        image.src = source;
        return;
      }
      imageLease = acquireProtectedImage(source);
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
    return url.href;
  };

  window.TaktImageSources = {
    isAvatarImage, avatarUserId, isNativeApiResource, loadImageSource, clearAvatarImageCache, imageAttachmentType, normalizedImageFile,
    previewableAttachmentKind, attachmentPreviewUrl, attachmentViewUrl, attachmentPlaybackUrl,
  };
})();
