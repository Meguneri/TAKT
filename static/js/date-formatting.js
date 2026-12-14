(() => {
  'use strict';
  window.TaktDateFormatting = ({ getLocale, tr }) => {
  const formatTime = (value) => {
    const currentLocale = getLocale();
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    if (formatTime.locale !== currentLocale) {
      formatTime.locale = currentLocale;
      formatTime.formatter = new Intl.DateTimeFormat(currentLocale, { hour: '2-digit', minute: '2-digit' });
    }
    return formatTime.formatter.format(date);
  };

  const calendarDateKey = (value) => {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  };

  const formatConversationDate = (value) => {
    const currentLocale = getLocale();
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const target = new Date(date); target.setHours(0, 0, 0, 0);
    const days = Math.round((today.getTime() - target.getTime()) / 86400000);
    if (days === 0) return tr('Сегодня', 'Today');
    if (days === 1) return tr('Вчера', 'Yesterday');
    const withYear = date.getFullYear() !== today.getFullYear();
    const key = `${currentLocale}:${withYear}`;
    const formatters = formatConversationDate.formatters || (formatConversationDate.formatters = new Map());
    if (!formatters.has(key)) formatters.set(key, new Intl.DateTimeFormat(currentLocale, {
      day: 'numeric', month: 'long', ...(withYear ? { year: 'numeric' } : {}),
    }));
    return formatters.get(key).format(date);
  };

    return { formatTime, calendarDateKey, formatConversationDate };
  };
})();
