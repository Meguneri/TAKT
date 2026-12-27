(() => {
'use strict';

window.TaktGroupModeration = ({
  app, groupModeration, getGroupContext, getLocale, make, tr, formatTime,
  requestJson, openChat, showToast,
}) => {
  const moderationList = app.querySelector('[data-moderation-list]');
  const moderationCount = app.querySelector('[data-moderation-count]');
  const inviteList = app.querySelector('[data-invite-list]');
  const waiting = app.querySelector('[data-join-requests]');

  const renderRequests = (requests = []) => {
    if (!waiting) return;
    waiting.hidden = !requests.length;
    waiting.replaceChildren();
    if (!requests.length) return;
    waiting.append(make('strong', '', tr('Заявки на вступление', 'Join requests') + ' · ' + requests.length));
    for (const applicant of requests) {
      const row = make('article', 'join-request');
      const identity = make('div');
      identity.append(make('strong', '', applicant.display_name), make('small', '', '@' + applicant.username));
      row.append(identity);
      for (const [action, label] of [['approve', tr('Принять', 'Approve')], ['decline', tr('Отклонить', 'Decline')]]) {
        const button = make('button', action === 'approve' ? 'approve' : '', label);
        button.type = 'button';
        button.dataset.memberAction = action;
        button.dataset.requestId = applicant.id;
        button.setAttribute('aria-label', label + ' @' + applicant.username);
        row.append(button);
      }
      waiting.append(row);
    }
  };

  const reportReasonLabel = (reason) => ({
    spam: tr('Спам', 'Spam'),
    scam: tr('Мошенничество', 'Scam'),
    harassment: tr('Оскорбления или травля', 'Harassment or bullying'),
    other: tr('Другое', 'Other'),
  }[reason] || reason);

  const renderGroupModeration = (payload) => {
    renderRequests(payload.requests);
    const reports = payload.reports || [];
    const invites = payload.invites || [];
    moderationCount.hidden = !reports.length;
    moderationCount.textContent = String(reports.length);
    moderationList.replaceChildren();
    if (!reports.length) moderationList.append(make('p', 'moderation-empty', tr('Новых жалоб нет', 'No new reports')));
    reports.forEach((report) => {
      const row = make('article', 'moderation-item');
      const heading = make('div', 'moderation-item-heading');
      heading.append(
        make('strong', '', report.subject_name || tr('Удалённый пользователь', 'Deleted user')),
        make('small', '', `${reportReasonLabel(report.reason)} · ${formatTime(report.created_at)}`),
      );
      const excerpt = make('p', 'moderation-excerpt', report.message_excerpt || tr('Вложение или сообщение без текста', 'Attachment or message without text'));
      row.append(heading, excerpt);
      if (report.details) row.append(make('p', 'moderation-details', report.details));
      row.append(make('small', 'moderation-reporter', `${tr('Сообщил', 'Reported by')}: ${report.reporter_name} (@${report.reporter_username})`));
      const actions = make('div', 'moderation-actions');
      const dismiss = make('button', '', tr('Нарушения нет', 'No violation'));
      dismiss.type = 'button'; dismiss.dataset.reportAction = 'dismiss'; dismiss.dataset.reportId = report.id;
      const remove = make('button', 'danger-action', tr('Скрыть сообщение', 'Hide message'));
      remove.type = 'button'; remove.dataset.reportAction = 'remove_message'; remove.dataset.reportId = report.id;
      actions.append(dismiss, remove); row.append(actions); moderationList.append(row);
    });

    inviteList.replaceChildren();
    if (!invites.length) inviteList.append(make('p', 'moderation-empty', tr('Приглашений пока нет', 'No invites yet')));
    invites.forEach((invite) => {
      const expired = new Date(invite.expires_at).getTime() <= Date.now();
      const active = !invite.revoked_at && !expired;
      const row = make('article', `invite-item${active ? '' : ' is-inactive'}`);
      const copy = make('div');
      copy.append(
        make('strong', '', active ? tr('Активная ссылка', 'Active link') : invite.revoked_at ? tr('Ссылка отозвана', 'Link revoked') : tr('Срок ссылки истёк', 'Link expired')),
        make('small', '', `${tr('Использований', 'Uses')}: ${Number(invite.use_count || 0)} · ${tr('до', 'until')} ${new Date(invite.expires_at).toLocaleDateString(getLocale() === 'en' ? 'en' : 'ru')}`),
      );
      row.append(copy);
      const actions = make('div', 'invite-actions');
      if (active) {
        const copyButton = make('button', '', tr('Копировать', 'Copy'));
        copyButton.type = 'button'; copyButton.dataset.inviteAction = 'copy'; copyButton.dataset.inviteUrl = `${location.origin}${invite.url}`;
        const revokeButton = make('button', 'danger-action', tr('Отозвать', 'Revoke'));
        revokeButton.type = 'button'; revokeButton.dataset.inviteAction = 'revoke'; revokeButton.dataset.inviteToken = invite.token;
        actions.append(copyButton, revokeButton);
      }
      row.append(actions); inviteList.append(row);
    });
  };

  let renderedGroup = null;
  let refreshRequest = 0;
  const resetGroupModeration = () => {
    ++refreshRequest;
    renderedGroup = null;
    renderRequests();
    moderationList.replaceChildren();
    inviteList.replaceChildren();
    moderationCount.hidden = true;
    moderationCount.textContent = '';
  };
  const loadGroupModeration = async () => {
    const group = getGroupContext();
    if (!group || groupModeration.hidden) return;
    const request = ++refreshRequest;
    const stillOpen = () => getGroupContext() === group && !groupModeration.hidden && request === refreshRequest;
    if (renderedGroup !== group) {
      renderRequests();
      moderationList.replaceChildren(make('p', 'moderation-empty', tr('Загружаем жалобы…', 'Loading reports…')));
      moderationCount.hidden = true;
      inviteList.replaceChildren();
    }
    try {
      const payload = await requestJson('/api/chats/' + group.chatId + '/moderation');
      if (stillOpen()) {
        renderGroupModeration(payload);
        renderedGroup = group;
      }
    } catch (error) {
      if (!stillOpen()) return;
      if (error.status === 403 || error.status === 404) resetGroupModeration();
      moderationList.replaceChildren(make('p', 'form-error', error.message));
    }
  };

  const handleReportAction = async (button) => {
    const group = getGroupContext();
    if (!group || groupModeration.hidden || button.disabled) return;
    const reportId = Number(button.dataset.reportId);
    const action = button.dataset.reportAction;
    if (action === 'remove_message' && !window.confirm(tr('Скрыть сообщение для всех участников группы?', 'Hide the message for everyone in the group?'))) return;
    button.disabled = true;
    try {
      await requestJson('/api/reports/' + reportId, { method: 'PATCH', body: JSON.stringify({ action }) });
      if (getGroupContext() !== group) return;
      await loadGroupModeration();
      if (getGroupContext() !== group) return;
      if (action === 'remove_message') await openChat(group.chatId, true, false);
      if (getGroupContext() === group) showToast(action === 'remove_message' ? tr('Сообщение скрыто', 'Message hidden') : tr('Жалоба закрыта', 'Report closed'));
    } catch (error) {
      if (getGroupContext() === group) showToast(error.message);
    } finally { button.disabled = false; }
  };

  const handleInviteAction = async (button) => {
    const group = getGroupContext();
    if (!group || groupModeration.hidden || button.disabled) return;
    if (button.dataset.inviteAction === 'copy') {
      try {
        await navigator.clipboard.writeText(button.dataset.inviteUrl);
        if (getGroupContext() === group) showToast(tr('Приглашение скопировано', 'Invite link copied'));
      } catch {
        if (getGroupContext() === group) showToast(tr('Не удалось скопировать ссылку', 'Could not copy the link'));
      }
      return;
    }
    if (!window.confirm(tr('Отозвать эту ссылку-приглашение?', 'Revoke this invite link?'))) return;
    button.disabled = true;
    try {
      await requestJson('/api/chats/' + group.chatId + '/invites/' + button.dataset.inviteToken, { method: 'DELETE' });
      if (getGroupContext() !== group) return;
      await loadGroupModeration();
      if (getGroupContext() === group) showToast(tr('Приглашение отозвано', 'Invite revoked'));
    } catch (error) {
      if (getGroupContext() === group) showToast(error.message);
    } finally { button.disabled = false; }
  };

  return { loadGroupModeration, resetGroupModeration, handleReportAction, handleInviteAction };
};
})();
