(() => {
'use strict';

// Sample loaded messages only. Drawing is bounded independently of history
// length, needs no scroll handler and requests nothing until a user clicks.
window.TaktMessageMap = ({
  messageArea, getActiveChatId, getRenderedChatId, getSessionGeneration,
  make, tr, formatTime, formatConversationDate, jump,
}) => {
  const map = messageArea.parentElement.querySelector('[data-message-map]');
  const wide = matchMedia('(min-width: 1100px) and (min-height: 570px)');
  let chatId, generation, records, key = '';
  const current = () => chatId && generation === getSessionGeneration() &&
    chatId === Number(getActiveChatId()) && chatId === Number(getRenderedChatId());

  const paint = () => {
    const points = [];
    if (wide.matches && current() && records.length >= 4) {
      const count = Math.min(11, records.length);
      for (let k = 0; k < count; ++k) {
        const m = records[Math.round(k * (records.length - 1) / (count - 1))];
        if (m && Number(m.chat_id) === chatId && Number.isSafeInteger(Number(m.id)) && Number(m.id) > 0 &&
            !m.deleted && !m.pending && !m.failed && !m.provisional) points.push(m);
      }
    }
    const length = m => m.attachment || m.media ? 32 : Math.min(32, 10 + Math.round((m.body?.length || 0) / 3));
    const next = points.map(m => [m.id,m.created_at,m.mine,length(m)].join('/')).join(',');
    if (key === next) return;
    key = next;
    map.hidden = points.length < 2;
    const go = tr('Перейти к сообщению', 'Go to message');
    map.setAttribute('aria-label', tr('Переход по времени', 'Navigate by time'));
    map.replaceChildren(...points.map(m => {
      const time = formatTime(m.created_at);
      const point = make('button', m.mine ? 'outgoing' : 'incoming');
      point.type = 'button';
      point.dataset.point = String(m.id);
      point.title = [go,formatConversationDate(m.created_at),time].join(' · ');
      point.setAttribute('aria-label', point.title);
      point.style.setProperty('--point-length', length(m)+'px');
      point.append(make('time','',time),make('i'));
      return point;
    }));
  };
  map.addEventListener('click', event => {
    const point = event.target.closest('button[data-point]');
    if (point && current() && map.contains(point)) void jump(Number(point.dataset.point), point);
  });
  wide.addEventListener('change', paint);

  return (chat, messages) => {
    generation = getSessionGeneration();
    chatId = chat && !chat.feed_key && messages?.length ? Number(chat.id) : 0;
    records = chatId ? messages : null;
    paint();
  };
};
})();
