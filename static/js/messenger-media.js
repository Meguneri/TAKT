(() => {
'use strict';

window.TaktMessengerMedia = ({
  app, topAppDialog, list, messageArea, messageInput, messageMenu, attachmentPopover, mediaViewer, make, tr, iconMarkup, formatSize,
  packagedDesktop, packagedAndroid, packagedMac, nativeShellDetected, motionPreference, mobileLayoutPreference,
  getLocale, getState, getUserId, getActiveChatId, getMenuMessage, getMessages, canReachServer,
  canSaveMessage, syncSavedAction, saveMessage,
  showToast, requestJson, waitForClientOperation, recordUiMetric, recordPreviewRetry, persistMediaDimensions, deletePersistedMediaDimensions,
  enqueueOutboxItem, dismissMobileKeyboard, showPopover, hidePopover, messageAuthorKey,
  playMotion, motionValue, easingValue, openAppDialog, syncCosmosAnimation, releaseConversationEnd,
}) => {
  const mediaPicker = app.querySelector('[data-media-picker]');
  const mediaSearch = app.querySelector('[data-media-search]');
  const mediaResults = app.querySelector('[data-media-results]');
  const mediaTabs = [...app.querySelectorAll('[data-media-tab]')];
  const emojiCategories = app.querySelector('[data-emoji-categories]');
  const stickerSources = app.querySelector('[data-sticker-sources]');
  const giphyAttribution = app.querySelector('[data-giphy-attribution]');
  const mediaViewerFavorite = app.querySelector('[data-viewer-favorite]');
  const mediaDimensionCacheLimit = 1024;
  const mediaDimensionCache = new Map();
  // A mounted/session-cached preview never changes shape after decoding or a
  // server refresh. Newly discovered dimensions are used after the next reload.
  const mediaPreviewLayoutCache = new Map();
  const revealedSpoilers = new Set();

  const {
    isAvatarImage, isNativeApiResource, loadImageSource, imageAttachmentType, normalizedImageFile, previewableAttachmentKind,
    attachmentPreviewUrl, attachmentViewUrl, attachmentPlaybackUrl,
  } = window.TaktImageSources;
  const {
    loadFullMediaImage, mediaFullObserver, releaseObservedMedia, attachmentPreviewImage, compactMediaPreview, prepareVideoThumbnail,
    cachedMediaPreview, takeMediaPreview, rememberMediaPreview, clearReadyMediaPreviews, clearVideoThumbnails,
    getMediaPreviewBytes, getMediaPreviewEpoch, outboxPreviewUrl, releaseOutboxPreview, prepareOutboxPreviewFrames,
  } = window.TaktMediaPreviews({
    messageArea, motionPreference, make, iconMarkup, previewableAttachmentKind,
    loadImageSource, attachmentPreviewUrl, attachmentPlaybackUrl, recordUiMetric, recordPreviewRetry,
    waitForClientOperation,
    isCurrentOutboxItem: (item) => Number(getActiveChatId()) === Number(item.chatId)
      && Number(getUserId()) === Number(item.userId),
  });

  const { attachmentPreviewLabel, compactMessagePreviewText, quoteNeedsExpansion, messageSummaryText,
    isGeneratedAlbumBody, chatCardMediaPreview } = window.TaktMessagePreviews({
    tr, make, previewableAttachmentKind, compactMediaPreview, getUserId,
  });
  const { safeMessageUrl, extractMessageLinks, firstMessageUrl, replyLinkPresentation, safeInlineVideoUrl,
    youtubeVideoId, youtubeEmbedUrl } = window.TaktMessageLinks({ tr, packagedDesktop, isNativeApiResource, nativeShellDetected });

  const { hasSelectedTextWithin, clearMobileMessageSelection, bindMessageLinks } = window.TaktMessageLinkInteractions({
    app, safeMessageUrl, youtubeVideoId, nativeShellDetected, mobileLayoutPreference,
    requestJson, waitForClientOperation, showToast, tr,
  });

  const { youtubePreviewTitle, loadYoutubePreview, messageLinkPreview } = window.TaktLinkPreviews({
    firstMessageUrl, youtubeVideoId, requestJson, loadImageSource, make, tr, messageArea,
  });

  const { setAvatar, makeAvatar, captureListAvatars, reuseListAvatar, retryVisibleImages } = window.TaktAvatars({
    mobileLayoutPreference,
    app, list, make, canReachServer, loadImageSource, isAvatarImage, avatarUserId: window.TaktImageSources.avatarUserId,
    loadYoutubePreview, getUserId,
  });

  const { mediaDimensionKey, knownMediaDimensions, learnMediaDimensions, resetDimensionReports } = window.TaktMediaDimensions({
    mediaDimensionCache, mediaDimensionCacheLimit, persistMediaDimensions, deletePersistedMediaDimensions, requestJson,
  });

  const {
    appendHotsText, hasHotsEmoji, heroStickerBlob, mediaFavoriteKey, favoriteItem, favoriteItemFromControl,
    syncFavoriteButtons, syncFavoriteMessageMenu, getFavoriteMedia, viewerFavoriteItem, loadFavoriteMedia, toggleMediaFavorite, setMediaFavoritesAccount,
    renderMediaPicker, openMediaPicker, handleMediaPickerClick, handleMediaPickerKey, bindMediaPicker,
  } = window.TaktMediaPicker({
    app, mediaPicker, mediaSearch, mediaResults, mediaTabs, emojiCategories, stickerSources, giphyAttribution,
    messageInput, messageMenu, attachmentPopover, mediaViewer, mediaViewerFavorite, mobileLayoutPreference, motionPreference,
    getLocale, getState, getChatId: getActiveChatId,
    getMenuMessage, getViewerItem: () => getViewerItem(),
    make, tr, iconMarkup, showToast, requestJson, waitForClientOperation, enqueueOutboxItem,
    dismissMobileKeyboard, showPopover, hidePopover,
  });

  const { attachmentUploadState, concealedSpoiler, applyMediaSpoiler, messageAttachment,
    mediaAlbumLayout, messageAttachmentAlbum, providerMedia, retainMessageMedia } = window.TaktMessageMedia({
    make, tr, iconMarkup, getLocale, formatSize, mediaPreviewLayoutCache, revealedSpoilers,
    mediaDimensionKey, knownMediaDimensions, learnMediaDimensions, previewableAttachmentKind,
    attachmentViewUrl, attachmentPreviewUrl, attachmentPlaybackUrl, imageAttachmentType, attachmentPreviewImage,
    mediaFullObserver, loadFullMediaImage, releaseObservedMedia, motionPreference, mediaFavoriteKey, syncFavoriteButtons,
    downloadViewerMedia: (...args) => downloadViewerMedia(...args),
    messageAuthorKey,
  });

  const { mediaItemsIn, mediaItemsInConversation } = window.TaktMediaGallery({
    messageArea, getMessages, tr,
    previewableAttachmentKind, concealedSpoiler, attachmentPlaybackUrl, attachmentViewUrl, attachmentPreviewUrl, imageAttachmentType,
    mediaFavoriteKey,
  });

  const {
    openMediaViewer, openStandaloneMedia, navigateMediaViewer, closeMediaViewer, getViewerItem, getViewerSource,
    toggleViewerVideoPlayback, toggleViewerMute, retryViewerVideo, openViewerVideoFullscreen,
    resetDownloadStatus, syncWallpaperDownload, downloadViewerMedia, streamNativeVideoSource, fetchMacVideoBlobSource, createViewerVideoPlayback, syncVideoQualitySelect,
  } = window.TaktMediaViewer({
    app, topAppDialog, iconMarkup,
    mediaViewer, mediaViewerFavorite, motionPreference, mobileLayoutPreference, packagedAndroid, packagedMac,
    tr, make, showToast, playMotion, motionValue, easingValue, requestJson, waitForClientOperation,
    loadImageSource, takeMediaPreview, attachmentPreviewUrl, isAvatarImage, isNativeApiResource, formatSize, heroStickerBlob, syncFavoriteButtons,
    mediaItemsIn, mediaItemsInConversation, openAppDialog, syncCosmosAnimation,
    canSaveMessage, syncSavedAction, saveMessage,
    stopInlinePlayback: () => stopInlinePlayback(),
  });

  const { playYoutubeCard, stopInlinePlayback, closeInlineVideoFullscreen } = window.TaktInlineVideo({
    app, messageArea, mobileLayoutPreference, packagedAndroid, packagedMac, make, tr, iconMarkup, isNativeApiResource,
    safeMessageUrl, youtubeVideoId, youtubeEmbedUrl, youtubePreviewTitle, createViewerVideoPlayback, syncVideoQualitySelect,
    fetchMacVideoBlobSource, streamNativeVideoSource, releaseConversationEnd, openMediaViewer, openViewerVideoFullscreen,
    downloadViewerMedia, getChatId: getActiveChatId,
  });

  const resetMediaCaches = () => {
    resetDownloadStatus();
    clearReadyMediaPreviews();
    revealedSpoilers.clear();
    mediaDimensionCache.clear();
    mediaPreviewLayoutCache.clear();
    resetDimensionReports();
  };
  const observeFullMedia = (image) => mediaFullObserver?.observe(image);

  return {
    mediaPicker, isAvatarImage, loadImageSource, imageAttachmentType, normalizedImageFile, previewableAttachmentKind,
    attachmentPreviewUrl, attachmentViewUrl, attachmentPlaybackUrl, mediaDimensionCache, mediaDimensionCacheLimit, revealedSpoilers,
    releaseObservedMedia, attachmentPreviewImage, compactMediaPreview, prepareVideoThumbnail, cachedMediaPreview, rememberMediaPreview,
    clearReadyMediaPreviews, clearVideoThumbnails, getMediaPreviewBytes, getMediaPreviewEpoch, outboxPreviewUrl, releaseOutboxPreview,
    prepareOutboxPreviewFrames, resetMediaCaches, resetDownloadStatus, syncWallpaperDownload, observeFullMedia,
    setAvatar, makeAvatar, captureListAvatars, reuseListAvatar, retryVisibleImages,
    attachmentPreviewLabel, compactMessagePreviewText, quoteNeedsExpansion, messageSummaryText, isGeneratedAlbumBody, chatCardMediaPreview,
    appendHotsText, hasHotsEmoji, mediaFavoriteKey, favoriteItem, favoriteItemFromControl, getFavoriteMedia, viewerFavoriteItem,
    syncFavoriteMessageMenu, loadFavoriteMedia, toggleMediaFavorite, setMediaFavoritesAccount, renderMediaPicker, openMediaPicker, handleMediaPickerClick,
    handleMediaPickerKey, bindMediaPicker,
    attachmentUploadState, applyMediaSpoiler, messageAttachment, mediaAlbumLayout, messageAttachmentAlbum, providerMedia, retainMessageMedia,
    openMediaViewer, openStandaloneMedia, navigateMediaViewer, closeMediaViewer, getViewerSource,
    toggleViewerVideoPlayback, toggleViewerMute, retryViewerVideo, openViewerVideoFullscreen, downloadViewerMedia,
    extractMessageLinks, firstMessageUrl, replyLinkPresentation, safeInlineVideoUrl, messageLinkPreview,
    hasSelectedTextWithin, clearMobileMessageSelection, bindMessageLinks, playYoutubeCard, stopInlinePlayback, closeInlineVideoFullscreen,
  };
};
})();
