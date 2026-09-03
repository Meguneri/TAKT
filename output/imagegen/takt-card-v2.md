# Карточка «Такт»: вариант 2

- Файл: `takt-card-v2.png`.
- Метод: один запрос к встроенному ImageGen, редактирование `static/images/og.png`.
- Статус: локальный вариант; не заменяет карточку в опубликованном релизе `c1a27c6`.
- Текст проверен визуально: «Такт», «Без номера телефона. Без лишнего.», «Общение под псевдонимом».
- Основание: VPS-регистрация требует логин, отображаемое имя и пароль, но не телефон и не подтверждение настоящего имени. Это не обещание анонимности перед сервером или E2EE.

## Итоговый промпт

```text
Use case: text-localization. Edit the supplied Russian messenger social-preview card. Preserve the existing deep navy background, thin blue/lilac dialogue outlines, elegant left-aligned typography, landscape composition and generous safe margins. Keep the large title exactly "Такт". Replace the old middle slogan completely with the exact text "Без номера телефона. Без лишнего." Set this on two balanced lines if needed to retain readable type and keep clear of the decorative dialogue outlines. Replace the small bottom descriptor completely with "Общение под псевдонимом". All Cyrillic text must be exact and crisp. Remove "Всё важное остаётся" and "Спокойный мессенджер". Change only the requested typography/text layout; do not invent a new logo, add UI, people, lock symbols, encryption claims or promises of complete anonymity. Maintain the original approximately 1.90:1 landscape aspect ratio.
```
