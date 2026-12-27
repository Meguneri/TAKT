(() => {
  'use strict';
  const invoke = window.__TAURI__?.core?.invoke;
  if (typeof invoke !== 'function' || document.documentElement.dataset.appShell !== 'native') return;
  const errors = {
    locked: 'Хранилище закрыто. Проверьте пароль и выбранный аккаунт.',
    missing: 'На этом устройстве нет таких данных. Проверьте аккаунт и приглашение.',
    busy: 'Хранилище уже открыто в другом окне.',
    denied: 'У этого устройства нет доступа к действию.',
    exists: 'Такая запись уже есть. Для входа нажмите «Открыть».',
    passphrase: 'Нужна отдельная фраза длиной от 12 символов.',
    offline: 'Нет связи со службой доставки. Повторите позже.',
    limit: 'Превышен лимит. Файл до 4 МиБ, сообщение до 12 000 символов.',
    expired: 'Приглашение устарело. Создайте новое.',
    conflict: 'Данные изменились. Откройте чат ещё раз и проверьте последнюю запись.',
    unverified: 'Коды не совпали. Сверьте их с собеседником по другому каналу.',
    unavailable: 'Приватные чаты недоступны в этой сборке.',
    storage: 'Не удалось записать изменения. Проверьте свободное место.',
    not_ready: 'Сначала завершите подключение и синхронизацию устройств.',
    protocol: 'Не удалось подтвердить защищённое сообщение. Сверьте состав чата.',
    invalid: 'Не удалось проверить данные. Проверьте файл или приглашение.',
    waiting: 'Ожидаем остальные части сообщения.',
    reopen: 'Нужно заново открыть хранилище.',
  };
  const el = (tag, cls, text) => {
    const item = document.createElement(tag);
    if (cls) item.className = cls;
    if (text != null) item.textContent = text;
    return item;
  };
  const group = (...items) => {
    const node = el('div', 'pr-row');
    node.append(...items.filter(Boolean));
    return node;
  };
  const note = text => el('p', 'pr-note', text);
  const encode = raw => {
    let s = '';
    for (let i = 0; i < raw.length; i += 16384) s += String.fromCharCode(...raw.subarray(i, i + 16384));
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  };
  const randomId = () => encode(crypto.getRandomValues(new Uint8Array(16)));
  const preview = async file => {
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) return null;
    let bitmap;
    try {
      bitmap = await createImageBitmap(file, { resizeWidth: 160, resizeQuality: 'medium' });
      if (!bitmap.height || bitmap.height > 320) return null;
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width; canvas.height = bitmap.height;
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      return blob && blob.size <= 96 * 1024 ? encode(new Uint8Array(await blob.arrayBuffer())) : null;
    } catch { return null; } finally { bitmap?.close(); }
  };
  let lockActive = () => {};
  function mount({ app, privacyDialog, openAppDialog, getUserId, getSessionGeneration, selection }) {
    if (!privacyDialog || privacyDialog.querySelector('[data-private-entry]')) return;
    const launch = el('button', 'privacy-sessions-action', 'Приватные чаты · тест');
    launch.type = 'button';
    launch.dataset.privateEntry = '';
    privacyDialog.querySelector('.privacy-shell').append(launch);
    const dialog = el('dialog', 'private-review');
    dialog.setAttribute('aria-labelledby', 'private-review-title');
    const title = el('h2'); title.id = 'private-review-title';
    const head = el('header', 'pr-head');
    const pane = el('section', 'pr-pane');
    const notice = el('p', 'pr-feedback');
    notice.setAttribute('role', 'status');
    const content = el('section', 'pr-content');
    dialog.append(head, notice, pane);
    app.append(dialog);
    let current, stamp, activeRoom, screen, syncTimer, idleTimer, draftTimer, roomsTimer;
    let syncing = false, version = 0;
    let leaveRoom = null;
    const live = item => item && current === item && String(getUserId()) === item.account && getSessionGeneration() === stamp && dialog.open;
    const call = (ctx, command) => invoke('private_review_command', {request: {account: ctx.account, session: ctx.session, command}});
    const release = ctx => { if (ctx?.session) void call(ctx, {op:'lock'}).catch(() => {}); };
    const close = () => {
      version++;
      clearTimeout(syncTimer); clearTimeout(idleTimer); clearTimeout(draftTimer); clearTimeout(roomsTimer);
      const ctx = current;
      const finalWrite = leaveRoom?.(true);
      leaveRoom = null;
      current = activeRoom = screen = null;
      if (dialog.open) dialog.close();
      pane.replaceChildren(); content.replaceChildren(); head.replaceChildren(); notice.textContent = '';
      if (finalWrite) void finalWrite.then(() => release(ctx), () => release(ctx));
      else release(ctx);
    };
    lockActive = close;
    const show = (text, bad = false) => { notice.textContent = text; notice.classList.toggle('pr-error', bad); };
    const problem = error => {
      if (!current || !dialog.open) return;
      if (['locked','reopen'].includes(error) && current.session) { close(); return; }
      show(errors[error] || 'Действие не завершено. Повторите попытку.', true);
    };
    const command = async (op, args = {}) => {
      const ctx = current;
      if (!live(ctx)) { if (ctx) close(); throw 'locked'; }
      const result = await call(ctx, {op, ...args});
      if (!live(ctx)) {
        if (op === 'unlock') release({account:ctx.account, session:result.session});
        throw 'locked';
      }
      return result;
    };
    const touch = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(close, 295000);
    };
    const button = (text, fn, cls = '') => {
      const b = el('button', cls, text); b.type = 'button';
      b.addEventListener('click', async event => {
        if (b.disabled) return;
        b.disabled = true;
        const ctx = current;
        try { show(''); await fn(event); } catch (error) { if (ctx === current) problem(error); }
        finally { b.disabled = false; }
      });
      return b;
    };
    const field = (caption, type = 'text', value = '') => {
      const wrap = el('label', 'pr-field', caption);
      const input = el(type === 'area' ? 'textarea' : 'input');
      if (type !== 'area') input.type = type;
      input.autocomplete = 'off'; input.spellcheck = false;
      input.setAttribute('autocorrect','off'); input.setAttribute('autocapitalize','off');
      if (type !== 'file') input.value = value;
      wrap.append(input);
      return {wrap, input, read: () => input.value};
    };
    const check = text => {
      const wrap = el('label', 'pr-check');
      const input = el('input'); input.type = 'checkbox';
      wrap.append(input,el('span','',text));
      return {wrap, read:() => input.checked};
    };
    const view = (name, heading, back, ...body) => {
      version++;
      clearTimeout(syncTimer); clearTimeout(draftTimer); clearTimeout(roomsTimer);
      leaveRoom?.(); leaveRoom = null;
      screen = name;
      activeRoom = null;
      show('');
      title.textContent = heading;
      const headingBox = el('div', 'pr-title');
      headingBox.append(el('small', '', 'Такт · тест MLS'), title);
      const exit = button('Закрыть', close, 'pr-quiet');
      exit.setAttribute('aria-label', 'Закрыть и заблокировать');
      head.replaceChildren(...[back && button('Назад', back, 'pr-quiet'), headingBox, exit].filter(Boolean));
      content.replaceChildren(...body.filter(Boolean));
      pane.replaceChildren(content);
      pane.scrollTop = 0;
      dialog.dataset.screen = name;
      title.tabIndex = -1;
      title.focus({preventScroll:true});
    };
    const exportResult = async result => {
      const ctx = current;
      const saved = await window.TaktNativeDownloads.finish(result, () => live(ctx));
      if (live(ctx)) show(saved.status === 'saved' ? 'Сохранено · ' + saved.fileName : 'Сохранение отменено');
    };
    const copy = async value => {
      try { await navigator.clipboard.writeText(value); show('Скопировано. Очистите буфер после передачи.'); }
      catch { show('Выделите текст и скопируйте вручную.'); }
    };
    const confirm = (heading, body, label, go, back) => view('confirm', heading, back, note(body),
      group(button('Отмена', back), button(label, go, 'pr-warn')));
    function unlock(create = false) {
      const secret = field('Отдельная парольная фраза', 'password');
      const again = field('Повторите фразу', 'password');
      const submit = button(create ? 'Создать хранилище' : 'Открыть', async () => {
        if (create && secret.read() !== again.read()) return show('Фразы не совпадают', true);
        const passphrase = secret.read();
        secret.input.value = again.input.value = '';
        const result = await command('unlock', {create,passphrase});
        current.session = result.session;
        await home(result.data);
      }, 'pr-primary');
      (create ? again : secret).input.addEventListener('keydown', e => { if (e.key === 'Enter') submit.click(); });
      view('unlock', 'Приватные чаты', create ? () => unlock() : null,
        note('Тестовый режим без независимого аудита. Используйте только тестовые сообщения и файлы.'),
        create && note('Фраза от 12 символов защищает данные на этом устройстве. Сервер её не восстановит. Не используйте пароль от Такта.'),
        secret.wrap, create && again.wrap, group(submit, !create && button('Первый запуск', () => unlock(true))));
      secret.input.focus();
    }
    const summary = r => r.removed ? 'Доступ отозван' : !r.verified ? 'Нужна сверка' :
      r.waiting ? 'Подключение' : r.pending ? 'В очереди · '+r.pending : 'Сообщений · '+r.count;
    const updateIndex = overview => {
      current.device = overview.device;
      current.personal = overview.rooms.filter(r => r.personal && !r.waiting && !r.removed && r.verified);
      current.roomIds = overview.rooms.filter(r => !r.removed).map(r => r.id);
    };
    // At most one other room per turn, only while visibly unlocked. The
    // native session owns the rotation. Never reset the inactivity lock.
    function watchRooms(labels) {
      const ctx = current, token = version, exclude = activeRoom;
      const here = () => token === version && live(ctx);
      const schedule = ms => {
        if (here() && ctx.roomIds?.some(id => id !== exclude)) roomsTimer = setTimeout(tick, ms);
      };
      async function tick() {
        if (!here()) {
          if (current === ctx && version === token) close();
          return;
        }
        if (document.hidden || syncing || ctx.checking) { schedule(2000); return; }
        ctx.checking = true;
        let wait = labels ? 12000 : 21000;
        try {
          const report = await command('sync_next', exclude ? {excluding:exclude} : {});
          if (!here()) return;
          if (!report) { ctx.roomIds = exclude ? [exclude] : []; return; }
          if (report.inbox_unavailable || report.recipient_unavailable || report.queue_full) {
            wait = ctx.roomIds.length > (exclude ? 2 : 1) ? 12000 : 60000;
          } else if (report.offline) wait = 36000;
          else if (report.more) wait = 2500;
          if (report.applied || report.sent) {
            const next = await command('list');
            if (!here()) return;
            updateIndex(next);
            // Keep scroll position, keyboard focus and the active draft.
            if (labels) for (const row of next.rooms) {
              const label = labels.get(row.id);
              if (label && label.textContent !== summary(row)) label.textContent = summary(row);
            }
          }
        } catch (error) {
          if (here()) problem(error);
          wait = 36000;
        } finally {
          ctx.checking = false;
          schedule(wait);
        }
      }
      schedule(labels ? 1800 : 11000);
    }
    async function home(data) {
      const overview = data || await command('list');
      updateIndex(overview);
      const labels = new Map();
      const rooms = overview.rooms.map(r => {
        const b = button('',() => openRoom(r.id),'pr-tile');
        const label = el('span','',summary(r));
        labels.set(r.id,label);
        b.append(el('strong','',r.title),label);
        return b;
      });
      const archives = overview.archives.map(a => button(a.title + ' · ' + a.count + ' сообщений', () => openArchive(a.id), 'pr-tile'));
      view('home','Приватные чаты',null,
        !rooms.length && note('Создайте отдельный чат или подключитесь по приглашению. В обычных чатах ничего не изменится.'),
        group(button('Новый чат', createRoom, 'pr-primary'),button('Подключиться', connect)),
        ...rooms, el('h3','','История на устройстве'),...archives,
        group(button('Открыть копию', restore),button('Перенести сообщения', migrate)),
        note('Открытый список проверяет чаты по очереди. При закрытии и после пяти минут без действий хранилище блокируется.'));
      watchRooms(labels);
    }
    const goHome = () => home();
    function createRoom() {
      const name = field('Название чата'), alias = field('Имя этого устройства');
      const own = check('Только мои устройства. Разрешить передачу черновиков между ними.');
      view('create','Новый чат',goHome,name.wrap,alias.wrap,own.wrap,
        note('Каждое устройство подключается отдельно. Добавлять и отзывать их может создатель чата.'),
        button('Создать',async () => openRoom(await command('create',{title:name.read().trim(),alias:alias.read().trim(),personal:own.read()})),'pr-primary'));
    }
    function share(data) {
      const packet = field('Пакет для передачи', 'area', data.packet);
      packet.input.readOnly = true;
      return [packet.wrap,button('Копировать пакет',()=>copy(data.packet)),
        note('Код сверки сообщите отдельно, например голосом. Не отправляйте его вместе с пакетом.'),
        el('code','pr-code',data.comparison)];
    }
    function connect() {
      const own = check('Подключаю своё устройство к группе моих устройств');
      view('connect','Подключиться',goHome,note('Создайте одноразовый запрос. Он действует 24 часа.'),own.wrap,
        button('Создать запрос',async () => {
          const personal = own.read();
          const request = await command('offer',{personal});
          view('offer','Запрос устройства',goHome,...share(request),
            group(button('Получен ответ',()=>join(personal),'pr-primary'),button('Отозвать запрос',async()=>{await command('cancel_offer',{packet:request.packet});connect();})));
        },'pr-primary'),button('Уже есть ответ',()=>join(own.read())));
    }
    function join(personal) {
      const packet = field('Ответ создателя', 'area'), code = field('Код, полученный отдельно');
      view('join','Проверить ответ',connect,packet.wrap,code.wrap,
        note(personal ? 'Подтвердите привязку собственного устройства.' : 'Прежние сообщения останутся у прежних участников.'),
        button('Проверить и подключиться',async()=>openRoom(await command('join',{packet:packet.read().trim(),code:code.read(),personal})),'pr-primary'));
    }
    function invite(room) {
      const packet = field('Запрос устройства','area'), code = field('Код, полученный отдельно'), alias = field('Имя устройства');
      const back = () => devices(room);
      view('invite','Добавить устройство',back,
        note(room.personal ? 'Подключайте только своё устройство. Ему можно будет передавать черновики.' : 'Получите запрос собеседника и сверьте код лично или голосом.'),
        alias.wrap,packet.wrap,code.wrap,button('Подтвердить',async()=>{
          const reply = await command('invite',{room:room.id,packet:packet.read().trim(),code:code.read(),alias:alias.read().trim()});
          view('accept','Ответ устройству',()=>openRoom(room.id),...share(reply),button('К чату',()=>openRoom(room.id),'pr-primary'));
        },'pr-primary'));
    }
    function devices(room) {
      const back=()=>openRoom(room.id), reload=async()=>devices(await command('view',{room:room.id}));
      const me=current.device, owner=me===room.owner;
      const rows=room.members.map(m=>{
        const card=el('div','pr-device');
        card.append(el('strong','',m.label+(m.key===me?' · это устройство':'')+(m.key===room.owner?' · создатель':'')),
          note('С '+new Date(m.since*1000).toLocaleDateString('ru-RU')+' · '+m.key.slice(0,12)));
        if (m.retry) card.append(button('Повторить доставку состава',()=>confirm('Повторить доставку состава',
          'Для устройства «'+m.label+'» повторно отправятся только недавние служебные пакеты. Сообщения и файлы не пересылаются. После смены ключей сверьте код чата.',
          'Повторить',async()=>{await command('redeliver_membership',{room:room.id,device:m.key});await back();},reload)));
        if (owner && m.key!==me) card.append(button('Отозвать',()=>revoke(m.key,m.label),'pr-warn'));
        return card;
      });
      const revoke=(device,label)=>confirm('Отозвать доступ','После смены ключей '+label+' не получит новые сообщения. Старая переписка на том устройстве сохранится.',
        'Отозвать',async()=>{await command('revoke',{room:room.id,device});await back();},reload);
      const checkCode=field('Код с другого устройства');
      const notices=room.notices.slice(-12).reverse().map(n=>note(new Date(n.time*1000).toLocaleString('ru-RU')+' · '+({
        boundary:'Начало отдельной переписки',added:'Устройство добавлено',removed:'Доступ отозван',revoked:'Это устройство отозвано',
        membership_retry:'Состав отправлен повторно',
        check_epoch:'Ключи изменены',rotated:'Ключи обновлены',invited:'Приглашение отправлено',verified:'Код сверен',roster:'Состав подтверждён',
      }[n.code]||'Состав изменён')+(n.device?' · '+n.device.slice(0,8):'')));
      view('devices','Устройства',back,
        ...rows,room.personal&&note('Группа личных устройств. Передавайте черновики только своим устройствам.'),
        room.comparison&&el('h3','','Код чата · эпоха '+room.epoch),room.comparison&&el('code','pr-code',room.comparison),
        !room.verified&&!room.removed&&!room.waiting&&checkCode.wrap,
        !room.verified&&!room.removed&&!room.waiting&&button('Сверить код',async()=>{await command('verify',{room:room.id,code:checkCode.read()});await back();},'pr-primary'),
        owner&&!room.waiting&&button('Добавить устройство',()=>invite(room),'pr-primary'),
        owner&&room.ready&&button('Обновить ключи',()=>confirm('Обновить ключи','Остальным участникам понадобится новый код чата.',
          'Обновить',async()=>{await command('rotate',{room:room.id});await back();},reload)),
        ...(room.invitation?[...share(room.invitation),button('Отменить приглашение',()=>revoke(room.invited,'Приглашённое устройство'),'pr-warn')]:[]),
        el('h3','','Изменения'),...notices);
    }

    function backup(room) {
      const pass = field('Новая фраза архива','password'),again = field('Повторите фразу','password');
      const include = check('Включить полностью полученные вложения');
      view('backup','Копия истории',()=>openRoom(room.id),
        note('Архив содержит тексты и выбранные файлы. Для доступа к новым сообщениям нужно заново подключить устройство. Фразу храните отдельно.'),
        pass.wrap,again.wrap,include.wrap,button('Сохранить копию',async()=>{
          if (pass.read()!==again.read()) return show('Фразы не совпадают',true);
          const passphrase=pass.read();
          pass.input.value=again.input.value='';
          await exportResult(await command('backup',{room:room.id,passphrase,include_files:include.read()}));
        },'pr-primary'));
    }
    function restore() {
      const file = field('Архив Такта','file'), pass = field('Фраза архива','password');
      file.input.accept='.taktbackup';
      view('restore','Открыть копию',goHome,file.wrap,pass.wrap,
        note('История появится на этом устройстве только для чтения. Текущие чаты и ключи сохранятся.'),
        button('Открыть архив',async()=>{
          const f=file.input.files[0];
          if (!f||f.size>64*1024*1024) return show('Выберите архив до 64 МиБ',true);
          const passphrase=pass.read();
          pass.input.value='';
          const data=encode(new Uint8Array(await f.arrayBuffer()));
          await openArchive(await command('restore',{data,passphrase}));
        },'pr-primary'));
    }
    function migrate() {
      const title=field('Название архива');
      const rows=selection().slice(-300);
      const choices=rows.map(row=>check(row.name+' · '+row.text.slice(0,125)));
      const agree=check('Сохранить выбранные сообщения в зашифрованном архиве на этом устройстве');
      view('migrate','Перенести сообщения',goHome,
        note('Показаны до 300 последних загруженных текстов открытого чата. Копии в обычном чате останутся на сервере.'),
        !rows.length&&note('Сначала откройте обычный чат, из которого хотите перенести историю.'),
        ...(rows.length?[title.wrap,...choices.map(c=>c.wrap),agree.wrap,button('Сохранить на устройстве',async()=>{
          const chosen=rows.filter((_,i)=>choices[i].read());
          if (!agree.read()||!chosen.length) return show('Выберите сообщения и подтвердите перенос',true);
          await openArchive(await command('import',{title:title.read(),rows:chosen,consent:true}));
        },'pr-primary')]:[]));
    }
    async function openArchive(id) {
      const archive=await command('archive',{id});
      const rows=el('section','pr-archive');
      const search=field('Поиск на устройстве','search');
      const render=()=>{
        const needle=search.read().toLowerCase();
        rows.replaceChildren(...archive.rows.filter(r=>r.text.toLowerCase().includes(needle)).map(r=>{
          const row=el('article','pr-tile');
          row.append(el('strong','',r.name),note(new Date(r.time*1000).toLocaleString('ru-RU')),el('p','',r.text));
          if (r.file) row.append(button('Сохранить '+r.file,async()=>exportResult(await command('archive_file',{id,index:r.index}))));
          return row;
        }));
      };
      search.input.addEventListener('input',render);
      render();
      view('archive',archive.summary.title,goHome,note(archive.summary.source==='ordinary'?'Копия из обычного чата · только чтение':'Восстановленная история · только чтение'),
        search.wrap,rows,button('Удалить этот архив',()=>confirm('Удалить архив','Локальная копия будет удалена. Исходные сообщения сохранятся.',
          'Удалить',async()=>{await command('delete_archive',{id});await home();},()=>openArchive(id)),'pr-warn'));
    }

    async function openRoom(id) {
      let room=await command('view',{room:id});
      const me=current.device;
      const thread=el('div','pr-thread'), toolbar=el('div','pr-controls'), footer=el('div','pr-compose');
      const status=el('span','pr-note');
      const search=field('Поиск','search');
      search.input.placeholder='Найти на устройстве';
      search.input.setAttribute('aria-label','Поиск на устройстве');
      search.wrap.firstChild.remove();
      search.wrap.hidden=true;
      const searchButton=button('Поиск',()=>{
        search.wrap.hidden=!search.wrap.hidden;
        if(search.wrap.hidden){search.input.value='';list();}
        else search.input.focus();
      },'pr-quiet');
      const selected=el('div','pr-selection');
      const body=field('Сообщение','area'), attach=field('Файл','file');
      body.input.rows=1; body.input.placeholder='Сообщение…'; body.input.setAttribute('aria-label','Сообщение');
      body.wrap.firstChild.remove(); body.input.value=room.draft;
      attach.input.hidden=true;
      let draftSerial=room.serial,saved=room.draft,reply=null,edit=null,menu=null,queue=Promise.resolve();
      const here=()=>screen==='room'&&activeRoom===id&&token===version;
      const draft=()=>{
        clearTimeout(draftTimer);
        if (edit||!room.ready||saved===body.read()) return queue;
        const text=body.read();
        queue=queue.catch(()=>{}).then(async()=>{
          if (!here()||saved===text) return;
          draftSerial=await command('draft',{room:id,text,base:draftSerial});
          saved=text;
        });
        return queue;
      };
      const away=fn=>async()=>{await draft();if(here())await fn();};
      const attachButton=button('Файл',()=>attach.input.click(),'pr-quiet');
      const sendButton=button('Отправить',send,'pr-primary');
      const compose=group(attachButton,attach.input,body.wrap,sendButton);
      const syncButton=button('Обновить',()=>poll(true),'pr-quiet');
      toolbar.append(button('Устройства',away(()=>devices(room)),'pr-quiet'),button('Архив',away(()=>backup(room)),'pr-quiet'),searchButton,syncButton,status);
      if (!room.personal) {
        for (const r of current.personal) {
          toolbar.append(button('Черновик → '+r.title,away(()=>confirm('Передать черновик', 'Этот текст увидят все устройства группы «'+r.title+'».',
            'Передать',async()=>{
              await command('share_draft',{source:id,link:r.id,consent:true});
              await command('sync',{room:r.id});
              await openRoom(id);
            },()=>openRoom(id))),'pr-quiet'));
        }
      }
      view('room',room.title,away(goHome),toolbar,search.wrap,thread,footer);
      const token=version;
      activeRoom=id;
      const clear=()=>{
        if (edit) body.input.value=saved;
        edit=reply=null;
        selected.replaceChildren();
        attach.input.value='';
        attachButton.disabled=false;
        attachButton.textContent='Файл';
        sendButton.textContent='Отправить';
      };
      const select=(m,editing=false)=>{
        clear();
        if (editing) {
          edit=m.id; body.input.value=m.text; attachButton.disabled=true;sendButton.textContent='Сохранить';
        } else reply=m.id;
        selected.replaceChildren(el('span','',(editing?'Правка · ':'Ответ · ')+(m.text||m.file?.name||'').slice(0,80)),button('Отмена',clear,'pr-quiet'));
        menu?.remove(); menu=null;
        body.input.focus();
      };
      const act=async action=>{
        menu?.remove();menu=null;
        await command('act',{room:id,id:randomId(),action});
        if (!here()) return;
        await refresh();
        void poll(true);
      };
      async function send() {
        if (!here()||!room.ready) return;
        const text=body.read(), chosen=attach.input.files?.[0];
        if (!text.trim()&&!chosen&&!edit) return;
        if (chosen?.size>4*1024*1024) return show(errors.limit,true);
        const ctx=current;
        body.input.disabled=true;
        try{
          await draft();
          const file=chosen?{name:chosen.name,data:encode(new Uint8Array(await chosen.arrayBuffer())),preview:await preview(chosen)}:null;
          if (!here()||ctx!==current) return;
          const action=edit?{type:'edit',target:edit,text}:{type:'post',text,reply,file};
          await command('act',{room:id,id:randomId(),action});
          if (!here()) return;
          if (!edit) { saved=''; body.input.value='';draftSerial++; }
          clear();
          await refresh(true);
          void poll(true);
        }finally{
          body.input.disabled=false;
          if (here()) body.input.focus({preventScroll:true});
        }
      }
      const list=()=>{
        const openMenu=menu?.dataset.forMessage;
        let reopen;
        const bottom=thread.scrollHeight-thread.scrollTop-thread.clientHeight<48;
        const needle=search.read().trim().toLocaleLowerCase();
        const members=new Map(room.members.map(m=>[m.key,m.label]));
        const lookup=new Map(room.messages.map(m=>[m.id,m]));
        const nodes=[note('Здесь начинается отдельная переписка')];
        const byId=new Map();
        let prior;
        for (const m of room.messages) {
          if (needle&&![m.text,m.file?.name].some(v=>v?.toLocaleLowerCase().includes(needle))) continue;
          const own=m.author===me;
          const row=el('article','pr-message'+(own?' pr-mine':''));
          byId.set(m.id,row);
          const name=members.get(m.author)||'Участник';
          const bubble=el('div','pr-bubble');
          const initials=name.split(/\s+/u).map(word=>Array.from(word).find(char=>/[\p{L}\p{N}]/u.test(char))).filter(Boolean).slice(0,2).join('');
          const avatar=el('span','pr-avatar',prior===m.author?'':initials.toUpperCase()||'•');
          avatar.title=name;
          if (prior!==m.author && members.size>2) bubble.append(el('strong','pr-author',name));
          prior=m.author;
          if (m.reply) {
            const quoted=lookup.get(m.reply);
            const quote=button(quoted&&!quoted.deleted?(quoted.text||quoted.file?.name||'Файл').slice(0,85):'Исходное сообщение недоступно',
              ()=>byId.get(m.reply)?.scrollIntoView({block:'nearest'}),'pr-quote');
            bubble.append(quote);
          }
          if (m.text||m.deleted) bubble.append(el('p','pr-text',m.deleted?'Сообщение удалено':m.text));
          if (m.file) {
            if (m.file.preview) bubble.append(button('Показать миниатюру',async e=>{
              const b=e.currentTarget;
              const data=await command('file',{room:id,id:m.id,preview:true});
              if (!here()) return;
              const image=el('img','pr-thumb');
              image.alt='Миниатюра файла'; image.width=160;
              image.src='data:image/png;base64,'+data.data.replace(/-/g,'+').replace(/_/g,'/');
              b.replaceWith(image);
            },'pr-quiet'));
            if (m.file.ready) bubble.append(button('↓ '+m.file.name,()=>confirm('Сохранить файл','Копия «'+m.file.name+'» будет доступна вне защищённого хранилища.',
              'Сохранить',async()=>{const result=await command('file',{room:id,id:m.id,preview:false});await openRoom(id);await exportResult(result);},()=>openRoom(id))));
            else bubble.append(note(m.file.name+' · '+Math.round(100*m.file.received/m.file.total)+'%'));
          }
          const time=new Date(m.time*1000).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'});
          const receipts=Object.values(m.receipts);
          const marker=own?(m.queued?' · в очереди':receipts.some(Boolean)?' · прочитано':receipts.length?' · доставлено':' · отправлено'):'';
          const footer=el('div','pr-meta');
          if (Object.keys(m.reactions).length) footer.append(el('span','pr-reactions',Object.values(m.reactions).join(' ')));
          footer.append(el('span','',(m.edited?'изм. · ':'')+time+marker));
          if (room.ready&&!m.deleted) {
            const actions=button('•••',()=>{
              const old=menu;
              menu?.remove();menu=null;
              if (old?.dataset.forMessage===m.id) return;
              menu=el('div','pr-actions');menu.dataset.forMessage=m.id;
              const strip=group(...['❤️','👍','😂','🔥'].map(emoji=>button(emoji,()=>act({type:'react',target:m.id,emoji:m.reactions[me]===emoji?null:emoji}))));
              menu.append(strip,group(button('Ответить',()=>select(m)),m.text&&button('Копировать',()=>copy(m.text)),
                own&&button('Изменить',async()=>{await draft();select(m,true);}),
                !own&&!m.receipts[me]&&button('Прочитано',()=>act({type:'read',target:m.id})),
                own&&button('Удалить',away(()=>confirm('Удалить сообщение','Отправить удаление всем участникам чата?',
                'Удалить',async()=>{await command('act',{room:id,id:randomId(),action:{type:'delete',target:m.id}});await openRoom(id);},()=>openRoom(id))),'pr-warn')));
              bubble.append(menu);
              menu.scrollIntoView({block:'nearest'});
            },'pr-options');
            actions.setAttribute('aria-label','Действия с сообщением');
            if(openMenu===m.id) reopen=actions;
            footer.append(actions);
          }
          bubble.append(footer);row.append(avatar,bubble);nodes.push(row);
        }
        menu=null;
        thread.replaceChildren(...nodes);
        if(reopen) reopen.click();
        if (bottom&&!needle) thread.scrollTop=thread.scrollHeight;
      };
      const render=()=>{
        status.textContent=room.removed?'Доступ отозван':room.waiting?'Подключение':!room.verified?'Сверьте устройства':room.pending?'В очереди · '+room.pending:'';
        for(const card of footer.querySelectorAll('.pr-shared-draft'))card.remove();
        if (room.ready) {
          if (!footer.contains(compose))footer.replaceChildren(selected,compose);
        } else footer.replaceChildren(note(room.removed?'Новые сообщения недоступны.':room.waiting?'Дождитесь подтверждения подключения.':
          !room.verified?'Состав изменился. Сверьте код в разделе «Устройства».':'Добавьте второе устройство в разделе «Устройства».'));
        if (room.personal) for (const draft of Object.values(room.linked||{})) {
          if (draft.text) footer.prepend(button('Черновик · '+draft.text.slice(0,72),()=>copy(draft.text),'pr-shared-draft'));
        }
        list();
      };
      let generation=0;
      async function refresh(scroll=false){
        const request=++generation;
        const updated=await command('view',{room:id});
        if (!here()||request!==generation) return;
        const changed=JSON.stringify(room)!==JSON.stringify(updated);
        room=updated;
        if (changed) render();
        if (scroll) thread.scrollTop=thread.scrollHeight;
      }
      let nextPoll=false;
      async function poll(force=false){
        if (!here()||room.removed) return;
        if (syncing) {nextPoll=true;clearTimeout(syncTimer);syncTimer=setTimeout(()=>poll(true),750);return;}
        clearTimeout(syncTimer);
        syncing=true;
        let ms=6000;
        try{
          const report=await command('sync',{room:id});
          if (!here()) return;
          if (report.applied||report.sent||force) await refresh();
          if (!here()) return;
          if (report.inbox_unavailable) {status.textContent='Адрес чата недоступен. История осталась на устройстве.';ms=60000;}
          else if (report.recipient_unavailable) {status.textContent='Одно из устройств недоступно. Сообщения остаются в очереди.';ms=60000;}
          else if (report.queue_full) {status.textContent='Очередь получателя заполнена. Повторим позже.';ms=60000;}
          else if (report.offline) {status.textContent='Нет связи · повторим позже';ms=20000;}
          else if (report.deferred) {status.textContent='Часть данных ожидает проверки. Если это не проходит, попросите владельца повторить доставку состава в «Устройствах».';ms=12000;}
          else if (report.more) ms=550;
        }catch(e){if(here()) problem(e);ms=20000;}
        finally{
          syncing=false;
          if (here()&&!room.removed) {
            clearTimeout(syncTimer);
            syncTimer=setTimeout(()=>poll(),nextPoll?500:ms);
          }
          nextPoll=false;
        }
      }
      body.input.addEventListener('input',()=>{
        if (edit) return;
        clearTimeout(draftTimer);
        draftTimer=setTimeout(()=>void draft().catch(problem),350);
      });
      body.input.addEventListener('keydown',e=>{
        if (!e.isComposing&&e.key==='Enter'&&!e.shiftKey&&matchMedia('(pointer:fine)').matches) {e.preventDefault();sendButton.click();}
      });
      attach.input.addEventListener('change',()=>{attachButton.textContent=attach.input.files[0]?.name.slice(0,16)||'Файл';});
      search.input.addEventListener('input',list);
      leaveRoom=closing=>{
        clearTimeout(draftTimer);clearTimeout(syncTimer);
        const ctx=current, text=body.read();
        if (!closing || !ctx?.session || !room.ready || edit || body.input.disabled || !live(ctx)) return;
        // Flush the last keystroke for this session only, then close the native
        // vault. A late completion cannot render into the next account.
        return queue.catch(()=>{}).then(()=>text===saved?null:call(ctx,{op:'draft',room:id,text,base:draftSerial}));
      };
      render();
      thread.scrollTop=thread.scrollHeight;
      void poll(true);
      watchRooms();
    }
    // An Android file picker can temporarily hide the WebView. A bounded
    // handoff keeps the file input usable without leaving a visible chat.
    let picker=false, pickerTimer;
    const endPicker=()=>{picker=false;clearTimeout(pickerTimer);};
    dialog.addEventListener('click',e=>{
      if(e.target.matches('input[type=file]')) {
        picker=true;
        clearTimeout(pickerTimer);
        pickerTimer=setTimeout(()=>{endPicker();if(document.hidden)close();},45000);
      }
    },true);
    dialog.addEventListener('change',endPicker,true);
    dialog.addEventListener('cancel',e=>{if(e.target!==dialog)endPicker();},true);
    dialog.addEventListener('close',()=>{if(!dialog.open&&current) close();});
    dialog.addEventListener('cancel',e=>{if(e.target===dialog)close();});
    for (const name of ['keydown','click','input','paste','submit']) {
      dialog.addEventListener(name,e=>{e.stopPropagation();touch();});
    }
    window.addEventListener('pagehide',close);
    document.addEventListener('visibilitychange',()=>{
      dialog.classList.toggle('pr-obscured',document.hidden);
      if(!document.hidden)endPicker();
      else if(current&&!picker)close();
    });
    launch.addEventListener('click',()=>{
      const account=String(getUserId()||'');
      if (!account||current) return;
      current={account,session:''};
      stamp=getSessionGeneration();
      openAppDialog(dialog);
      touch();
      unlock();
    });
  }
  window.TaktPrivateReview=Object.freeze({mount,lock:()=>lockActive()});
})();
