(() => {
'use strict';

// Owns the handoff from editor and saved drafts to the durable send queue.
window.TaktMessageDelivery = ({
  app, tr, getLocale, formatSize, make, iconMarkup, showToast, messageInput, messageArea, chatPanel, mobileLayoutPreference,
  getState, getActiveChatId, getRenderedChatId, getUserId, getSessionGeneration, deviceId, deviceLabel,
  startupCache, isPaused, isLocalReady, getReplyTarget, getRecordingEpoch, conversationCache, conversationDirty,
  openClientDatabase, waitForClientOperation, indexedRequest, requestJson, retryAfterSeconds, canReachServer,
  getUploadCredentials, recordOperationalMetric, uploadErrorDimension, outboxPreviewUrl, releaseOutboxPreview, prepareOutboxPreviewFrames,
  releaseObservedMedia, mediaAlbumLayout, captureSendMotion, localTiming, animateMessage, scrollConversationToEnd, normalizedImageFile, prepareVideoThumbnail,
  messageSignature, isMessageGroupStartAfterRow, syncMessageRowState, messageRow, appendConversationDateDivider, retainMessageMedia, compareMessagesChronologically,
  rememberConversation, renderMessages, removeConversationMessage, discardConversationView,
  loadState, openChat, getCommittedCursor, hasHotsEmoji, messageBodyElement,
  showReplyTarget, clearReply, stopTyping, closeFloatingMenus, openStandaloneMedia,
}) => {
  const composerSpelling = window.TaktSpelling?.attach(messageInput);
  const composerRow = app.querySelector('.composer-row');
  const composerCharacterCount = app.querySelector('[data-composer-character-count]');
  const composerAttachments = app.querySelector('[data-composer-attachments]');
  const composerAttachmentCount = app.querySelector('[data-composer-attachment-count]');
  const sendButton = app.querySelector('.send-button');
  const attachmentDropZone = app.querySelector('[data-attachment-drop-zone]');
  const compressUploadsInput = app.querySelector('[data-compress-uploads]');
  const composerSizing = window.TaktComposerSizing(messageInput, () => !app.classList.contains('is-locked'));
  const messageTextLimit = 12000;
  const composerPreparationStates = new Map();
  const pendingSendsByChat = new Map();
  const optimisticMessagesByChat = new Map();
  const failedSendsByChat = new Map();
  const outboxOperationsByChat = new Map();
  const activeUploadRequests = new Map();
  const cancelledUploadIds = new Set();
  const outboxMemory = new Map();
  const composerAttachmentDrafts = new Map();
  const composerImagePreparations = new WeakMap();
  const localComposerDrafts = new Map();
  const composerSendLocks = new Set();
  const draftSyncChains = new Map();
  const outboxTabId = crypto.randomUUID();
  const outboxChannel = 'BroadcastChannel' in window ? new BroadcastChannel('takt-outbox-v1') : null;
  let compressUploads = (() => {
    try { return localStorage.getItem('takt.compressUploads') !== 'off'; }
    catch { return true; }
  })();
  if (compressUploadsInput) compressUploadsInput.checked = compressUploads;
  const compressionPreset = app.querySelector('[data-compression-preset]');
  try {
    const saved = localStorage.getItem('takt.photoCompression');
    if (compressionPreset && ['detail', 'compact'].includes(saved)) compressionPreset.value = saved;
  } catch {}
  const photoCompression = (forced = false) => {
    if (!forced && !compressUploads) return false;
    return compressionPreset?.value || 'balanced';
  };

  const composerDraftAttachments = (chatId = getActiveChatId()) => composerAttachmentDrafts.get(Number(chatId)) || [];

  const { messageTextLength, syncComposerCharacterCount, syncComposerState, focusComposer,
    dismissMobileKeyboard, syncHotsComposerPreview } = window.TaktComposerControls({
    app, composerRow, composerCharacterCount, messageInput, messageArea, sendButton, composerSpelling,
    messageTextLimit, mobileLayoutPreference, tr, make, getChatId: getActiveChatId,
    getState, getReply: getReplyTarget, isReady: isLocalReady,
    composerDraftAttachments, composerSendLocks, composerKey: (chatId) => composerKey(chatId), localComposerDrafts,
    hasHotsEmoji: (value) => hasHotsEmoji(value), messageBodyElement: (body) => messageBodyElement(body),
  });

  const { openOutboxDatabase, outboxStoreOperation, putOutboxItem, deleteOutboxItem, listOutboxItems, resetOutboxDatabase } = window.TaktOutboxStorage({
    openClientDatabase, waitForClientOperation, outboxMemory, outboxChannel, outboxTabId,
  });

  const { registerOutboxOperation, removeOutboxOperation, withReactionState, applyOutboxOperations,
    removeOutboxVisual, renderOutboxItem, applyConfirmedOutboxResponse } = window.TaktOutboxMessages({
    getState, getChatId: getActiveChatId, getRenderedChatId,
    outboxOperationsByChat, optimisticMessagesByChat, failedSendsByChat, conversationDirty, conversationCache, messageArea, tr,
    outboxPreviewUrl, messageSignature,
    isMessageGroupStartAfterRow,
    syncMessageRowState, messageRow, appendConversationDateDivider,
    retainMessageMedia, releaseObservedMedia, animateMessage,
    scrollConversationToEnd,
    compareMessagesChronologically,
    rememberConversation, renderMessages, removeConversationMessage, discardConversationView,
  });

  const { preparedComposerUploadBlobs, requestOutboxJson, sendOutboxItem } = window.TaktOutboxTransport({
    tr, requestJson, waitForClientOperation, retryAfterSeconds, activeUploadRequests, cancelledUploadIds,
    deviceId, deviceLabel, getUploadCredentials,
    getUserId, isSessionPaused: isPaused,
    renderOutboxItem, putOutboxItem,
  });

  const { scheduleOutboxFlush, restoreOutbox, enqueueOutboxItem, enqueueOutboxOperation,
    retryOutboxItem, cancelOutboxItem, discardOutboxItem } = window.TaktOutboxQueue({
    app, tr, showToast, getState, getChatId: getActiveChatId,
    isPaused, getGeneration: getSessionGeneration, canReachServer,
    retryAfterSeconds, sendOutboxItem, outboxChannel, outboxTabId, pendingSendsByChat, cancelledUploadIds, activeUploadRequests,
    optimisticMessagesByChat, failedSendsByChat, outboxOperationsByChat, conversationCache, messageArea,
    putOutboxItem, listOutboxItems, deleteOutboxItem, renderOutboxItem, removeOutboxVisual, registerOutboxOperation,
    removeOutboxOperation, applyConfirmedOutboxResponse, releaseOutboxPreview, prepareOutboxPreviewFrames,
    markComposerDraftSynced: (...args) => markComposerDraftSynced(...args), recordOperationalMetric, uploadErrorDimension,
    loadState, openChat,
  });

  const { androidBlobStorage, durableBlobCopy, durableAttachmentCopy, durableOutboxCopy, getDetachedBlobCopy,
    attachmentStorageUnavailable, composerStorageErrorCopy, openComposerDatabase,
    writeComposerRecord, resetComposerStorage, waitForComposerWrites,
  } = window.TaktComposerStorage({ tr, openClientDatabase, waitForClientOperation });
  const {
    composerKey, composerDraftEventIsCurrent, preserveAcknowledgedDrafts, writeComposerJournal, captureLocalComposer,
    restoreComposerDrafts, invalidateComposerRestore, markComposerDraftSynced, persistDraft, scheduleDraftSave,
    applyDraft, isApplyingComposerDraft, showComposerSaveError, showVolatileAttachmentWarning,
    writeSettledComposerRecord, clearComposerFeedback, syncComposerFeedback,
    composerTextAfterSend, composerEditingDraft, composerFollowingDraft,
  } = window.TaktComposerDrafts({
    app, tr, showToast, messageInput, messageTextLength, messageTextLimit, conversationCache, composerSendLocks,
    localComposerDrafts, composerAttachmentDrafts, draftSyncChains, openComposerDatabase, writeComposerRecord,
    waitForClientOperation, indexedRequest, composerStorageErrorCopy, attachmentStorageUnavailable,
    composerDraftAttachments, showReplyTarget, clearReply, enqueueOutboxOperation,
    startupCache, isLocalReady, getState, getChatId: getActiveChatId,
    getReplyTarget, getCommittedCursor,
    releaseComposerAttachment: (attachment) => releaseComposerAttachment(attachment),
    renderComposerAttachments: (chatId) => renderComposerAttachments(chatId),
    finishComposerTransfer: (record) => finishComposerTransfer(record),
  });

  const { finishComposerTransfer, sendMessage } = window.TaktComposerSend({
    app, tr, showToast, messageInput, conversationCache, composerSendLocks, composerPreparationStates, composerImagePreparations,
    localComposerDrafts, draftSyncChains, outboxMemory, outboxChannel, outboxTabId, composerKey, captureLocalComposer,
    androidBlobStorage, durableBlobCopy, durableOutboxCopy, getDetachedBlobCopy, attachmentStorageUnavailable, composerStorageErrorCopy,
    writeComposerRecord, writeSettledComposerRecord, writeComposerJournal, clearComposerFeedback,
    listOutboxItems, outboxStoreOperation, prepareOutboxPreviewFrames, scheduleOutboxFlush,
    renderOutboxItem, captureSendMotion: clientId => capturePhotoMotion(clientId) || captureSendMotion?.(),
    localTiming, showVolatileAttachmentWarning, showComposerSaveError, composerTextAfterSend, composerEditingDraft, composerFollowingDraft,
    clearReply, stopTyping, persistDraft, scheduleDraftSave, focusComposer, syncComposerState, syncComposerCharacterCount,
    messageTextLength, messageTextLimit, waitForClientOperation, openChat,
    getState, getChatId: getActiveChatId, getCompressUploads: photoCompression,
    closeFloatingMenus,
    prepareAttachmentForUpload: (...args) => prepareAttachmentForUpload(...args),
    renderComposerAttachments: (chatId) => renderComposerAttachments(chatId),
    clearComposerAttachments: (chatId) => clearComposerAttachments(chatId),
    syncHotsComposerPreview,
  });

  const { canCompressImage, prepareAttachmentForUpload, uploadAttachment } = window.TaktAttachmentUpload({
    normalizedImageFile, enqueueOutboxItem, tr, showToast, formatSize, getCompression: photoCompression,
    getChatId: getActiveChatId, getUserId, getRecordingEpoch,
  });

  const { releaseComposerAttachment, renderComposerAttachments, clearComposerAttachments, stageComposerFiles, capturePhotoMotion,
    warmComposerImages, syncComposerAttachmentCount, handleComposerAttachmentClick } = window.TaktComposerAttachments({
    app, composerAttachments, composerAttachmentCount, composerAttachmentDrafts, composerPreparationStates, localComposerDrafts,
    composerImagePreparations, preparedComposerUploadBlobs, composerDraftAttachments, composerKey, messageInput,
    tr, getLocale, getChatId: getActiveChatId, getCompression: photoCompression,
    make, iconMarkup, showToast, normalizedImageFile, prepareVideoThumbnail, syncComposerState, syncComposerFeedback, persistDraft,
    durableBlobCopy, durableAttachmentCopy, attachmentStorageUnavailable, canCompressImage, prepareAttachmentForUpload, androidBlobStorage,
    mobileLayoutPreference, dismissMobileKeyboard, focusComposer, mediaAlbumLayout, formatSize, messageArea,
    openStandaloneMedia,
  });

  const { pasteClipboardFiles } = window.TaktAttachmentIntake({
    attachmentDropZone, chatPanel, messageArea, messageInput, stageComposerFiles, getChatId: getActiveChatId,
  });

  return {
    composerSizing, composerKey, composerDraftEventIsCurrent, preserveAcknowledgedDrafts,
    writeComposerJournal, captureLocalComposer, restoreComposerDrafts, invalidateComposerRestore, persistDraft, scheduleDraftSave,
    applyDraft, isApplyingComposerDraft, showComposerSaveError, composerDraftAttachments, composerAttachmentDrafts, localComposerDrafts,
    composerSendLocks, messageTextLimit, messageTextLength, syncComposerState, focusComposer,
    dismissMobileKeyboard, syncHotsComposerPreview, sendMessage, uploadAttachment, releaseComposerAttachment, renderComposerAttachments,
    stageComposerFiles, warmComposerImages, syncComposerAttachmentCount, handleComposerAttachmentClick, pasteClipboardFiles,
    compressUploadsInput, readCompression: () => compressUploads, setCompression: (enabled) => { compressUploads = enabled; },
    openComposerDatabase, resetComposerStorage, waitForComposerWrites, pendingSendsByChat, optimisticMessagesByChat, failedSendsByChat,
    outboxOperationsByChat, activeUploadRequests, outboxChannel, outboxTabId, openOutboxDatabase, resetOutboxDatabase,
    withReactionState, applyOutboxOperations, requestOutboxJson, scheduleOutboxFlush, restoreOutbox, enqueueOutboxItem, enqueueOutboxOperation,
    retryOutboxItem, cancelOutboxItem, discardOutboxItem,
  };
};
})();
