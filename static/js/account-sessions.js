(() => {
'use strict';

window.TaktAccountSessions = ({ app, profilePopover, settingsDialog, requestJson, openAppDialog, make, tr,
  formatTime, showToast, requestAppConfirmation, getSessionGeneration }) => {
  const sessionsDialog = app.querySelector('[data-sessions-dialog]');
  const sessionList = app.querySelector('[data-session-list]');
  const endOthers = sessionsDialog.querySelector('[data-end-other-sessions]');
  endOthers.querySelector('span').textContent = tr('Завершить все другие сеансы', 'End all other sessions');
  let revision = 0;
  const isCurrent = (id, generation) => sessionsDialog.open && revision === id && generation === getSessionGeneration();

  let preload = null;
  const refresh = async (initial = false) => {
    const id = ++revision, generation = getSessionGeneration();
    endOthers.hidden = true;
    sessionList.replaceChildren(make('p', 'summary-muted', tr('Загружаем…', 'Loading…')));
    try {
      const cached = initial && preload?.generation === generation && Date.now() - preload.started < 10000 ? preload.task : null;
      preload = null;
      const { sessions, can_end_others } = (cached && await cached) || await requestJson('/api/sessions');
      if (!isCurrent(id, generation)) return;
      const active = sessions.filter(item => !item.revoked_at);
      const ended = sessions.filter(item => item.revoked_at);
      const rowFor = item => {
        const row = make('div', 'session-row');
        const copy = make('div');
        copy.append(make('strong', '', item.label + (item.current ? ' · ' + tr('это устройство', 'this device') : '')),
          make('small', '', (item.revoked_at ? tr('Завершён', 'Ended') : tr('Активен', 'Active')) + ' · ' + formatTime(item.last_seen)));
        row.append(copy);
        if (!item.current && !item.revoked_at) {
          const end = make('button', 'danger-action', tr('Завершить', 'End'));
          end.type = 'button'; end.dataset.sessionId = item.id; row.append(end);
        }
        return row;
      };
      active.sort((a,b) => Number(b.current) - Number(a.current));
      sessionList.replaceChildren(...active.map(rowFor));
      if (ended.length) {
        const history = make('details', 'session-history');
        history.append(make('summary', '', tr('Завершённые сеансы', 'Ended sessions') + ' · ' + ended.length));
        history.addEventListener('toggle', () => {
          if (history.open && history.childElementCount === 1) history.append(...ended.map(rowFor));
        });
        sessionList.append(history);
      }
      endOthers.hidden = !can_end_others || !active.some(item => item.current) || active.length < 2;
      endOthers.disabled = false;
      for (const count of [settingsDialog.querySelector('[data-action="sessions"] b'), app.querySelector('[data-security-session-count]')]) {
        if (count) count.textContent = String(active.length);
      }
    } catch (error) {
      if (isCurrent(id, generation)) sessionList.replaceChildren(make('p', 'summary-muted', error.message));
    }
  };
  const openSessions = () => {
    profilePopover.hidden = true;
    openAppDialog(sessionsDialog);
    return refresh(true);
  };
  openSessions.prefetch = () => {
    const generation = getSessionGeneration();
    if (preload?.generation === generation && Date.now() - preload.started < 10000) return;
    preload = {generation, started:Date.now(), task:requestJson('/api/sessions').catch(() => null)};
  };
  settingsDialog.addEventListener('close', () => { preload = null; });
  const revoke = async (target, bulk) => {
    const id = revision, generation = getSessionGeneration();
    if (!sessionsDialog.open || endOthers.disabled) return;
    endOthers.disabled = true;
    try {
      if (bulk && !await requestAppConfirmation({
        title: tr('Завершить все другие сеансы?', 'End all other sessions?'),
        message: tr('На этом устройстве вы останетесь в аккаунте. На остальных нужно будет войти заново.',
          'You will stay signed in here. All other devices will need to sign in again.'),
        acceptLabel: tr('Завершить', 'End sessions'), cancelLabel: tr('Отмена', 'Cancel'), tone: 'danger',
      })) return;
      if (!isCurrent(id, generation)) return;
      await requestJson('/api/sessions/' + encodeURIComponent(target), { method: 'DELETE' });
      if (isCurrent(id, generation)) await refresh();
    } catch (error) {
      if (isCurrent(id, generation)) showToast(error.message);
    } finally {
      if (isCurrent(id, generation)) endOthers.disabled = false;
    }
  };
  endOthers.addEventListener('click', () => void revoke('others', true));
  const endSession = sessionId => { if (sessionId !== 'others') void revoke(sessionId, false); };
  const closeSessions = () => sessionsDialog.close();

  return { openSessions, closeSessions, endSession };
};
})();
