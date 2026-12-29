(() => {
'use strict';

window.TaktComposerInput = ({
  app, tr, messageInput, fileInput, compressUploadsInput, composerSizing, mobileLayoutPreference,
  getChatId, getUserId, getSessionGeneration, getReplyTarget, readCompression, setCompression, syncHotsComposerPreview, syncComposerState,
  isApplyingComposerDraft, scheduleDraftSave, scheduleTyping, stopTyping, pasteClipboardFiles,
  handleNativeBack, composerDraftAttachments, latestEditableOwnMessage, startInlineMessageEdit, sendMessage,
  stageComposerFiles, showToast, warmComposerImages, syncComposerAttachmentCount, topAppDialog,
}) => {
  let composerIsComposing = false;
  let composerCompositionEndedAt = 0;
  let pickerOwner = null;
  const currentPickerOwner = () => ({
    userId: Number(getUserId()), chatId: Number(getChatId()), generation: getSessionGeneration(),
    asFile: fileInput.dataset.asFile === 'true',
  });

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
      const owner = pickerOwner;
      pickerOwner = null;
      try {
        if (!fileInput.files?.length || messageInput.disabled) return;
        const current = currentPickerOwner();
        if (!current.userId || !current.chatId) return;
        if (owner && (owner.userId !== current.userId || owner.generation !== current.generation)) return;
        if (owner && owner.chatId !== current.chatId) {
          showToast(tr('Чат изменился. Выберите файлы ещё раз.', 'Chat changed. Select the files again.'));
          return;
        }
        // Some clients deliver change directly, without dispatching click.
        stageComposerFiles([...fileInput.files], { asFile: (owner || current).asFile });
      } finally { fileInput.value = ''; }
    });
    // Going to the system gallery can blur or hide the WebView. Its owner
    // must outlive that transition and the short Android opening indicator.
    fileInput.addEventListener('click', () => { pickerOwner = currentPickerOwner(); }, true);
    fileInput.addEventListener('cancel', () => { pickerOwner = null; fileInput.value = ''; });
    const compressionPreset = app.querySelector('[data-compression-preset]');
    const defaults = app.querySelector('.attachment-defaults');
    if (defaults) {
      const resetDefaultsPanel = () => {
        const phone = mobileLayoutPreference.matches;
        defaults.querySelector('summary').hidden = !phone;
        defaults.open = !phone;
      };
      resetDefaultsPanel();
      mobileLayoutPreference.addEventListener('change',resetDefaultsPanel);
      app.querySelector('[data-action="attach"]')?.addEventListener('click',resetDefaultsPanel);
    }
    const syncCompressionUI = () => {
      const state = app.querySelector('[data-compression-state]'), description = app.querySelector('[data-compression-description]');
      if (defaults) defaults.querySelector('[data-default-quality]').textContent = readCompression() ? 'SD' : 'HD';
      if (state) state.textContent = readCompression() ? tr('включено', 'on') : tr('выключено', 'off');
      if (compressionPreset) compressionPreset.hidden = !readCompression();
      if (description) description.textContent = readCompression()
        ? tr('Вправо — сжимать JPEG, HEIC и HEIF от 1 МБ. Остальные файлы не изменятся.', 'Right — compress JPEG, HEIC and HEIF from 1 MB. Other files stay unchanged.')
        : tr('Влево — сжатие выключено. Фото отправляются без изменений, в исходном качестве.', 'Left — compression is off. Photos are sent unchanged, in their original quality.');
    };
    syncCompressionUI();
    globalThis.TaktTextFormatting?.bind(messageInput, {notify: showToast, owner: () => `${Number(getUserId())}:${Number(getChatId())}`});
    const refreshPhotoPreparation = () => {
      const attachments = composerDraftAttachments();
      warmComposerImages(getChatId(), attachments);
      syncComposerAttachmentCount(getChatId(), attachments);
    };
    compressionPreset?.addEventListener('change', () => {
      try { localStorage.setItem('takt.photoCompression', compressionPreset.value); } catch {}
      refreshPhotoPreparation();
    });
    compressUploadsInput?.addEventListener('change', () => {
      const enabled = compressUploadsInput.checked;
      setCompression(enabled);
      syncCompressionUI();
      refreshPhotoPreparation();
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
