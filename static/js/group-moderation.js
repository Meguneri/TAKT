(() => {
'use strict';

window.TaktGroupModeration = ({
  app, groupModeration, getActiveChatId, getLocale, make, tr, formatTime,
  requestJson, openChat, showToast,
}) => {
  const moderationList = app.querySelector('[data-moderation-list]');
  const moderationCount = app.querySelector('[data-moderation-count]');
  const inviteList = app.querySelector('[data-invite-list]');

  const reportReasonLabel = (reason) => ({
    spam: tr('Спам', 'Spam'),
    scam: tr('Мошенничество', 'Scam'),
    harassment: tr('Оскорбления или травля', 'Harassment or bullying'),
    other: tr('Другое', 'Other'),
  }[reason] || reason);

  const renderGroupModeration = (payload) => {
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

  const loadGroupModeration = async () => {
    const activeChatId = getActiveChatId();
    if (!activeChatId || groupModeration.hidden) return;
    moderationList.replaceChildren(make('p', 'moderation-empty', tr('Загружаем жалобы…', 'Loading reports…')));
    inviteList.replaceChildren();
    try { renderGroupModeration(await requestJson(`/api/chats/${activeChatId}/moderation`)); }
    catch (error) { moderationList.replaceChildren(make('p', 'form-error', error.message)); }
  };

  const handleReportAction = (reportAction) => {
    const reportId = Number(reportAction.dataset.reportId);
    const action = reportAction.dataset.reportAction;
    if (action === 'remove_message' && !window.confirm(tr('Скрыть сообщение для всех участников группы?', 'Hide the message for everyone in the group?'))) return;
    reportAction.disabled = true;
    void requestJson(`/api/reports/${reportId}`, { method: 'PATCH', body: JSON.stringify({ action }) }).then(async () => {
      await loadGroupModeration();
      const chatId = getActiveChatId();
      if (action === 'remove_message' && chatId) await openChat(chatId, true, false);
      showToast(action === 'remove_message' ? tr('Сообщение скрыто', 'Message hidden') : tr('Жалоба закрыта', 'Report closed'));
    }).catch((error) => { reportAction.disabled = false; showToast(error.message); });
  };

  const handleInviteAction = (inviteAction) => {
    if (inviteAction.dataset.inviteAction === 'copy') {
      void navigator.clipboard.writeText(inviteAction.dataset.inviteUrl).then(() => showToast(tr('Приглашение скопировано', 'Invite link copied'))).catch(() => showToast(tr('Не удалось скопировать ссылку', 'Could not copy the link')));
    } else if (window.confirm(tr('Отозвать эту ссылку-приглашение?', 'Revoke this invite link?'))) {
      inviteAction.disabled = true;
      void requestJson(`/api/chats/${getActiveChatId()}/invites/${inviteAction.dataset.inviteToken}`, { method: 'DELETE' })
        .then(loadGroupModeration).then(() => showToast(tr('Приглашение отозвано', 'Invite revoked')))
        .catch((error) => { inviteAction.disabled = false; showToast(error.message); });
    }
  };

  return { loadGroupModeration, handleReportAction, handleInviteAction };
};
})();
