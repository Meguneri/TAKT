(() => {
'use strict';

window.TaktComposerSizing = (messageInput, isActive = () => true) => {
  let composerMeasure = null;
  let textareaFrame = 0;
  const schedule = () => {
    window.cancelAnimationFrame(textareaFrame);
    textareaFrame = window.requestAnimationFrame(() => {
      if (!isActive()) return;
      // Reuse an isolated measuring element. Measuring the live editor can
      // include selection/spelling geometry and prevent it shrinking again.
      if (!composerMeasure) {
        composerMeasure = messageInput.cloneNode(false);
        composerMeasure.removeAttribute('data-message-input'); composerMeasure.removeAttribute('id');
        composerMeasure.setAttribute('aria-hidden', 'true'); composerMeasure.tabIndex = -1;
        composerMeasure.inert = true;
        if (messageInput.isRich) composerMeasure.setAttribute('contenteditable', 'false');
        Object.assign(composerMeasure.style, { position: 'fixed', visibility: 'hidden', pointerEvents: 'none', height: '0', minHeight: '0', maxHeight: 'none', contain: 'layout style' });
        messageInput.parentElement.append(composerMeasure);
      }
      composerMeasure.style.width = `${messageInput.getBoundingClientRect().width}px`;
      if (messageInput.isRich) {
        const html = messageInput.innerHTML;
        if (composerMeasure.sourceHTML !== html) {
          const paragraph = messageInput.childNodes.length === 1 && messageInput.firstChild;
          if (paragraph?.nodeName === 'P' && !paragraph.attributes.length && paragraph.childNodes.length === 1 && paragraph.firstChild.nodeType === 3) {
            if (composerMeasure.childNodes.length !== 1 || composerMeasure.firstChild.nodeName !== 'P') composerMeasure.replaceChildren(document.createElement('p'));
            composerMeasure.firstChild.textContent = paragraph.textContent;
          } else composerMeasure.innerHTML = html;
          composerMeasure.sourceHTML = html;
        }
      } else composerMeasure.value = messageInput.value;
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
