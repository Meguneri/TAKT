(() => {
'use strict';

window.TaktConversationDates = ({
  messageArea, dateScrollIndicator, getLocale, calendarDateKey, formatConversationDate, make,
}) => {
  const state = { locale: '' };

  const dateLabelContext = () => {
    const currentLocale = getLocale();
    if (state.locale !== currentLocale) {
      state.locale = currentLocale;
      state.formatter = new Intl.DateTimeFormat(currentLocale, { dateStyle: 'full' });
    }
    return { currentLocale, today: calendarDateKey(new Date()) };
  };

  const syncDateLabel = (divider, message, day, { currentLocale, today }) => {
    const labelKey = `${currentLocale}:${today}:${day}`;
    if (divider.dataset.dateLabelKey === labelKey) return false;
    const date = new Date(message.created_at);
    divider.dateTime = day;
    divider.textContent = formatConversationDate(date);
    divider.setAttribute('aria-label', state.formatter.format(date));
    divider.dataset.dateLabelKey = labelKey;
    return true;
  };

  const appendConversationDateDivider = (message, previousRow) => {
    const day = calendarDateKey(message.created_at);
    const previousDate = previousRow?.dataset.messageCreatedAt;
    if (!day || (previousDate && day === calendarDateKey(previousDate))) return;
    const divider = make('time', 'date-divider');
    syncDateLabel(divider, message, day, dateLabelContext());
    messageArea.append(divider);
    dateScrollIndicator.hidden = true;
  };

  const syncConversationDateDividers = (messages) => {
    const labels = dateLabelContext();
    const existing = messageArea.querySelectorAll('.date-divider');
    const byDay = new Map();
    for (const divider of existing) {
      if (!byDay.has(divider.dateTime)) byDay.set(divider.dateTime, []);
      byDay.get(divider.dateTime).push(divider);
    }
    const rows = new Map([...messageArea.querySelectorAll('.message-row[data-message-id]')]
      .map((row) => [row.dataset.messageId, row]));
    let changed = false;
    let previousDay = '';
    messages.forEach((message) => {
      const day = calendarDateKey(message.created_at);
      if (!day || day === previousDay) return;
      const row = rows.get(String(message.id));
      if (!row) return;
      previousDay = day;
      const divider = byDay.get(day)?.shift() || make('time', 'date-divider');
      if (syncDateLabel(divider, message, day, labels)) changed = true;
      if (divider.nextSibling !== row) { messageArea.insertBefore(divider, row); changed = true; }
    });
    for (const unused of byDay.values()) {
      for (const divider of unused) { divider.remove(); changed = true; }
    }
    if (changed) dateScrollIndicator.hidden = true;
  };

  const syncConversationDateIndicator = () => {
    const dividers = messageArea.getElementsByClassName('date-divider');
    if (!dividers.length) {
      if (!dateScrollIndicator.hidden) dateScrollIndicator.hidden = true;
      return;
    }
    const scrollAnchor = messageArea.getBoundingClientRect().top + 12;
    let low = 0, high = dividers.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (dividers[mid].getBoundingClientRect().top <= scrollAnchor) low = mid;
      else high = mid - 1;
    }
    const activeDivider = dividers[low];
    if (dateScrollIndicator.textContent !== activeDivider.textContent) dateScrollIndicator.textContent = activeDivider.textContent;
    if (dateScrollIndicator.dateTime !== activeDivider.dateTime) dateScrollIndicator.dateTime = activeDivider.dateTime;
    const label = activeDivider.getAttribute('aria-label') || activeDivider.textContent;
    if (dateScrollIndicator.getAttribute('aria-label') !== label) dateScrollIndicator.setAttribute('aria-label', label);
    if (dateScrollIndicator.hidden) dateScrollIndicator.hidden = false;
  };

  return { appendConversationDateDivider, syncConversationDateDividers, syncConversationDateIndicator };
};
})();
