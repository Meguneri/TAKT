(() => {
'use strict';

window.TaktMessengerShell = (runtime) => {
  const {
    app, profilePopover, clientRelease, packagedDesktop, packagedMac, getCurrentUser, openAppDialog, tr,
    installAppButton, launcherIconSettings, launcherIconChoices, mobileLayoutPreference, navRail, listPanel,
    chatPanel, list, getActiveChatId, getState, ui, messageInput, navigation, manuallyUnreadChats, conversationCache,
    session, mediaViewer, motionPreference, messageArea, messageMenu, attachmentPopover, make, iconMarkup,
    formatSize, packagedAndroid, nativeShellDetected, getLocale, getUserId, conversationWindows,
    conversationJumpBottom, getRenderedChatId, toast, topAppDialog, soundsLabel, authError, deviceId, deviceLabel,
    wait,
  } = runtime.context;

  window.TaktListPanelResize({app, mobileLayoutPreference, tr});

  const { nativeUpdateState, checkNativeAppUpdate, syncNativeUpdateUI, openNativeUpdate, closeNativeUpdate,
    applyNativeUpdate, checkForUpdate, bindUpdateEvents } = window.TaktAppUpdateUI({
    app, profilePopover, clientRelease, packagedDesktop, packagedMac, packagedAndroid,
    getCurrentUser: () => packagedAndroid && session.cachedStartupPending ? null : getCurrentUser(),
    prepareRestart: async () => {
      const userId = getUserId();
      const { composerSendLocks, activeUploadRequests, persistDraft, waitForComposerWrites } = runtime.data;
      const sending = () => composerSendLocks.size || activeUploadRequests.size;
      if (!sending()) {
        await waitForClientOperation(persistDraft());
        await waitForClientOperation(waitForComposerWrites());
        if (!sending()) return Boolean(userId) && userId === getUserId();
      }
      showToast(tr('Дождитесь отправки вложений и повторите попытку.', 'Wait for uploads to finish and try again.'));
      return false;
    },
    dismissMobileKeyboard: () => runtime.data.dismissMobileKeyboard(), openAppDialog, requestJson: (...args) => requestJson(...args),
    waitForClientOperation: (...args) => waitForClientOperation(...args), tr,
    showToast: (...args) => showToast(...args),
  });

  const { bindAppChrome, installApp, setLauncherIcon } = window.TaktAppChrome({
    app, profilePopover, installAppButton, launcherIconSettings, launcherIconChoices,
    mobileLayoutPreference, syncNativeUpdateUI, tr, showToast: (...args) => showToast(...args),
  });
  const { setChatPanelOpen, bindMobileLayout } = window.TaktMobileLayout({
    app, navRail, listPanel, chatPanel, list, mobileLayoutPreference,
    getChatId: getActiveChatId, syncNativeVisibleConversation: () => runtime.data.syncNativeVisibleConversation(),
  });
  const { presenceSurfaceActive, presenceWindowActive, heartbeatPresence, notePresenceActivity,
    suspendPresence, stopTyping, scheduleTyping } = window.TaktLocalPresence({
    getState, getChatId: getActiveChatId, getNativeAppForeground: () => ui.nativeAppForeground,
    messageInput, requestJson: (...args) => requestJson(...args),
    confirmReadWhileComposing: (chatId) => runtime.data.confirmReadWhileComposing(chatId),
    onLoginAlert: () => showToast(tr('Новый вход в аккаунт. Проверьте устройства в настройках.', 'New sign-in. Review devices in Settings.'), {tone:'security'}),
    markChatReadAfterIdle() {
      if (conversationCanMarkRead(navigation.activeChatId) && !manuallyUnreadChats.has(Number(navigation.activeChatId))) {
        void runtime.conversations.openChat(navigation.activeChatId, true, true).catch(() => {});
      }
    },
  });
  const conversationCanMarkRead = window.TaktConversationReadPolicy({
    app, profilePopover, mobileLayoutPreference, conversationCache, presenceWindowActive,
    getChatId: getActiveChatId, isStartupPending: () => session.cachedStartupPending,
    followsEnd: () => navigation.conversationFollowsEnd, isPinterestActive: () => runtime.dialogs.isPinterestActive(),
  });
  const {
    loadCosmosPanorama, loadCosmosCatalog, syncCosmosAnimation, resetCosmosParallax,
    bindCosmosBackground,
  } = window.TaktCosmosBackground({ mediaViewer, motionPreference, mobileLayoutPreference });

  const {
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
  } = window.TaktMessengerMedia({
    app, list, messageArea, messageInput, messageMenu, attachmentPopover, mediaViewer, make, tr, iconMarkup, formatSize, topAppDialog,
    packagedDesktop, packagedAndroid, packagedMac, nativeShellDetected, motionPreference, mobileLayoutPreference,
    getLocale, getState, getUserId, getActiveChatId, getMenuMessage: () => ui.menuMessage,
    getMessages: () => conversationWindows.get(Number(navigation.activeChatId))?.messages, canReachServer: () => canReachServer(),
    canSaveMessage: message => runtime.dialogs.canSaveMessage(message),
    syncSavedAction: (...args) => runtime.dialogs.syncSavedAction(...args),
    saveMessage: (message, source) => runtime.dialogs.saveMessage(message, source),
    showToast: (...args) => showToast(...args), requestJson: (...args) => requestJson(...args),
    waitForClientOperation: (...args) => waitForClientOperation(...args), recordUiMetric: (...args) => recordUiMetric(...args), recordPreviewRetry: () => localTiming.retryPreview(),
    persistMediaDimensions: (...args) => runtime.data.persistMediaDimensions(...args),
    deletePersistedMediaDimensions: (...args) => runtime.data.deletePersistedMediaDimensions(...args),
    enqueueOutboxItem: (...args) => runtime.data.enqueueOutboxItem(...args), dismissMobileKeyboard: () => runtime.data.dismissMobileKeyboard(),
    showPopover: (...args) => showPopover(...args), hidePopover: (...args) => hidePopover(...args),
    messageAuthorKey: (message) => runtime.conversations.messageAuthorKey(message), playMotion: (...args) => playMotion(...args),
    motionValue: (...args) => motionValue(...args), easingValue: (...args) => easingValue(...args),
    openAppDialog, syncCosmosAnimation, releaseConversationEnd: (...args) => releaseConversationEnd(...args),
  });

  const { motionValue, easingValue, playMotion, animateCollection, animateConversation, animateConversationClose,
    captureSendMotion, animateMessage, animateMessages, cancelMotion, animateBrandMessage, syncBrandVisibility } = window.TaktMessengerMotion({
    app, list, chatPanel, messageArea, motionPreference, mobileLayoutPreference,
  });

  const { readConversationViewport, writeConversationViewport, captureConversationViewport, scheduleConversationViewportCapture,
    syncConversationJumpBottom, scrollConversationToEnd, releaseConversationEnd, stabilizeConversationEnd,
    observeConversationGeometry, restoreStoredConversationViewport, syncConversationScrollIntent, hasActiveEndMotion, clearConversationViewport } = window.TaktConversationViewport({
    messageArea, conversationJumpBottom, conversationCache, conversationWindows, motionPreference,
    getUserId,
    getActiveChatId, getRenderedChatId,
    followsEnd: () => navigation.conversationFollowsEnd, setFollowsEnd: (value) => { navigation.conversationFollowsEnd = value; },
    getPendingViewport: () => navigation.pendingConversationViewport, setPendingViewport: (value) => { navigation.pendingConversationViewport = value; },
    isLoadingEarlier: () => runtime.conversations.isLoadingEarlier(),
  });

  const { showPopover, hidePopover, togglePopover, bindOutsideOverlayClicks } = window.TaktPopovers({ motionPreference, motionValue });

  const { waitForClientOperation, openClientDatabase, indexedRequest, startupCache,
    getDevicePublicKey, prepareDeviceKey, releaseClientDatabases, deleteStartupSnapshot } = window.TaktClientStorage({ tr });

  const { showToast } = window.TaktStatusToast({
    toast, app, topAppDialog, motionPreference, motionValue, playMotion, cancelMotion, iconMarkup, tr,
  });

  const syncSoundControl = () => {
    if (soundsLabel) soundsLabel.textContent = ui.soundsEnabled ? tr('Вкл', 'On') : tr('Выкл', 'Off');
  };

  const { unlockSounds, playSound } = window.TaktChatSounds({
    packagedDesktop, packagedMac, getSoundsEnabled: () => ui.soundsEnabled,
  });

  const { canReachServer, renderConnectionState, getConnectionState, syncConnectionBrandAnimation,
    checkConnection, cancelConnectionProbe } = window.TaktClientConnection({
    app, motionPreference, tr, cancelMotion, playMotion, waitForClientOperation,
    getUser: () => session.serverState?.current_user, isStartupPending: () => session.cachedStartupPending,
    hasQueuedMessages: () => {
      for (const entries of runtime.data?.optimisticMessagesByChat?.values() || []) {
        for (const item of entries.values()) if (item.queued) return true;
      }
      return false;
    },
    resumeStartupSession: () => runtime.account.resumeStartupSession(), scheduleOutboxFlush: () => runtime.data.scheduleOutboxFlush(),
    poll: () => runtime.data.poll(), restartRealtime: () => runtime.data.restartRealtime(),
  });

  const { requestJson, deliveryReceipts, requestPasswordChange, requestStartupJson, cancelStartupJson, retryAfterSeconds } = window.TaktClientRequests({
    session, tr, app, authError, deviceId, deviceLabel, getDevicePublicKey, waitForClientOperation,
    setAuthMode: (mode) => runtime.account.setAuthMode(mode), showAuth: () => runtime.account.showAuth(), wait: (delay) => wait(delay),
  });

  const { localTiming, flushOperationalMetrics, recordOperationalMetric, recordUiMetric, uploadErrorDimension } = window.TaktClientMetrics({
    requestJson, getUserId, getSessionGeneration: runtime.context.getSessionGeneration, packagedAndroid, packagedMac, packagedDesktop, nativeShellDetected,
    clientRelease, mobileLayoutPreference,
  });

  return {
    showToast, syncNativeUpdateUI, renderConnectionState, getConnectionState, syncSoundControl, mediaPicker,
    renderMediaPicker, openClientDatabase, waitForClientOperation, indexedRequest, requestJson, deliveryReceipts, retryAfterSeconds,
    canReachServer, playSound, getDevicePublicKey, localTiming, recordOperationalMetric, uploadErrorDimension, outboxPreviewUrl,
    releaseOutboxPreview, prepareOutboxPreviewFrames, releaseObservedMedia, captureSendMotion, animateMessage, scrollConversationToEnd,
    normalizedImageFile, prepareVideoThumbnail, retainMessageMedia, hasHotsEmoji, stopTyping, openStandaloneMedia,
    compactMessagePreviewText, appendHotsText, quoteNeedsExpansion, compactMediaPreview, mediaDimensionCache,
    mediaDimensionCacheLimit, resetMediaCaches, resetDownloadStatus, syncWallpaperDownload, nativeUpdateState, presenceSurfaceActive, cancelStartupJson,
    conversationCanMarkRead, messageSummaryText, animateBrandMessage, retryVisibleImages, checkConnection, setAvatar,
    captureListAvatars, reuseListAvatar, makeAvatar, chatCardMediaPreview, animateCollection, playMotion,
    extractMessageLinks, firstMessageUrl, replyLinkPresentation, mediaAlbumLayout, messageAttachmentAlbum, messageAttachment,
    providerMedia, previewableAttachmentKind, isGeneratedAlbumBody, messageLinkPreview, attachmentUploadState,
    releaseConversationEnd, captureConversationViewport, observeFullMedia, syncConversationScrollIntent, hasActiveEndMotion,
    syncConversationJumpBottom, scheduleConversationViewportCapture, restoreStoredConversationViewport,
    observeConversationGeometry, animateMessages, recordUiMetric, requestStartupJson, setChatPanelOpen,
    clearConversationViewport, animateConversationClose, motionValue, animateConversation, writeConversationViewport,
    getMediaPreviewEpoch, attachmentPreviewUrl, cachedMediaPreview, rememberMediaPreview, loadImageSource,
    downloadViewerMedia, isAvatarImage, attachmentPreviewImage, attachmentPreviewLabel, attachmentPlaybackUrl,
    attachmentViewUrl, imageAttachmentType, mediaFavoriteKey, applyMediaSpoiler, getViewerSource, closeMediaViewer,
    showPopover, hidePopover, hasSelectedTextWithin, getFavoriteMedia, syncFavoriteMessageMenu, clearMobileMessageSelection, startupCache,
    readConversationViewport, setMediaFavoritesAccount, loadFavoriteMedia, heartbeatPresence, prepareDeviceKey,
    checkNativeAppUpdate, requestPasswordChange, deleteStartupSnapshot, loadCosmosPanorama, loadCosmosCatalog,
    syncCosmosAnimation, resetCosmosParallax, getMediaPreviewBytes, clearReadyMediaPreviews, clearVideoThumbnails,
    revealedSpoilers, stopInlinePlayback, setLauncherIcon, togglePopover, installApp, unlockSounds,
    releaseClientDatabases, openNativeUpdate, closeNativeUpdate, applyNativeUpdate, openMediaPicker, favoriteItem,
    toggleMediaFavorite, navigateMediaViewer, viewerFavoriteItem, toggleViewerVideoPlayback, toggleViewerMute,
    retryViewerVideo, openViewerVideoFullscreen, favoriteItemFromControl, safeInlineVideoUrl, playYoutubeCard,
    openMediaViewer, handleMediaPickerClick, handleMediaPickerKey, bindMessageLinks, bindMediaPicker, scheduleTyping,
    stabilizeConversationEnd, closeInlineVideoFullscreen, bindCosmosBackground, syncConnectionBrandAnimation,
    bindUpdateEvents, bindMobileLayout, bindOutsideOverlayClicks, notePresenceActivity, suspendPresence,
    cancelConnectionProbe, flushOperationalMetrics, syncBrandVisibility, bindAppChrome, checkForUpdate,
  };
};
})();
