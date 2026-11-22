(() => {
'use strict';

window.TaktAttachmentIntake = ({
  attachmentDropZone, chatPanel, messageArea, messageInput, stageComposerFiles, getChatId,
}) => {
  let fileDragDepth = 0;

  const dragHasFiles = (event) => [...(event.dataTransfer?.types || [])].includes('Files');
  const dropCompression = (event, bounds = attachmentDropZone.getBoundingClientRect()) => {
    const inside = event.clientX >= bounds.left && event.clientX <= bounds.right && event.clientY >= bounds.top && event.clientY <= bounds.bottom;
    if (!inside) return null;
    return bounds.width <= 520 ? event.clientY < bounds.top + bounds.height / 2 : event.clientX < bounds.left + bounds.width / 2;
  };
  const showAttachmentDropZone = (event = null) => {
    if (!getChatId() || messageInput.disabled || !attachmentDropZone) return;
    if (attachmentDropZone.hidden) {
      attachmentDropZone.hidden = false;
      attachmentDropZone.setAttribute('aria-hidden', 'false');
    }
    const area = messageArea.getBoundingClientRect(), panel = chatPanel.getBoundingClientRect();
    const top = `${Math.max(8, area.top - panel.top + 8)}px`;
    const bottom = `${Math.max(8, panel.bottom - area.bottom + 8)}px`;
    if (attachmentDropZone.style.top !== top) attachmentDropZone.style.top = top;
    if (attachmentDropZone.style.bottom !== bottom) attachmentDropZone.style.bottom = bottom;
    const bounds = attachmentDropZone.getBoundingClientRect();
    attachmentDropZone.classList.toggle('is-stacked', bounds.width <= 520);
    const compression = event ? dropCompression(event, bounds) : null;
    attachmentDropZone.querySelectorAll('[data-drop-compress]').forEach(choice => choice.classList.toggle('is-active', compression !== null && String(compression) === choice.dataset.dropCompress));
    chatPanel.classList.add('is-dragging-files');
  };
  const hideAttachmentDropZone = () => {
    fileDragDepth = 0;
    if (!attachmentDropZone) return;
    attachmentDropZone.hidden = true;
    attachmentDropZone.setAttribute('aria-hidden', 'true');
    chatPanel.classList.remove('is-dragging-files');
  };
  const pasteClipboardFiles = (event) => {
    const files = [...(event.clipboardData?.items || [])]
      .filter((item) => item.kind === 'file')
      .map((item) => item.getAsFile()).filter(Boolean);
    if (!files.length) return false;
    event.preventDefault();
    const normalized = [];
    for (const [index, source] of files.entries()) {
      const extension = source.type.split('/')[1]?.replace('jpeg', 'jpg') || 'bin';
      const file = source.name
        ? source
        : new File([source], `clipboard-${Date.now()}-${index + 1}.${extension}`, { type: source.type || 'application/octet-stream' });
      normalized.push(file);
    }
    stageComposerFiles(normalized);
    return true;
  };

  const fileDropSurface = document;
  fileDropSurface.addEventListener('dragenter', (event) => {
    if (!dragHasFiles(event)) return;
    event.preventDefault();
    fileDragDepth += 1;
    showAttachmentDropZone(event);
  });
  fileDropSurface.addEventListener('dragover', (event) => {
    if (!dragHasFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    showAttachmentDropZone(event);
  });
  fileDropSurface.addEventListener('dragleave', (event) => {
    if (!fileDragDepth) return;
    fileDragDepth = Math.max(0, fileDragDepth - 1);
    if (!fileDragDepth) hideAttachmentDropZone();
  });
  fileDropSurface.addEventListener('drop', (event) => {
    if (!dragHasFiles(event)) return;
    event.preventDefault();
    const files = [...(event.dataTransfer?.files || [])];
    const compression = !attachmentDropZone || attachmentDropZone.hidden ? undefined : dropCompression(event);
    hideAttachmentDropZone();
    if (files.length) stageComposerFiles(files, {compression: compression ?? undefined});
  });
  document.addEventListener('dragstart', event => {
    if (event.target.closest?.('.provider-media.is-sticker, [data-media-kind="sticker"], .hero-sticker-option, .hots-emoji')) event.preventDefault();
  });
  document.addEventListener('dragend', hideAttachmentDropZone);
  window.addEventListener('blur', hideAttachmentDropZone);

  return { pasteClipboardFiles };
};
})();
