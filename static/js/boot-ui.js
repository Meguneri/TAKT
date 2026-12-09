(() => {
'use strict';

window.TaktBootUI = ({ app }) => {
  // Local metadata only: error messages, stacks, URLs and payloads can contain
  // private chat content. Keep diagnostics bounded and never upload them.
  const recordRuntimeFault = (kind) => {
    try {
      const key = 'takt.runtime-faults.v1';
      const previous = JSON.parse(localStorage.getItem(key) || '[]');
      const entries = Array.isArray(previous) ? previous.filter((entry) =>
        entry && ['script-error', 'unhandled-rejection'].includes(entry.kind)
        && Number.isFinite(entry.time)).map(({ kind, time }) => ({ kind, time })) : [];
      entries.push({ kind, time: Date.now() });
      localStorage.setItem(key, JSON.stringify(entries.slice(-32)));
    } catch { /* Diagnostics must never interrupt the messenger. */ }
  };
  window.addEventListener?.('error', () => recordRuntimeFault('script-error'));
  window.addEventListener?.('unhandledrejection', () => recordRuntimeFault('unhandled-rejection'));

  // Only the selected chat survives a reload. Browser-restored scroll offsets
  // must not compete with our initial positioning at its newest message.
  if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual';

  const bootScreen = app.querySelector('[data-boot-screen]');
  let initialBootSettled = false;
  app.classList.add('is-initializing');

  const beginInitialBoot = () => {
    app.classList.add('is-booting');
    app.setAttribute('aria-busy', 'true');
    bootScreen?.setAttribute('aria-hidden', 'false');
  };

  const completeInitialBoot = () => {
    app.classList.remove('is-booting');
    app.removeAttribute('aria-busy');
    bootScreen?.setAttribute('aria-hidden', 'true');
    if (!initialBootSettled) {
      initialBootSettled = true;
      window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
        app.classList.remove('is-initializing');
      }));
    }
  };

  return { bootScreen, beginInitialBoot, completeInitialBoot };
};
})();
