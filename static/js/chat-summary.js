(() => {
'use strict';

window.TaktChatSummary = ({
  app, getActiveChatId, getUserId, getLocale, make, tr, formatTime,
  openAppDialog, closeFloatingMenus, requestJson,
}) => {
  const summaryDialog = app.querySelector('[data-summary-dialog]');
  const summaryResults = app.querySelector('[data-summary-results]');

  let summaryRequestToken = 0;
  const openSummary = async () => {
    const activeChatId = getActiveChatId();
    if (!activeChatId) return;
    const chatId = Number(activeChatId), userId = Number(getUserId()), token = ++summaryRequestToken;
    const isCurrent = () => token === summaryRequestToken && summaryDialog.open && Number(getActiveChatId()) === chatId && Number(getUserId()) === userId;
    summaryResults.replaceChildren(make('p', 'summary-muted', tr('Собираем выдержки из сообщений…', 'Collecting message excerpts…')));
    openAppDialog(summaryDialog); closeFloatingMenus();
    try {
      const data = await requestJson(`/api/chats/${chatId}/summary`);
      if (!isCurrent()) return;
      summaryResults.replaceChildren();
      summaryResults.append(make('p', 'summary-muted', tr('Выдержки из последних сообщений по ключевым словам. Это не список непрочитанных и не автоматический пересказ.',
        'Keyword-based excerpts from recent messages. Not an unread list or an automatic recap.')));
      const groups = [[tr('Возможные решения', 'Possible decisions'), data.decisions], [tr('Вопросы и просьбы', 'Questions and requests'), data.actions], [tr('Файлы', 'Files'), data.files]];
      groups.forEach(([label, items]) => {
        if (!items.length) return;
        const group = make('section', 'summary-group'); group.append(make('strong', '', label));
        items.forEach((item) => {
          const source = make('button', 'summary-source'); source.type = 'button';
          source.dataset.summaryMessageId = item.message_id; source.dataset.chatId = chatId;
          source.append(make('span', '', item.text), make('small', '', `${item.sender} · ${formatTime(item.created_at)}`)); group.append(source);
        });
        summaryResults.append(group);
      });
      if (data.other_count) summaryResults.append(make('p', 'summary-muted', getLocale() === 'en' ? `${data.other_count} more messages without explicit decisions or requests.` : `Ещё ${data.other_count} сообщений без явных решений или просьб.`));
      if (!groups.some(([, items]) => items.length) && !data.other_count) summaryResults.append(make('p', 'summary-muted', tr('В этом разговоре пока недостаточно сообщений для краткой сводки.', 'There are not enough messages for a short summary yet.')));
    } catch (error) { if (isCurrent()) summaryResults.replaceChildren(make('p', 'summary-muted', error.message)); }
  };

  const closeSummary = () => summaryDialog.close();

  return { openSummary, closeSummary };
};
})();
