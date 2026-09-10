(() => {
  const status = document.querySelector('[data-download-status]');
  const list = document.querySelector('[data-download-list]');
  const setError = (message) => {
    status.textContent = message;
    status.classList.add('is-error');
    status.hidden = false;
    list.hidden = true;
  };
  const formatSize = (bytes) => `${(Number(bytes || 0) / 1024 / 1024).toFixed(1)} МБ`;
  const renderDownloads = (downloads) => {
    list.replaceChildren();
    for (const item of downloads) {
      const link = document.createElement('a');
      link.className = 'download-item';
      link.href = `/downloads/files/${encodeURIComponent(item.name)}`;
      const icon = document.createElement('span');
      icon.className = 'download-icon';
      icon.textContent = item.platform === 'android' ? 'A' : item.platform.startsWith('macos') ? 'M' : 'W';
      const copy = document.createElement('span');
      copy.className = 'download-copy';
      const title = document.createElement('strong');
      title.textContent = item.label;
      const details = document.createElement('small');
      details.textContent = `Версия ${item.version} · ${formatSize(item.size)} · SHA-256 ${String(item.sha256).slice(0, 12)}…`;
      copy.append(title, details);
      const arrow = document.createElement('span');
      arrow.className = 'download-arrow'; arrow.setAttribute('aria-hidden', 'true'); arrow.textContent = '↓';
      link.append(icon, copy, arrow);
      list.append(link);
    }
    status.hidden = true;
    list.hidden = false;
  };
  const loadDownloads = async () => {
    const response = await fetch('/api/downloads', { credentials: 'same-origin', cache: 'no-store' });
    if (!response.ok) throw new Error('Срок доступа истёк. Откройте персональную ссылку заново.');
    const payload = await response.json();
    if (!Array.isArray(payload.downloads) || payload.downloads.length === 0) {
      throw new Error('Сборки пока не загружены. Попробуйте немного позже.');
    }
    renderDownloads(payload.downloads);
  };
  const authorize = async (token) => {
    const response = await fetch('/api/downloads/session', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    if (!response.ok) throw new Error('Эта ссылка недействительна или была отозвана.');
  };

  let token = '';
  try { token = location.hash.length > 1 ? decodeURIComponent(location.hash.slice(1)) : ''; }
  catch { setError('Эта ссылка повреждена. Попросите новую ссылку.'); return; }
  if (token) history.replaceState(null, '', location.pathname);
  void (token ? authorize(token) : Promise.resolve())
    .then(loadDownloads)
    .catch((error) => setError(error.message));
})();
