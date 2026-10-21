/* Account controls share the VPS API on desktop, Android and the web. */
(() => {
  'use strict';
  window.TaktAccountUI = ({root, request: rawRequest, user, setCsrf, openDialog, confirm, beforeDelete, afterDelete, deleteFailed, tr}) => {
    const request = async (url, options = {}) => {
      const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 20000);
      try { return await rawRequest(url, {...options, signal: controller.signal}); }
      catch (error) {
        if (error.name === 'AbortError') throw new Error(tr('Сервер не ответил вовремя. Проверьте соединение и повторно откройте настройки.', 'The server did not respond in time. Check your connection and reopen settings.'));
        throw error;
      } finally { clearTimeout(timer); }
    };
    const make = (tag, className = '', text = '') => {
      const node = document.createElement(tag); node.className = className; node.textContent = text; return node;
    };
    const dialog = make('dialog', 'account-security-dialog');
    dialog.dataset.accountSecurityDialog = ''; dialog.setAttribute('aria-labelledby', 'account-security-title');
    const shell = make('section', 'dialog-shell account-security-shell');
    const header = make('header', 'dialog-header'), title = make('h2', '', tr('Безопасность аккаунта', 'Account security'));
    title.id = 'account-security-title';
    const close = make('button', '', '×'); close.type = 'button'; close.setAttribute('aria-label', tr('Закрыть', 'Close'));
    header.append(title, close);
    const content = make('div', 'account-security-content'), status = make('p', 'account-security-status');
    status.setAttribute('role', 'status'); status.hidden = true; shell.append(header, status, content); dialog.append(shell); root.append(dialog);
    let generation = 0, owner = 0, busy = false, security = null;
    const current = token => token === generation && owner === Number(user()?.id) && dialog.open;
    const notice = (message, error = false) => { status.textContent = message; status.hidden = !message; status.classList.toggle('is-error', error); };
    const button = (label, action, className = 'account-security-action') => {
      const node = make('button', className, label); node.type = 'button'; node.addEventListener('click', action); return node;
    };
    const reset = () => { ++generation; content.replaceChildren(); status.textContent = ''; status.hidden = true; security = null; busy = false; };
    close.addEventListener('click', () => { if (!busy) dialog.close(); });
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
    dialog.addEventListener('close', reset);
    const setBusy = value => {
      busy = value; shell.setAttribute('aria-busy', String(value));
      shell.querySelectorAll('button, input').forEach(node => { node.disabled = value; });
    };
    const field = (form, label, name, {type = 'password', autocomplete = 'current-password', minLength = 0} = {}) => {
      const wrap = make('label', 'form-field'), input = make('input');
      input.name = name; input.type = type; input.autocomplete = autocomplete; input.required = true; input.maxLength = 1024;
      if (minLength) input.minLength = minLength;
      wrap.append(make('span', '', label), input); form.append(wrap); return input;
    };
    const page = (heading, copy) => {
      ++generation; content.replaceChildren(); notice(''); title.textContent = heading;
      content.append(button(tr('← Безопасность', '← Security'), () => void home(), 'account-security-back'));
      if (copy) content.append(make('p', 'account-security-copy', copy));
    };
    const perform = async (operation, success, token = generation) => {
      if (busy || !current(token)) return;
      setBusy(true); notice(tr('Сохраняем…', 'Saving…'));
      try {
        const result = await operation();
        // Cookie rotation must be reflected before any following authenticated call.
        if (current(token) && result?.csrf_token) setCsrf(result.csrf_token);
        if (current(token)) { setBusy(false); notice(''); await success(result); }
      } catch (error) { if (current(token)) { setBusy(false); notice(error.message, true); } }
      finally { if (current(token)) setBusy(false); }
    };
    const submit = (form, label, callback, danger = false) => {
      const node = make('button', danger ? 'primary-action account-security-danger' : 'primary-action', label);
      node.type = 'submit'; form.append(node);
      form.addEventListener('submit', event => { event.preventDefault(); if (form.reportValidity()) callback(); });
    };
    const passwordPage = () => {
      page(tr('Сменить пароль', 'Change password'), tr('Другие устройства выйдут из аккаунта. На этом устройстве вход сохранится.', 'Other devices will be signed out. This device will stay signed in.'));
      const form = make('form'); form.dataset.accountPasswordForm = '';
      const password = field(form, tr('Текущий пароль', 'Current password'), 'current_password');
      const next = field(form, tr('Новый пароль', 'New password'), 'new_password', {autocomplete: 'new-password', minLength: 8});
      const repeat = field(form, tr('Повторите новый пароль', 'Repeat new password'), 'repeat_password', {autocomplete: 'new-password', minLength: 8});
      submit(form, tr('Сохранить пароль', 'Save password'), () => {
        if (next.value !== repeat.value) { notice(tr('Новые пароли не совпадают', 'New passwords do not match'), true); repeat.focus(); return; }
        void perform(() => request('/api/account/password', {method: 'POST', body: JSON.stringify({current_password: password.value, new_password: next.value})}), async () => {
          form.reset(); await home(); notice(tr('Пароль изменён. Другие сеансы завершены. Создайте новый код восстановления.', 'Password changed. Other sessions ended. Create a new recovery code.'));
        });
      }); content.append(form); password.focus();
    };
    const recoveryPage = () => {
      page(tr('Код восстановления', 'Recovery code'), tr('Сохраните код в менеджере паролей или другом безопасном месте. Он позволит войти, если вы забудете пароль. Код действует один раз; новый заменит предыдущий.', 'Save this code in a password manager or another safe place. It lets you sign in if you forget your password. Each code works once; a new code replaces the previous one.'));
      const form = make('form'); form.dataset.accountRecoveryForm = '';
      const password = field(form, tr('Текущий пароль', 'Current password'), 'current_password');
      submit(form, tr('Создать код', 'Create code'), () => void perform(() => request('/api/account/recovery-code', {method: 'POST', body: JSON.stringify({current_password: password.value})}), data => {
        form.reset(); content.replaceChildren();
        content.append(make('p', 'account-security-copy', tr('Этот код показывается только сейчас. Никому его не отправляйте: с ним можно войти в ваш аккаунт.', 'This code is shown only now. Never send it to anyone: it grants access to your account.')));
        const code = make('textarea', 'account-recovery-code'); code.readOnly = true; code.rows = 4; code.value = data.recovery_code;
        code.spellcheck = false; code.autocomplete = 'off'; code.setAttribute('aria-label', tr('Ваш код восстановления', 'Your recovery code')); content.append(code);
        content.append(button(tr('Копировать код', 'Copy code'), async () => {
          try { await navigator.clipboard.writeText(code.value); notice(tr('Код скопирован. Сохраните его в безопасном месте.', 'Code copied. Save it somewhere safe.')); }
          catch { code.focus(); code.select(); notice(tr('Код выделен. Скопируйте и сохраните его.', 'Code selected. Copy and save it.')); }
        }));
        content.append(button(tr('Я сохранил код', 'I saved the code'), () => { code.value = ''; void home(); }, 'primary-action'));
        code.focus();
      })); content.append(form); password.focus();
    };
    const deletePage = () => {
      const username = user()?.username || '';
      page(tr('Удалить аккаунт', 'Delete account'), tr('Профиль, личное «Избранное», черновики и настройки будут удалены. Все устройства выйдут из аккаунта. Общие сообщения и пересланные файлы останутся у собеседников с подписью «Удалённый аккаунт». Отменить удаление нельзя.', 'Your profile, private Saved Messages, drafts and settings will be deleted. All devices will be signed out. Shared messages and forwarded files remain for other participants, labelled “Deleted account”. Deletion cannot be undone.'));
      const token = generation;
      const form = make('form'); form.dataset.accountDeleteForm = '';
      const confirmation = field(form, tr(`Введите логин ${username}`, `Enter your username ${username}`), 'confirmation', {type: 'text', autocomplete: 'off'});
      const password = field(form, tr('Текущий пароль', 'Current password'), 'current_password');
      submit(form, tr('Удалить мой аккаунт', 'Delete my account'), async () => {
        if (!current(token)) return;
        if (confirmation.value.trim() !== username) { notice(tr('Введите свой логин полностью', 'Enter your full username'), true); confirmation.focus(); return; }
        if (!await confirm({title: tr('Удалить аккаунт навсегда?', 'Permanently delete account?'), message: tr('Восстановить аккаунт после удаления не получится. Общая переписка останется у собеседников.', 'The account cannot be restored after deletion. Shared conversations remain for other participants.'), acceptLabel: tr('Удалить аккаунт', 'Delete account'), cancelLabel: tr('Отмена', 'Cancel'), tone: 'danger'})) return;
        if (!current(token)) return;
        void perform(async () => {
          await beforeDelete?.();
          if (!current(token)) return;
          try { return await request('/api/account', {method: 'DELETE', body: JSON.stringify({current_password: password.value, confirmation: confirmation.value.trim()})}); }
          catch (error) { if (current(token)) deleteFailed?.(); throw error; }
        }, async () => { form.reset(); content.replaceChildren(); notice(tr('Аккаунт удалён. Завершаем сеанс…', 'Account deleted. Signing out…')); await afterDelete(owner); }, token);
      }, true); content.append(form);
    };
    const reportStatus = report => report.status === 'open' ? tr('Ожидает рассмотрения', 'Awaiting review')
      : report.status === 'actioned' ? tr('Сообщение удалено', 'Message removed') : tr('Нарушение не подтверждено', 'No violation found');
    const reportsPage = async (moderation = false) => {
      page(moderation ? tr('Модерация сервиса', 'Service moderation') : tr('Мои жалобы', 'My reports'), moderation
        ? tr('Доступны только сообщения, на которые пожаловались. Решения записываются в журнал.', 'Only reported messages appear here. Decisions are recorded in the audit log.')
        : tr('Здесь появится решение по каждой вашей жалобе.', 'Decisions on your reports appear here.'));
      const token = generation, list = make('div', 'account-report-list'); content.append(list);
      let next = 0;
      const more = button(tr('Показать ещё', 'Show more'), () => void load()); more.hidden = true; content.append(more);
      const load = async () => {
        more.disabled = true; notice(tr('Загружаем…', 'Loading…'));
        try {
          const payload = await request(moderation ? `/api/moderation/reports?status=open&after=${next}` : `/api/reports?before=${next}`);
          if (!current(token)) return;
          notice('');
          for (const report of payload.reports || []) {
            const card = make('article', 'account-report-card'); card.dataset.reportId = report.id;
            card.append(make('strong', '', `${tr('Жалоба', 'Report')} #${report.id}`), make('span', 'account-report-status', reportStatus(report)));
            const reasons = {spam: tr('Спам', 'Spam'), scam: tr('Мошенничество', 'Scam'), harassment: tr('Оскорбления', 'Harassment'), other: tr('Другое', 'Other')};
            card.append(make('small', '', `${reasons[report.reason] || report.reason} · ${new Date(report.created_at).toLocaleDateString()}`));
            if (moderation) {
              card.append(make('p', 'account-report-excerpt', report.message_excerpt || tr('Сообщение без текста', 'Message without text')));
              if (report.details) card.append(make('p', 'account-security-copy', report.details));
              card.append(make('small', '', `${tr('Отправитель', 'Sender')}: ${report.subject_name || '—'} · ${tr('Автор жалобы', 'Reporter')}: ${report.reporter_name}`));
              const actions = make('div', 'account-report-actions');
              const review = async action => {
                if (!current(token)) return;
                if (action === 'remove_message' && !await confirm({title: tr('Удалить сообщение?', 'Remove message?'), message: tr('Сообщение будет удалено для всех участников чата. Решение сохранится в журнале.', 'The message will be removed for all chat participants. The decision will be recorded.'), acceptLabel: tr('Удалить', 'Remove'), cancelLabel: tr('Отмена', 'Cancel'), tone: 'danger'})) return;
                if (!current(token)) return;
                actions.querySelectorAll('button').forEach(node => { node.disabled = true; });
                try {
                  const reviewed = await request(`/api/reports/${report.id}`, {method: 'PATCH', body: JSON.stringify({action})});
                  if (!current(token)) return;
                  card.querySelector('.account-report-status').textContent = reportStatus(reviewed); actions.remove();
                } catch (error) { if (current(token)) notice(error.message, true); }
                finally { actions.querySelectorAll('button').forEach(node => { node.disabled = false; }); }
              };
              actions.append(button(tr('Нет нарушения', 'No violation'), () => void review('dismiss')),
                button(tr('Удалить сообщение', 'Remove message'), () => void review('remove_message'), 'account-security-action danger-action'));
              card.append(actions);
            }
            list.append(card);
          }
          if (!list.children.length) list.append(make('p', 'account-security-copy', tr('Жалоб пока нет', 'No reports yet')));
          next = moderation ? payload.next_after : payload.next_before; more.hidden = !next;
        } catch (error) { if (current(token)) { notice(error.message, true); more.hidden = false; more.textContent = tr('Повторить', 'Retry'); } }
        finally { more.disabled = false; }
      };
      await load();
    };
    const home = async () => {
      ++generation; const token = generation; content.replaceChildren(); title.textContent = tr('Безопасность аккаунта', 'Account security');
      notice(tr('Загружаем…', 'Loading…'));
      try {
        security = await request('/api/account/security');
        if (!current(token)) return;
        notice('');
        const row = (label, detail, action, danger = false) => {
          const item = button('', action, `account-security-row${danger ? ' danger-action' : ''}`);
          item.append(make('strong', '', label), make('small', '', detail), make('span', 'account-security-chevron', '›')); content.append(item);
        };
        if (security.password_auth) {
          row(tr('Пароль', 'Password'), tr('Сменить пароль и завершить другие сеансы', 'Change password and end other sessions'), passwordPage);
          row(tr('Код восстановления', 'Recovery code'), security.recovery_ready ? tr('Создан · можно заменить новым', 'Created · can be replaced') : tr('Не создан · сохраните на случай потери пароля', 'Not created · save one in case you lose your password'), recoveryPage);
        }
        row(tr('Мои жалобы', 'My reports'), tr('Статус и результаты рассмотрения', 'Status and review results'), () => void reportsPage());
        if (security.service_moderator) row(tr('Модерация сервиса', 'Service moderation'), tr('Сообщения, требующие рассмотрения', 'Messages awaiting review'), () => void reportsPage(true));
        if (security.password_auth) row(tr('Удалить аккаунт', 'Delete account'), tr('Действие нельзя отменить', 'This cannot be undone'), deletePage, true);
      } catch (error) {
        if (current(token)) { notice(error.message, true); content.append(button(tr('Повторить', 'Retry'), () => void home())); }
      }
    };
    return {open: () => { owner = Number(user()?.id); openDialog(dialog); return home(); }, reset: () => { reset(); if (dialog.open) dialog.close(); }};
  };
})();
