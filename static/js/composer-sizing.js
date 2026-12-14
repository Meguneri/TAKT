(() => {
'use strict';

window.TaktComposerSizing = (messageInput, isActive = () => true) => {
  // The editable div already grows with its formatted content up to the
  // composer's CSS max-height. Let it reflow in the same layout as the caret.
  // A deferred copy can freeze the previous draft's height after a send.
  if (messageInput.isRich) return { schedule() {}, clear() {} };

  let composerMeasure = null;
  let textareaFrame = 0;
  const schedule = () => {
    window.cancelAnimationFrame(textareaFrame);
    textareaFrame = window.requestAnimationFrame(() => {
      if (!isActive()) return;
      // The plain textarea fallback needs an isolated measurement to shrink.
      if (!composerMeasure) {
        composerMeasure = messageInput.cloneNode(false);
        composerMeasure.removeAttribute('data-message-input'); composerMeasure.removeAttribute('id');
        composerMeasure.setAttribute('aria-hidden', 'true'); composerMeasure.tabIndex = -1;
        composerMeasure.inert = true;
        Object.assign(composerMeasure.style, { position: 'fixed', visibility: 'hidden', pointerEvents: 'none', height: '0', minHeight: '0', maxHeight: 'none', contain: 'layout style' });
        messageInput.parentElement.append(composerMeasure);
      }
      composerMeasure.style.width = `${messageInput.getBoundingClientRect().width}px`;
      composerMeasure.value = messageInput.value;
      const height = `${composerMeasure.scrollHeight}px`;
      if (messageInput.style.height !== height) messageInput.style.height = height;
    });
  };

  const clear = () => {
    window.cancelAnimationFrame(textareaFrame);
    composerMeasure?.remove();
    composerMeasure = null;
  };

  if (typeof ResizeObserver === 'function') {
    let lastWidth;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      if (width === lastWidth) return;
      lastWidth = width;
      if (width > 0 && messageInput.value) schedule();
    });
    observer.observe(messageInput);
  }
  return { schedule, clear };
};
})();
