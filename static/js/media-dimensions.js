(() => {
'use strict';

window.TaktMediaDimensions = ({
  mediaDimensionCache, mediaDimensionCacheLimit, persistMediaDimensions, deletePersistedMediaDimensions, requestJson,
}) => {
  const reportedMediaDimensions = new Map();

  const mediaDimensionKey = (message) => {
    if (message?.attachment?.id) return `attachment:${message.attachment.id}`;
    if (message?.media?.provider_id) return `provider:${message.media.provider || 'giphy'}:${message.media.provider_id}`;
    const url = message?.attachment?.url || message?.media?.url || '';
    return url ? `url:${url}` : '';
  };

  const knownMediaDimensions = (message) => {
    const source = message?.attachment || message?.media;
    const width = Number(source?.width);
    const height = Number(source?.height);
    if (width > 0 && height > 0) return { width, height };
    return mediaDimensionCache.get(mediaDimensionKey(message)) || null;
  };

  const learnMediaDimensions = (message, rawWidth, rawHeight) => {
    const source = message?.attachment || message?.media;
    if (Number(source?.width) > 0 && Number(source?.height) > 0) return;
    const width = Math.round(Number(rawWidth));
    const height = Math.round(Number(rawHeight));
    const key = mediaDimensionKey(message);
    if (!key || !(width > 0) || !(height > 0) || width > 8192 || height > 8192) return;
    const previous = mediaDimensionCache.get(key);
    if (previous?.width !== width || previous?.height !== height) {
      mediaDimensionCache.delete(key);
      mediaDimensionCache.set(key, { width, height });
      while (mediaDimensionCache.size > mediaDimensionCacheLimit) {
        const staleKey = mediaDimensionCache.keys().next().value;
        mediaDimensionCache.delete(staleKey);
        void deletePersistedMediaDimensions(staleKey).catch(() => {});
      }
      void persistMediaDimensions(key, width, height).catch(() => {});
    }
    const attachmentId = Number(message?.attachment?.id);
    if (attachmentId <= 0 || !Number.isSafeInteger(attachmentId) || reportedMediaDimensions.has(attachmentId)) return;
    const report = Symbol();
    reportedMediaDimensions.set(attachmentId, report);
    void requestJson('/api/attachments/' + attachmentId + '/dimensions', {
      method: 'PATCH', body: JSON.stringify({ width, height }),
    }).catch(() => {
      if (reportedMediaDimensions.get(attachmentId) === report) reportedMediaDimensions.delete(attachmentId);
    });
  };

  return { mediaDimensionKey, knownMediaDimensions, learnMediaDimensions,
    resetDimensionReports: () => reportedMediaDimensions.clear() };
};
})();
