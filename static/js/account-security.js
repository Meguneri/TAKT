/* Account controls share the VPS API on desktop, Android and the web. */
(() => {
  'use strict';
  window.TaktAccountUI = ({root, localTiming, request: rawRequest, user, setCsrf, openDialog, confirm, beforeDelete, afterDelete, deleteFailed, tr}) => {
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
    const header = make('header', 'dialog-header'), title = make('h2', '', tr('Вход и защита', 'Sign-in and security'));
    title.id = 'account-security-title';
    const close = make('button', '', '×'); close.type = 'button'; close.setAttribute('aria-label', tr('Закрыть', 'Close'));
    const back = make('button','security-mobile-back','‹');
    back.type = 'button'; back.setAttribute('aria-label', tr('К настройкам','Back to settings'));
    back.addEventListener('click', () => {
      if (busy) return;
      dialog.close();
      const settings = root.querySelector('[data-settings-dialog]');
      if (settings) openDialog(settings);
    });
    if (root.querySelector('[data-settings-dialog]')) header.append(back);
    header.append(title, close);
    const content = make('div', 'account-security-content'), status = make('p', 'account-security-status');
    status.setAttribute('role', 'status'); status.hidden = true; shell.append(header, status, content); dialog.append(shell); root.append(dialog);
    let generation = 0, owner = 0, busy = false, security = null;
    const current = token => token === generation && owner === Number(user()?.id) && dialog.open;
    const notice = (message, error = false) => { status.textContent = message; status.hidden = !message; status.classList.toggle('is-error', error); };
    const button = (label, action, className = 'account-security-action') => {
      const node = make('button', className, label); node.type = 'button'; node.addEventListener('click', action); return node;
    };
    let stopWatch = () => {};
    const reset = () => { stopWatch(); dialog.querySelector('.settings-nav')?.remove(); ++generation; content.replaceChildren(); status.textContent = ''; status.hidden = true; security = null; busy = false; };
    close.className = 'security-close';
    close.addEventListener('click', () => { if (!busy) dialog.close(); });
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
    dialog.addEventListener('close', reset);
    const setBusy = value => {
      busy = value; shell.setAttribute('aria-busy', String(value));
      shell.querySelectorAll('button, input, select, textarea').forEach(node => { node.disabled = value || node.hasAttribute('data-unavailable'); });
    };
    const field = (form, label, name, {type = 'password', autocomplete = 'current-password', minLength = 0} = {}) => {
      const wrap = make('label', 'form-field'), input = make('input');
      input.name = name; input.type = type; input.autocomplete = autocomplete; input.required = true; input.maxLength = 1024;
      if (minLength) input.minLength = minLength;
      wrap.append(make('span', '', label), input); form.append(wrap); return input;
    };
    const page = (heading, copy) => {
      stopWatch(); ++generation; content.replaceChildren(); notice(''); title.textContent = heading;
      content.append(button(tr('← Безопасность', '← Security'), () => void home(security), 'account-security-back'));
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
      if (security?.two_factor) otpField(form);
      const node = make('button', danger ? 'primary-action account-security-danger' : 'primary-action', label);
      node.type = 'submit'; form.append(node);
      form.addEventListener('submit', event => { event.preventDefault(); if (form.reportValidity()) callback(); });
    };
    const activeTab = name => dialog.querySelectorAll('[data-security-tab]').forEach(
      tab => tab.classList.toggle('is-current',tab.dataset.securityTab === name));
    const requestsLabel = () => tr('Мои обращения','My requests');
    const supportTicket = item => {
      const card = make('article','support-ticket');
      const heading = make('div','support-ticket-heading');
      const topics = {bug:tr('Ошибка','App issue'),account:tr('Жалоба на аккаунт','Account report'),
        complaint:tr('Жалоба','Complaint')};
      const states = {open:tr('Принято','Received'),in_progress:tr('В работе','In progress'),done:tr('Закрыто','Closed')};
      const stamp = value => {
        const date = new Date(value);
        return make('time','',Number.isFinite(date.getTime()) ? date.toLocaleString(tr('ru-RU','en-US'),
          {dateStyle:'medium',timeStyle:'short'}) : '');
      };
      const answered = typeof item.reply === 'string' && item.reply.trim().length > 0;
      const label = answered ? tr('Есть ответ','Answered') : states[item.status];
      heading.append(make('strong','',(topics[item.kind] || tr('Обращение','Request')) + ' №' + item.id),
        make('span','support-ticket-state',label));
      card.append(heading,stamp(item.created_at));
      const text = make('p','',item.details);
      if (text.textContent.length > 210) {
        const question = make('details','support-question');
        const summary = make('summary','',text.textContent.slice(0,110)+'…');
        question.addEventListener('toggle',()=>{
          summary.textContent = question.open ? tr('Свернуть обращение','Collapse request') : text.textContent.slice(0,110)+'…';
        });
        question.append(summary,text);
        card.append(question);
      } else card.append(text);
      if (answered) {
        const reply = make('section','support-ticket-reply');
        reply.append(make('strong','',tr('Ответ поддержки','Support reply')),make('p','',item.reply));
        if (item.reply_at) reply.append(stamp(item.reply_at));
        card.append(reply);
      }
      return card;
    };
    const supportNavigation = (form,token,historyFirst) => {
      title.textContent = tr('Поддержка','Support');
      const bar = make('div','support-switch'), history = make('section','support-history');
      const list = make('div','support-list'), seen = new Set();
      let serial = 0, offset = 0;
      const writing = button(tr('Написать','Write'),()=>choose(false));
      const reading = button(requestsLabel(),()=>choose(true));
      const refresh = button(tr('Обновить','Refresh'),()=>void load(0),'account-security-back');
      const more = button(tr('Показать ещё','Show more'),()=>void load(offset));
      bar.append(writing,reading);
      history.hidden = true;
      history.append(refresh,list,more);
      content.prepend(bar); content.append(history);
      const clear = () => {
        ++serial; seen.clear(); offset = 0;
        list.replaceChildren(); more.hidden = true;
      };
      const load = async start => {
        if (start === 0) clear();
        if (!current(token) || history.hidden || document.hidden) return;
        const id = ++serial;
        const valid = () => id === serial && current(token) && !history.hidden && !document.hidden;
        refresh.disabled = more.disabled = true;
        list.setAttribute('aria-busy','true'); notice('');
        try {
          const page = await request('/api/support?offset='+start,{cache:'no-store'});
          if (!valid()) return;
          if (!Array.isArray(page?.items)) throw new Error();
          for (const item of page.items) {
            if (!Number.isSafeInteger(item?.id) || item.id < 1 || seen.has(item.id)) continue;
            seen.add(item.id);
            list.append(supportTicket(item));
          }
          if (!seen.size) list.append(make('p','account-security-copy',tr('Обращений пока нет','No requests yet')));
          offset = start + 40;
          more.hidden = !page.more || !page.items.length;
        } catch (error) {
          if (!valid()) return;
          if (error.status === 401 || error.status === 403) {
            reset();
            notice(tr('Сеанс изменился. Войдите в Такт заново.','Your session changed. Sign in again.'),true);
          } else if ([404,405].includes(error.status)) {
            // A previous server version can still receive the current draft.
            stopWatch(); bar.remove(); history.remove(); form.hidden = false;
            security = null;
            title.textContent = tr('Сообщить об ошибке','Report a bug');
          } else notice(tr('Не удалось загрузить обращения. Повторите попытку.','Could not load requests. Try again.'),true);
        } finally {
          if (valid()) {
            refresh.disabled = more.disabled = false;
            list.removeAttribute('aria-busy');
          }
        }
      };
      function choose(showHistory) {
        if (!current(token) || busy) return;
        writing.setAttribute('aria-pressed',String(!showHistory));
        reading.setAttribute('aria-pressed',String(showHistory));
        // Hide the form in place so that its text, screenshot and consent survive.
        form.hidden = showHistory; history.hidden = !showHistory;
        shell.scrollTop = 0; notice('');
        if (showHistory) void load(0); else clear();
      }
      const visibility = () => {
        if (document.hidden || !current(token)) clear();
        else if (!history.hidden) void load(0);
      };
      document.addEventListener('visibilitychange',visibility);
      window.addEventListener('pagehide',clear);
      stopWatch = () => {
        clear();
        document.removeEventListener('visibilitychange',visibility);
        window.removeEventListener('pagehide',clear);
        stopWatch = () => {};
      };
      choose(historyFirst);
    };
    const feedbackPage = (historyFirst = false) => {
      activeTab('feedback');
      stopWatch();
      const token = ++generation;
      content.replaceChildren(); notice('');
      title.textContent = tr('Сообщить об ошибке', 'Report a bug');
      const form = make('form', 'support-form');
      const {nativePlatform, shellVersion} = document.documentElement.dataset;
      const platform = nativePlatform === 'other' ? 'native' : nativePlatform || 'web';
      const version = /^\d{1,4}\.\d{1,4}\.\d{1,6}$/.test(shellVersion) ? shellVersion : '';
      const control = (name, caption, tag) => {
        const wrap = make('label', 'form-field'), node = make(tag);
        node.name = name; wrap.append(make('span', '', caption), node); form.append(wrap);
        return node;
      };
      const kind = control('kind', tr('Тема','Topic'), 'select');
      for (const [value, label] of [
        ['bug',tr('Ошибка в приложении','App issue')], ['account',tr('Жалоба на аккаунт','Report an account')],
        ['complaint',tr('Другая жалоба','Other complaint')],
      ]) kind.append(new Option(label, value));
      const subject = control('subject', tr('Логин пользователя','Username'), 'input');
      subject.maxLength = 33; subject.placeholder = '@username'; subject.autocomplete = 'off';
      // Freeze the local minute when opening the form. Writing a report
      // must not replace the event with the time taken to describe it.
      const timing = localTiming?.report();
      const include = make('input'); include.type = 'checkbox'; include.autocomplete = 'off';
      const optIn = make('label','support-timing');
      optIn.append(include, make('span','', tr('Приложить замеры задержек','Attach local timings')));
      const preview = make('p', 'account-security-copy support-timing-preview');
      preview.setAttribute('aria-live', 'polite');
      let timingText = '';
      if (timing) {
        const { seconds, source, slow, longest, sends, maxSend, previews } = timing;
        const lines = [tr('Замеры за последние ' + seconds + ' с', 'Timings for the last ' + seconds + ' s')];
        if (source) lines.push((source === 'long-animation-frame'
          ? tr('Кадры от 50 мс', 'Frames of 50 ms or longer') : tr('Задачи от 50 мс','Tasks of 50 ms or longer')) +
          ' — ' + slow + (slow ? tr(', до ' + longest + ' мс', ', up to ' + longest + ' ms') : ''));
        if (sends) lines.push(tr('Появление в чате — до ' + maxSend + ' мс. Замеров — ' + sends,
          'Adding to chat — up to ' + maxSend + ' ms. Samples — ' + sends));
        lines.push(tr('Повторные загрузки превью — ', 'Preview retries — ') + previews);
        timingText = lines.join('\n');
      }
      const change = () => {
        optIn.hidden = kind.value !== 'bug' || !timing;
        if (optIn.hidden) include.checked = false;
        preview.hidden = !include.checked;
        preview.textContent = include.checked ? timingText : '';
        subject.required = kind.value === 'account';
        subject.parentElement.hidden = !subject.required;
      };
      include.addEventListener('change', change);
      kind.addEventListener('change', change); change();
      const details = control('details', tr('Что произошло?','What happened?'), 'textarea');
      details.required = true; details.maxLength = 2000; details.rows = 4;
      details.placeholder = tr('Опишите проблему и шаги, которые к ней привели','Describe the issue and how to reproduce it');
      const file = make('input'); file.type = 'file'; file.accept = 'image/png,image/jpeg,image/webp'; file.hidden = true;
      const image = make('img'); image.alt = tr('Приложенный снимок', 'Attached screenshot'); image.hidden = true;
      const attach = button(tr('Прикрепить снимок', 'Attach screenshot'), () => file.click());
      const remove = button(tr('Убрать снимок', 'Remove screenshot'), () => clearImage());
      remove.hidden = true;
      let shot = null, revision = 0;
      const clearImage = () => {
        ++revision; shot = null; file.value = ''; image.removeAttribute('src');
        image.hidden = remove.hidden = true; attach.hidden = false;
      };
      file.addEventListener('change', async () => {
        const selected = file.files[0];
        clearImage(); notice('');
        if (!selected) return;
        const rev = revision;
        const src = URL.createObjectURL(selected);
        send.disabled = attach.disabled = true;
        try {
          if (!['image/png','image/jpeg','image/webp'].includes(selected.type) || selected.size > 12 * 1024 * 1024) throw new Error();
          const original = new Image();
          original.src = src; await original.decode();
          const scale = Math.min(1,1600/Math.max(original.width,original.height));
          const canvas = make('canvas');
          canvas.width = Math.max(1,Math.round(original.width*scale));
          canvas.height = Math.max(1,Math.round(original.height*scale));
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = 'white'; ctx.fillRect(0,0,canvas.width,canvas.height);
          ctx.drawImage(original,0,0,canvas.width,canvas.height);
          // Preview the same pixels we send. No original filename or EXIF crosses the network.
          const blob = await new Promise(resolve => canvas.toBlob(resolve,'image/jpeg',.84));
          if (!blob) throw new Error();
          if (rev !== revision || !current(token)) return;
          shot = blob; image.src = canvas.toDataURL('image/jpeg',.84);
          image.hidden = remove.hidden = false; attach.hidden = true;
        } catch {
          if (current(token)) notice(tr('Выберите снимок PNG, JPEG или WebP до 12 МБ','Choose a PNG, JPEG or WebP up to 12 MB'),true);
        } finally {
          URL.revokeObjectURL(src);
          if (current(token)) send.disabled = attach.disabled = false;
        }
      });
      const send = make('button','primary-action',tr('Отправить','Send')); send.type = 'submit';
      const device = platform + (version ? ' · ' + version : '');
      const disclosure = make('p','account-security-copy',tr(
        'Администратор увидит ваш логин, текст, выбранный снимок и данные приложения',
        'The administrator will see your username, text, selected screenshot and app details') + ' (' + device + '). ' +
        tr('Скройте пароли и личные данные.','Hide passwords and personal information.'));
      form.append(file, image, attach, remove, optIn, preview, disclosure, send);
      form.addEventListener('submit', event => {
        event.preventDefault();
        if (send.disabled || !current(token) || !form.reportValidity()) return;
        if (!details.value.trim()) { details.focus(); return; }
        const body = new FormData();
        const extra = kind.value === 'bug' && include.checked && timingText ? '\n\n' + timingText : '';
        const text = details.value.trim() + extra;
        if (text.length > details.maxLength) {
          notice(tr('Вместе с замерами больше 2000 символов. Сократите описание или уберите замеры.',
            'The report with timings exceeds 2,000 characters. Shorten the text or uncheck timings.'), true);
          details.focus(); return;
        }
        body.set('kind',kind.value); body.set('details',text);
        body.set('platform',platform); body.set('version',version);
        if (subject.required) body.set('subject',subject.value.trim());
        if (shot) body.set('screenshot',shot,'screen.jpg');
        void perform(async () => {
          try {
            const result = await request('/api/support',{method:'POST', body});
            if (Number.isSafeInteger(result?.id) && result.id > 0) return result;
          } catch (error) {
            if (error.code === 'SESSION_PENDING') throw new Error(tr(
              'Обращение не отправлено. Дождитесь подключения и повторите попытку.',
              'Report not sent. Wait for the connection and try again.'));
            if (error.status && error.status < 500) throw error;
          }
          // The server may have committed the ticket before the response was lost. Never retry automatically.
          throw new Error(tr(
            'Подтверждение не получено. Обращение могло дойти. При повторной отправке возможен дубликат.',
            'No confirmation received. Your report may have arrived. Sending it again could create a duplicate.'));
        }, result => {
          clearImage(); stopWatch();
          content.replaceChildren(button(tr('Готово','Done'), () => dialog.close(), 'primary-action'));
          if (security?.support_replies === true) content.prepend(button(requestsLabel(),()=>feedbackPage(true)));
          notice(tr('Обращение принято','Report received') + ' №' + result.id);
        }, token);
      });
      content.append(form);
      if (security?.support_replies === true) supportNavigation(form,token,historyFirst);
      else if (!security) {
        // Opening "Report a bug" directly must not wait for capabilities.
        void request('/api/account/security').then(snapshot => {
          if (!current(token) || snapshot?.support_replies !== true) return;
          security = snapshot;
          if (form.isConnected) supportNavigation(form,token,historyFirst);
          else content.prepend(button(requestsLabel(),()=>feedbackPage(true)));
        }).catch(()=>{}); // Reporting remains available on older or offline servers.
      }
    };
    const passwordPage = () => {
      page(tr('Сменить пароль', 'Change password'), tr('Другие устройства выйдут из аккаунта. На этом устройстве вход сохранится.', 'Other devices will be signed out. This device will stay signed in.'));
      if (!security.password_leaked && riskReason()) content.append(make('p','identity-risk-copy',riskReason()));
      if (security.password_leaked) content.append(make('p','identity-risk-copy',tr('Этот пароль встречается в известных утечках. Это не означает, что ваш аккаунт взломан. Смените пароль везде, где вы его использовали.', 'This password appeared in a breach. This does not mean your account was compromised. Change it everywhere you used it.')));
      const form = make('form'); form.dataset.accountPasswordForm = '';
      const password = field(form, tr('Текущий пароль', 'Current password'), 'current_password');
      const next = field(form, tr('Новый пароль', 'New password'), 'new_password', {autocomplete: 'new-password', minLength: 8});
      const repeat = field(form, tr('Повторите новый пароль', 'Repeat new password'), 'repeat_password', {autocomplete: 'new-password', minLength: 8});
      const warning = make('label','risk-accept');
      const accept = make('input'); accept.type = 'checkbox';
      warning.append(accept,tr('Понимаю риск и хочу использовать этот пароль','I understand the risk and want to use this password'));
      warning.hidden = true; form.append(warning);
      next.addEventListener('input', () => { warning.hidden = true; accept.checked = accept.required = false; notice(''); });
      submit(form, tr('Сохранить пароль', 'Save password'), () => {
        if (next.value !== repeat.value) { notice(tr('Новые пароли не совпадают', 'New passwords do not match'), true); repeat.focus(); return; }
        void perform(() => request('/api/account/password', {method: 'POST', body: JSON.stringify({otp:form.elements.otp?.value, current_password: password.value, new_password: next.value, accept_risk:accept.checked})}).catch(error => {
          if (['PASSWORD_LEAKED', 'PASSWORD_COMMON'].includes(error.code)) { warning.hidden = false; accept.required = true; }
          throw error;
        }), async () => {
          form.reset(); await home(); notice(tr('Пароль изменён. Другие сеансы завершены. Создайте новый код восстановления.', 'Password changed. Other sessions ended. Create a new recovery code.'));
        });
      }); content.append(form); password.focus();
    };
    const recoveryPage = () => {
      page(tr('Код восстановления', 'Recovery code'), tr('Сохраните код в менеджере паролей или другом безопасном месте. Он позволит войти, если вы забудете пароль. Код действует один раз; новый заменит предыдущий.', 'Save this code in a password manager or another safe place. It lets you sign in if you forget your password. Each code works once; a new code replaces the previous one.'));
      const form = make('form'); form.dataset.accountRecoveryForm = '';
      const password = field(form, tr('Текущий пароль', 'Current password'), 'current_password');
      submit(form, tr('Создать код', 'Create code'), () => void perform(() => request('/api/account/recovery-code', {method: 'POST', body: JSON.stringify({otp:form.elements.otp?.value, current_password: password.value})}), data => {
        form.reset(); content.replaceChildren();
        content.append(make('p', 'account-security-copy', tr('Этот код показывается только сейчас. Никому его не отправляйте: с ним можно войти в ваш аккаунт.', 'This code is shown only now. Never send it to anyone: it grants access to your account.')));
        const code = make('textarea', 'account-recovery-code'); code.readOnly = true; code.rows = 4; code.value = data.recovery_code;
        code.spellcheck = false; code.autocomplete = 'off'; code.setAttribute('aria-label', tr('Ваш код восстановления', 'Your recovery code')); content.append(code);
        content.append(button(tr('Копировать код', 'Copy code'), async () => {
          try { await navigator.clipboard.writeText(code.value); notice(tr('Код скопирован. Сохраните его в безопасном месте.', 'Code copied. Save it somewhere safe.')); }
          catch { code.focus(); code.select(); notice(tr('Код выделен. Скопируйте и сохраните его.', 'Code selected. Copy and save it.')); }
        }));
        content.append(button(tr('Я сохранил код', 'I saved the code'), () => {
          // The issuer has committed recovery_ready. Discard the one-time
          // view synchronously, even if the next network request stalls.
          code.value = '';
          void home({...security, recovery_ready:true});
        }, 'primary-action'));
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
          try { return await request('/api/account', {method: 'DELETE', body: JSON.stringify({otp:form.elements.otp?.value, current_password: password.value, confirmation: confirmation.value.trim()})}); }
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
    const postIdentity = data => request('/api/account/identity', {method:'POST', body:JSON.stringify(data)});
    const googleLinkPage = grant => {
      const start = async () => {
        page('Google', tr('Выберите аккаунт в браузере. Подтверждение вернётся в Такт автоматически.',
          'Choose your account in the browser. Takt will receive confirmation automatically.'));
        const token = generation;
        const controller = new AbortController();
        const cancel = () => controller.abort();
        dialog.addEventListener('close', cancel, {once:true});
        content.querySelector('button').addEventListener('click', cancel, {once:true});
        try {
          const result = await window.TaktIdentity.google('link', controller.signal);
          if (current(token)) googleLinkPage(result);
        } catch (error) {
          if (current(token)) { googleLinkPage(); notice(error.message, true); }
        } finally { dialog.removeEventListener('close', cancel); }
      };
      if (!grant) {
        page('Google', tr('Выберите аккаунт Google в браузере, затем подтвердите привязку паролем Такта.',
          'Choose a Google account in your browser and confirm with your Takt password.'));
        content.append(button(tr('Выбрать аккаунт Google', 'Choose a Google account'), start, 'primary-action'));
        return;
      }
      page('Google', tr('Подтвердите привязку паролем, с которым входите в Такт.',
        'Confirm with the password you use to sign in to Takt.'));
      const form = make('form');
      const password = field(form, tr('Пароль Такта', 'Takt password'), 'current_password');
      password.addEventListener('input', () => {
        if (password.hasAttribute('aria-invalid')) { password.removeAttribute('aria-invalid'); notice(''); }
      });
      submit(form, tr('Подключить', 'Connect'), () => {
        const token = generation;
        void perform(async () => {
          try {
            return await postIdentity({action:'google-link', ticket:grant.ticket, proof:grant.proof,
              current_password:password.value, otp:form.elements.otp?.value});
          } catch (error) {
            if (!current(token) || error.code !== 'REAUTH_REQUIRED') throw error;
            password.value = '';
            password.setAttribute('aria-invalid','true');
            throw new Error(tr('Пароль Такта не подошёл. Введите его ещё раз.', 'Incorrect Takt password. Please try again.'));
          }
        }, async () => { form.reset(); await home(); }, token).then(() => {
          if (current(token) && password.hasAttribute('aria-invalid')) password.focus();
        });
      });
      content.append(form, button(tr('Выбрать другой аккаунт', 'Choose another account'), start, 'account-security-back'));
      password.focus();
    };
    const methodPage = (heading, action) => {
      const setup = action === 'otp-start', key = action === 'key-start', check = action === 'check-password';
      const connect = action === 'enable-xon';
      const copy = connect ? tr('Сейчас, каждые 6 часов и при ручной проверке Такт отправит XposedOrNot первые 10 символов хеша Keccak‑512. По ним проще узнать частый пароль, чем по 5 символам в Pwned Passwords. Совпадение может быть неточным. Такт хранит эту часть хеша в зашифрованном виде до отключения или смены пароля.',
        'Now, every 6 hours and on manual checks, Takt will send XposedOrNot the first 10 characters of the Keccak-512 hash. Common passwords are easier to identify than with the 5 characters sent to Pwned Passwords. Matches can be inexact. Takt keeps this prefix encrypted until you disconnect or change your password.')
        : action === 'disable-xon' ? tr('Такт прекратит отправку запросов и удалит сохранённую часть хеша XposedOrNot. Предупреждение о риске останется до смены пароля.',
          'Takt will stop sending requests and remove the saved XposedOrNot prefix. Any risk warning remains until you change your password.')
        : check ? tr('Подтвердите пароль Такта. Сервер проверит его сейчас и будет проверять каждые 6 часов, даже когда приложение закрыто. Сервис Pwned Passwords получает только первые 5 символов хеша.', 'Confirm your Takt password. The server will check it now and every 6 hours, even when the app is closed. Pwned Passwords receives only the first 5 characters of the hash.')
        : setup ? tr('Сначала сохраните код восстановления. Затем подключите приложение для одноразовых кодов.', 'Save a recovery code first, then connect your authenticator.')
        : key ? tr('Ключ сохранится в менеджере ключей вашего устройства.', 'The key will be stored by your device.')
        : tr('Для отключения подтвердите пароль Такта.', 'Confirm your password to disconnect.');
      page(heading, copy);
      if (setup && !security.recovery_ready) {
        content.append(button(tr('Создать код восстановления', 'Create recovery code'), recoveryPage));
      }
      const form = make('form');
      const password = field(form, tr('Текущий пароль', 'Current password'), 'current_password');
      if (connect) {
        const consent = make('label', 'risk-accept');
        const input = make('input'); input.type = 'checkbox'; input.name = 'consent'; input.required = true;
        consent.append(input, tr('Разрешаю отправлять часть хеша в XposedOrNot', 'Allow sending the hash prefix to XposedOrNot'));
        form.append(consent);
      }
      let ticket;
      submit(form, connect ? tr('Подключить и проверить','Connect and check') : check ? tr('Проверить сейчас','Check now') : setup || key ? tr('Продолжить', 'Continue') : tr('Отключить', 'Disconnect'), () => {
        const data = {action, current_password:password.value, otp:form.elements.otp?.value};
        if (connect) data.consent = form.elements.consent.checked;
        const token = generation;
        void perform(async () => {
          const result = await postIdentity({...data, ticket});
          if (key && current(token)) {
            const credential = await navigator.credentials.create({publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(result.options)});
            if (current(token)) return postIdentity({...data, action:'key-confirm', ticket:result.ticket, credential:credential.toJSON()});
          }
          return result;
        }, async result => {
          if (result.qr) {
            ticket = result.ticket;
            const apply = form.querySelector('button[type=submit]');
            const image = make('img','otp-image');
            image.alt = tr('QR-код для приложения', 'Authenticator QR code');
            image.src = 'data:image/png;base64,' + result.qr;
            form.append(image, make('code','otp-secret',result.secret));
            otpField(form);
            action = 'otp-confirm';
            apply.textContent = tr('Подключить', 'Connect'); form.append(apply);
          } else { form.reset(); await home(); }
        });
      });
      content.append(form); password.focus();
    };
    const otpField = form => {
      const otp = field(form, tr('Код из приложения', 'Authenticator code'), 'otp', {type:'text', autocomplete:'one-time-code'});
      otp.inputMode = 'numeric'; otp.pattern = '[0-9]{6}'; otp.maxLength = 6;
    };
    const icon = name => {
      const wrap = make('span', 'identity-icon ' + name);
      wrap.setAttribute('aria-hidden', 'true');
      if (name === 'google') wrap.append(make('span','google-mark'));
      else {
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('class','ui-icon');
        const custom = {key:'M14 13a5 5 0 1 0-3-3L3 18v3h4v-3h3v-2l4-3M16 7h.1', monitor:'M3 4h18v13H3zM12 17v3m-4 0h8'};
        if (custom[name]) {
          const path = document.createElementNS(ns,'path'); path.setAttribute('d', custom[name]);
          svg.setAttribute('viewBox','0 0 24 24'); svg.append(path);
        } else {
          const use = document.createElementNS(ns, 'use'); use.setAttribute('href', '#icon-' + name); svg.append(use);
        }
        wrap.append(svg);
      }
      return wrap;
    };
    const riskReason = () => {
      if (security.password_leaked) return tr('Пароль найден в утечках', 'Password found in breaches');
      if (security.password_monitor?.xon?.possible)
        return tr('Возможное совпадение в XposedOrNot', 'Possible XposedOrNot match');
      if (security.password_monitor?.common?.length)
        return tr('Слишком распространённый пароль', 'Common password');
      return '';
    };
    const sourceTitle = tr('Источники проверки', 'Check sources');
    const sourcesPage = () => {
      const watch = security.password_monitor;
      page(sourceTitle, tr('Если менеджер паролей предупредил об утечке, смените пароль даже при отсутствии совпадений.',
        'If your password manager reports a leak, change the password even if these checks found no match.'));
      const list = make('div', 'identity-list password-sources');
      const add = (name, detail) => {
        const item = make('div', 'method-copy');
        item.append(make('strong','',name), make('small','',detail));
        list.append(item);
      };
      const absent = tr('Нет совпадений', 'No match');
      const unavailable = tr('Нет ответа', 'Unavailable');
      const date = time => time ? new Date(time * 1000).toLocaleString(tr('ru-RU','en-US'), {dateStyle:'short',timeStyle:'short'}) : '';
      const primary = security.password_leaked ? riskReason() : watch.status === 'active' ? absent
        : watch.status === 'pending' ? tr('Ожидаем результат','Pending') : unavailable;
      add('Pwned Passwords', [primary, date(watch.checked_at)].filter(Boolean).join(' · '));
      const local = watch.common == null ? unavailable : watch.common.length
        ? tr('Совпадение', 'Match') + ' · ' + watch.common.join(', ') : absent;
      add('Django + zxcvbn', tr('Списки частых паролей на сервере Такта', 'Common password lists on the Takt server') + ' · ' + local);
      const xon = watch.xon;
      const status = xon.enabled ? xon.unavailable ? unavailable : xon.checked_at ? (xon.possible ? '' : absent)
        : tr('Ожидаем результат', 'Pending') : tr('Выключено', 'Off');
      add('XposedOrNot', [xon.possible && tr('Возможное совпадение по части хеша', 'Possible partial hash match'), status,
        date(xon.checked_at)].filter(Boolean).join(' · '));
      content.append(list, button(xon.enabled ? tr('Отключить XposedOrNot','Disconnect XposedOrNot')
        : tr('Подключить XposedOrNot','Connect XposedOrNot'), () => methodPage('XposedOrNot', xon.enabled ? 'disable-xon' : 'enable-xon')),
        button(tr('Сменить пароль', 'Change password'), passwordPage, 'account-security-back'));
    };
    const monitorTitle = tr('Проверка утечек', 'Breach checks');
    const partialCheck = watch => watch.common === null || watch.xon?.unavailable ||
      (watch.xon?.enabled && !watch.xon.checked_at);
    const monitorHint = watch => {
      const {status, checked_at} = watch;
      if (status === 'needs_password') return tr('Подтвердите пароль один раз', 'Confirm your password once');
      if (status === 'disabled') return tr('Отключено на сервере', 'Disabled on the server');
      const date = checked_at && new Date(checked_at * 1000).toLocaleString(tr('ru-RU','en-US'), {dateStyle:'short',timeStyle:'short'});
      const last = date ? tr('Проверено ', 'Checked ') + date : '';
      const next = status === 'retry' ? tr('Нет ответа. Повтор через 15 мин', 'Unavailable. Retrying in 15 min')
        : status === 'pending' ? tr('Ожидаем результат', 'Waiting for results')
        : tr('Каждые 6 ч', 'Every 6 hours');
      const result = (status !== 'active' || riskReason() || partialCheck(watch)) ? ''
        : watch.xon ? tr('В выбранных источниках совпадений нет', 'No match in selected sources')
        : tr('Нет совпадений в Pwned Passwords', 'No match in Pwned Passwords');
      return [result, next, last].filter(Boolean).join(' · ');
    };
    const watchPassword = (token, update) => {
      let fetching = false, checking = false, revision = 0, checkNotice = '', countdown, until = 0;
      const wait = seconds => {
        until = Date.now() + seconds * 1000;
        const tick = () => {
          if (!current(token)) return;
          const remaining = Math.max(0, Math.ceil((until - Date.now()) / 1000));
          update(false, remaining, true);
          countdown = remaining ? setTimeout(tick, 1000) : null;
        };
        tick();
      };
      const refresh = async () => {
        if (!current(token) || busy || document.hidden || fetching || checking) return;
        const before = revision;
        fetching = true;
        try {
          const next = await request('/api/account/security');
          if (current(token) && before === revision && !busy && next.password_monitor && next.password_auth) {
            const changed = security.password_leaked !== next.password_leaked || security.protected !== next.protected
              || JSON.stringify(security.password_monitor) !== JSON.stringify(next.password_monitor);
            if (changed) {
              security = next;
              if (checkNotice && status.textContent === checkNotice) notice('');
              update(false, Math.max(0, Math.ceil((until - Date.now()) / 1000)));
            }
          }
        } catch {
          // Keep the last dated result and any alert during a connection loss.
        } finally { fetching = false; }
      };
      const timer = setInterval(refresh, 60000);
      document.addEventListener('visibilitychange', refresh);
      stopWatch = () => {
        clearInterval(timer);
        clearTimeout(countdown);
        document.removeEventListener('visibilitychange', refresh);
        stopWatch = () => {};
      };
      return async () => {
        if (!current(token) || busy || checking || countdown) return;
        if (security.password_monitor.status === 'needs_password') return methodPage(monitorTitle, 'check-password');
        if (!['active', 'retry'].includes(security.password_monitor.status)) return;
        // Preserve any previous warning and ignore an older GET finishing
        // during the manual check. The settings screen stays navigable.
        let retry = 0;
        ++revision; checking = true; notice(''); update(true);
        try {
          const next = await postIdentity({action:'check-password-now'});
          if (!current(token)) return;
          if (!next.password_monitor) throw Error(tr('Результат проверки недоступен.', 'Check result unavailable.'));
          retry = 60;
          security = {...security, ...next};
          if (riskReason()) notice(riskReason() + '. ' + tr('Смените пароль.', 'Change your password.'), true);
          else if (next.password_monitor.status === 'active') {
            const watch = next.password_monitor;
            const partial = partialCheck(watch);
            notice(partial ? tr('Часть источников недоступна. Проверьте сведения об источниках.', 'Some checks were unavailable. Review check sources.')
              : watch.xon ? tr('Совпадений нет. Если менеджер паролей предупредил об утечке, смените пароль.', 'No match. Change your password if your password manager reports a breach.')
              : tr('В базе Pwned Passwords совпадений нет. Если менеджер паролей предупредил об утечке, смените пароль.', 'No Pwned Passwords match. Change your password if your password manager reports a leak.'));
          }
        } catch (error) {
          if (!current(token)) return;
          if (error.code === 'PASSWORD_MONITOR_REQUIRED') {
            security.password_monitor = {status:'needs_password'};
            security.protected = false;
          }
          const seconds = Number(error.retryAfter);
          if (error.status === 429 && Number.isFinite(seconds) && seconds > 0) retry = seconds;
          else notice(error.message, true);
        } finally {
          checking = false;
          if (current(token)) { checkNotice = status.textContent; update(false, retry); if (retry) wait(retry); }
        }
      };
    };
    const home = async (initial) => {
      activeTab('security');
      stopWatch();
      const token = ++generation;
      // Keep the previous screen in place during a refresh after a mutation.
      // Back from a read-only page can reuse the current in-dialog snapshot.
      if (!initial) setBusy(true);
      try {
        const snapshot = initial || await request('/api/account/security');
        if (!current(token)) return;
        if (!initial) setBusy(false);
        content.replaceChildren();
        shell.scrollTop = 0;
        title.textContent = tr('Вход и защита', 'Sign-in and security');
        security = snapshot;
        notice('');
        let list;
        const group = heading => {
          list = make('div','identity-list');
          content.append(make('h3','identity-heading',heading), list);
        };
        const row = (name, label, detail, action, style = '', hint = '') => {
          const item = button('', action, 'account-security-row ' + style);
          const text = make('span', 'method-copy');
          text.append(make('strong', '', label));
          if (hint) text.append(make('small', '', hint));
          item.append(icon(name), text, make('span','method-status',detail),make('span','account-security-chevron','›'));
          list.append(item);
          return item;
        };
        if (security.password_auth) {
          const alert = button('', passwordPage, 'identity-summary leaked');
          alert.append(icon('shield'), make('span'));
          const ok = make('div','identity-summary protected');
          ok.append(icon('shield'),tr('Двухфакторная защита включена','Two-factor authentication is on'));
          group(tr('Способы входа','Sign-in methods'));
          const password = row('key', tr('Пароль Такта','Takt password'), tr('Сменить','Change'), passwordPage);
          const hint = make('small');
          const renderRisk = () => {
            const risk = riskReason();
            alert.remove(); ok.remove();
            if (risk) {
              alert.lastChild.textContent = security.password_leaked ? tr('Аккаунт под угрозой  ›','Account at risk  ›')
                : tr('Рекомендуем сменить пароль  ›', 'Consider changing your password  ›');
              content.prepend(alert);
            }
            else if (security.protected) content.prepend(ok);
            password.classList.toggle('leaked', !!risk);
            hint.textContent = risk;
            if (risk) password.querySelector('.method-copy').append(hint);
            else hint.remove();
            password.setAttribute('aria-label',tr('Пароль Такта. Сменить пароль','Takt password. Change password') + (risk ? '. ' + risk : ''));
          };
          renderRisk();
          const on = tr('Вкл.', 'On'), off = tr('Выкл.', 'Off'), linked = tr('Подключён','Connected');
          if (security.google_available || security.google_linked)
            row('google','Google',security.google_linked ? linked : tr('Подключить','Connect'), () => security.google_linked ? methodPage('Google','google-off') : googleLinkPage(),security.google_linked ? 'connected' : '');
          if (security.has_passkey || window.TaktIdentity?.supportsKey(security))
            row('user',tr('Ключ доступа','Passkey'),security.has_passkey ? linked : tr('Добавить','Add'), () => methodPage(tr('Ключ доступа','Passkey'),security.has_passkey ? 'key-off' : 'key-start'));
          group(tr('Дополнительная защита','Extra protection'));
          if (security.password_monitor) {
            const monitor = row('search', monitorTitle, '', () => void checkNow(),
              'password-monitor', monitorHint(security.password_monitor));
            const sources = row('shield', sourceTitle, '', sourcesPage, 'password-source-link');
            const update = (checking = false, remaining = 0) => {
              const watch = security.password_monitor;
              if (!checking) {
                sources.hidden = !watch.xon;
                sources.querySelector('.method-status').textContent = partialCheck(watch) || watch.status === 'retry'
                  ? tr('Частично', 'Partial') : watch.xon?.enabled
                    ? tr('2 базы и словари', '2 databases + lists') : tr('1 база и словари', '1 database + lists');
              }
              monitor.querySelector('small').textContent = monitorHint(watch);
              const unavailable = checking || remaining > 0 || watch.status === 'disabled' || watch.status === 'pending';
              monitor.disabled = unavailable || busy;
              monitor.toggleAttribute('data-unavailable', unavailable);
              monitor.setAttribute('aria-busy', String(checking));
              monitor.querySelector('.account-security-chevron').hidden = unavailable;
              monitor.querySelector('.method-status').textContent = checking ? tr('Проверяем…','Checking…')
                : remaining ? tr(`Через ${remaining} с`, `In ${remaining} s`)
                : ['active', 'retry'].includes(watch.status) ? tr('Проверить сейчас','Check now') : '';
            };
            update();
            const checkNow = watchPassword(token, (checking, remaining, tick) => {
              if (!tick) renderRisk();
              update(checking,remaining);
            });
          }
          const factor = tr('Двухфакторная защита','Two-factor authentication');
          row('shield',factor,security.two_factor ? on : off, () => methodPage(factor,security.two_factor ? 'otp-off' : 'otp-start'));
          row('expand', tr('Код восстановления','Recovery code'), security.recovery_ready ? tr('Создан','Created') : tr('Создать','Create'),recoveryPage);
          if (security.sessions != null) {
            group(tr('Активность','Activity'));
            const devices = row('monitor',tr('Устройства','Devices'),String(security.sessions), () => root.querySelector('[data-settings-dialog] [data-action="sessions"]')?.click());
            devices.querySelector('.method-status').dataset.securitySessionCount = '';
            const alerts = row('bell', tr('Оповещения о входе','Sign-in alerts'),'', () =>
              void perform(() => postIdentity({action:'alerts',enabled:!security.login_alerts}), () => home()), 'alert-toggle');
            alerts.setAttribute('role','switch'); alerts.setAttribute('aria-checked', String(security.login_alerts));
          }
        }
        group(tr('Управление аккаунтом','Account controls'));
        if (security.support_replies === true) row('mail',requestsLabel(),'',()=>feedbackPage(true));
        row('mail', tr('Мои жалобы', 'My reports'), '', () => void reportsPage());
        if (security.admin && document.documentElement.dataset.appShell !== 'native')
          row('shield', tr('Админ-консоль','Admin console'), '', () => window.open('/admin','_blank','noopener'));
        if (security.service_moderator) row('shield',tr('Модерация сервиса', 'Service moderation'), '', () => void reportsPage(true));
        if (security.password_auth) row('trash',tr('Удалить аккаунт', 'Delete account'), '', deletePage, 'danger-action', tr('Действие нельзя отменить', 'This cannot be undone'));
      } catch (error) {
        if (current(token)) {
          setBusy(false);
          security = null;
          notice(error.message, true);
          content.replaceChildren(button(tr('Повторить', 'Retry'), () => void home()));
        }
      }
    };
    dialog.addEventListener('feedbackpage', () => {
      if (busy) return;
      const form = content.querySelector('.support-form');
      if (!form) feedbackPage();
      else if (form.hidden) content.querySelector('.support-switch button')?.click();
    });
    dialog.addEventListener('securityhome', () => { if (!busy) void home(security); });
    return {open: (section, initial) => { owner = Number(user()?.id);
      window.TaktSettingsNav?.(dialog,root.querySelector('[data-settings-dialog]'),user(),tr);
      if (section === 'feedback') security = initial || null;
      openDialog(dialog); return section === 'feedback' ? feedbackPage() : home(initial); }, reset: () => { reset(); if (dialog.open) dialog.close(); }};
  };
})();
