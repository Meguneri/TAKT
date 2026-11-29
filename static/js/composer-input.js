(() => {
'use strict';

window.TaktComposerInput = ({
  app, tr, messageInput, fileInput, compressUploadsInput, composerSizing, mobileLayoutPreference,
  getChatId, getUserId, getReplyTarget, readCompression, setCompression, syncHotsComposerPreview, syncComposerState,
  isApplyingComposerDraft, scheduleDraftSave, scheduleTyping, stopTyping, pasteClipboardFiles,
  handleNativeBack, composerDraftAttachments, latestEditableOwnMessage, startInlineMessageEdit, sendMessage,
  stageComposerFiles, showToast, warmComposerImages, syncComposerAttachmentCount, topAppDialog,
}) => {
  let composerIsComposing = false;
  let composerCompositionEndedAt = 0;

  const bindComposerInput = () => {
    messageInput.addEventListener('input', () => {
      syncHotsComposerPreview();
      composerSizing.schedule();
      syncComposerState();
      if (isApplyingComposerDraft()) return;
      scheduleDraftSave();
      scheduleTyping();
    });
    messageInput.addEventListener('blur', () => stopTyping());
    messageInput.addEventListener('paste', (event) => { pasteClipboardFiles(event); });
    messageInput.addEventListener('compositionstart', () => { composerIsComposing = true; });
    messageInput.addEventListener('compositionend', () => { composerIsComposing = false; composerCompositionEndedAt = Date.now(); });
    messageInput.addEventListener('keydown', (event) => {
      if (event.defaultPrevented) return;
      const compositionJustEnded = Date.now() - composerCompositionEndedAt < 80;
      if (composerIsComposing || event.isComposing || event.keyCode === 229 || compositionJustEnded) return;
      if (event.key === 'Escape' && !document.querySelector('dialog[open]')) {
        // ProseMirror consumes Escape at the target. Apply the app's existing
        // back stack first, while selection menus still own document capture.
        if (handleNativeBack()) { event.preventDefault(); event.stopImmediatePropagation(); }
        return;
      }
      if (event.key === 'ArrowUp' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey
        && !messageInput.value && !getReplyTarget() && !composerDraftAttachments().length
        && window.matchMedia('(pointer: fine)').matches) {
        const latest = latestEditableOwnMessage();
        if (latest) { event.preventDefault(); event.stopImmediatePropagation(); startInlineMessageEdit(latest); }
        return;
      }
      if (event.key === 'Enter' && !event.shiftKey
        && !mobileLayoutPreference.matches) { event.preventDefault(); event.stopImmediatePropagation(); void sendMessage(); }
    }, true);
    fileInput.addEventListener('change', () => {
      const files = [...(fileInput.files || [])];
      if (files.length) stageComposerFiles(files, { asFile: fileInput.dataset.asFile === 'true' });
      fileInput.value = '';
    });
    const syncCompressionUI = () => {
      const state = app.querySelector('[data-compression-state]'), description = app.querySelector('[data-compression-description]');
      if (state) state.textContent = readCompression() ? tr('включено', 'on') : tr('выключено', 'off');
      if (description) description.textContent = readCompression()
        ? tr('Вправо — сжатие включено. Большие JPEG/HEIC оптимизируются; PNG, GIF и видео не изменяются.', 'Right — compression is on. Large JPEG/HEIC photos are optimized; PNG, GIF and videos stay unchanged.')
        : tr('Влево — сжатие выключено. Фото отправляются без изменений, в исходном качестве.', 'Left — compression is off. Photos are sent unchanged, in their original quality.');
    };
    syncCompressionUI();
    globalThis.TaktTextFormatting?.bind(messageInput, {notify: showToast, owner: () => `${Number(getUserId())}:${Number(getChatId())}`});
    compressUploadsInput?.addEventListener('change', () => {
      const enabled = compressUploadsInput.checked;
      setCompression(enabled);
      syncCompressionUI();
      const attachments = composerDraftAttachments();
      warmComposerImages(getChatId(), attachments);
      syncComposerAttachmentCount(getChatId(), attachments);
      try { localStorage.setItem('takt.compressUploads', enabled ? 'on' : 'off'); } catch {}
    });
  };

  const bindDocumentPaste = () => {
    document.addEventListener('paste', (event) => {
      if (messageInput.disabled) return;
      if (topAppDialog()) return;
      if (event.target === messageInput || event.target.closest?.('input, textarea, [contenteditable="true"]') || !getChatId()) return;
      if (pasteClipboardFiles(event)) return;
      const text = event.clipboardData?.getData('text/plain') || '';
      if (!text) return;
      event.preventDefault(); messageInput.focus({ preventScroll: true });
      messageInput.setRangeText(text, messageInput.selectionStart, messageInput.selectionEnd, 'end');
      if (!messageInput.isRich) messageInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };

  return { bindComposerInput, bindDocumentPaste };
};
})();
