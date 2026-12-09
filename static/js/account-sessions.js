(() => {
'use strict';

window.TaktAccountSessions = ({ app, profilePopover, settingsDialog, requestJson, openAppDialog, make, tr, formatTime, showToast }) => {
  const sessionsDialog = app.querySelector('[data-sessions-dialog]');
  const sessionList = app.querySelector('[data-session-list]');

  const openSessions = async () => {
    profilePopover.hidden = true; sessionList.innerHTML = `<p class="summary-muted">${tr('Загружаем…', 'Loading…')}</p>`; openAppDialog(sessionsDialog);
    try {
      const data = await requestJson('/api/sessions'); sessionList.replaceChildren();
      data.sessions.forEach((item) => {
        const row = make('div', 'session-row');
        const copy = make('div'); copy.append(make('strong', '', `${item.label}${item.current ? ` · ${tr('это устройство', 'this device')}` : ''}`), make('small', '', `${item.revoked_at ? tr('Завершён', 'Ended') : tr('Активен', 'Active')} · ${formatTime(item.last_seen)}`)); row.append(copy);
        if (!item.current && !item.revoked_at) { const end = make('button', 'danger-action', tr('Завершить', 'End')); end.type = 'button'; end.dataset.sessionId = item.id; row.append(end); }
        sessionList.append(row);
      });
      const count = settingsDialog.querySelector('[data-action="sessions"] b'); if (count) count.textContent = String(data.sessions.filter((item) => !item.revoked_at).length);
    } catch (error) { sessionList.replaceChildren(make('p', 'summary-muted', error.message)); }
  };

  const endSession = (sessionId) => {
    void requestJson(`/api/sessions/${sessionId}`, { method: 'DELETE' }).then(openSessions).catch((error) => showToast(error.message));
  };

  const closeSessions = () => sessionsDialog.close();

  return { openSessions, closeSessions, endSession };
};
})();
