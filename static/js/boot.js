(() => {
  const root = document.documentElement;
  try {
    const theme = localStorage.getItem('takt.theme');
    root.dataset.theme = theme === 'light' ? 'light' : 'dark';
    if (theme === 'cosmos' || theme === 'graphite') root.dataset.themeVariant = theme;
    const messageColor = localStorage.getItem('takt.message-color');
    if (['blue', 'violet', 'teal', 'green', 'coral', 'graphite'].includes(messageColor)) root.dataset.messageColor = messageColor;
  } catch { /* The default theme remains usable when storage is blocked. */ }
  document.addEventListener('click', (event) => {
    if (event.target.closest?.('.boot-retry')) {
      event.preventDefault();
      const url = new URL(location.href);
      url.searchParams.set('reload', String(Date.now()));
      location.replace(url.href);
    }
  });
  window.setTimeout(() => {
    const screen = document.querySelector('.is-booting [data-boot-screen]');
    const label = screen?.querySelector('strong');
    if (label) label.textContent = 'Загрузка затянулась. Проверьте соединение и повторите.';
  }, 15000);
})();
