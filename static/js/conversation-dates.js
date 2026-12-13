(() => {
'use strict';

window.TaktConversationDates = ({
  messageArea, dateScrollIndicator, getLocale, calendarDateKey, formatConversationDate, make,
}) => {
  const state = { widths: new Map(), locale: '', fontPending: false };

  const syncConversationDateDividers = (messages) => {
    const currentLocale = getLocale();
    if (state.locale !== currentLocale) {
      state.locale = currentLocale;
      state.widths.clear();
      state.formatter = new Intl.DateTimeFormat(currentLocale, { dateStyle: 'full' });
    }
    const existing = messageArea.querySelectorAll('.date-divider');
    const byDay = new Map();
    for (const divider of existing) {
      if (!byDay.has(divider.dateTime)) byDay.set(divider.dateTime, []);
      byDay.get(divider.dateTime).push(divider);
    }
    const rows = new Map([...messageArea.querySelectorAll('.message-row[data-message-id]')]
      .map((row) => [row.dataset.messageId, row]));
    const dividers = [];
    const today = calendarDateKey(new Date());
    let changed = false;
    let previousDay = '';
    messages.forEach((message) => {
      const day = calendarDateKey(message.created_at);
      if (!day || day === previousDay) return;
      const row = rows.get(String(message.id));
      if (!row) return;
      previousDay = day;
      const divider = byDay.get(day)?.shift() || make('time', 'date-divider');
      const labelKey = `${currentLocale}:${today}:${day}`;
      if (divider.dataset.dateLabelKey !== labelKey) {
        const date = new Date(message.created_at);
        divider.dateTime = day;
        divider.textContent = formatConversationDate(date);
        divider.setAttribute('aria-label', state.formatter.format(date));
        divider.dataset.dateLabelKey = labelKey;
        changed = true;
      }
      if (divider.nextSibling !== row) { messageArea.insertBefore(divider, row); changed = true; }
      dividers.push(divider);
    });
    for (const unused of byDay.values()) {
      for (const divider of unused) { divider.remove(); changed = true; }
    }
    const syncDividerWidths = (remeasure = false) => {
      if (remeasure) state.widths.clear();
      if (!state.measure) {
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        if (context) {
          const style = getComputedStyle(dateScrollIndicator);
          context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
            + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth) + 4;
          state.measure = (label) => Math.ceil(context.measureText(label).width + padding);
        }
      }
      const missing = dividers.filter((divider) => !state.widths.has(divider.textContent));
      // Text metrics do not trigger layout of the newly inserted history rows.
      if (!state.measure) missing.forEach((divider) => divider.style.removeProperty('--date-divider-inline-size'));
      missing.forEach((divider) => state.widths.set(divider.textContent, state.measure
        ? state.measure(divider.textContent) : Math.ceil(divider.scrollWidth + 4)));
      const widestDivider = Math.max(0, ...state.widths.values());
      if (!widestDivider) return;
      dividers.forEach((divider) => divider.style.setProperty('--date-divider-inline-size', `${widestDivider}px`));
      dateScrollIndicator.style.setProperty('--date-divider-inline-size', `${widestDivider}px`);
    };
    state.syncWidth = syncDividerWidths;
    if (changed) { dateScrollIndicator.hidden = true; syncDividerWidths(); }
    if (document.fonts?.status === 'loading' && !state.fontPending) {
      state.fontPending = true;
      document.fonts.ready.then(() => window.requestAnimationFrame(() => {
        state.fontPending = false;
        state.syncWidth?.(true);
      }));
    }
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

  return { syncConversationDateDividers, syncConversationDateIndicator };
};
})();
