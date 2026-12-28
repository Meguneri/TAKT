(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const list = $('#list'), filter = $('#filters'), notice = $('#notice'), updates = $('#updates');
  let english = false;
  try { english = localStorage.getItem('takt.locale') === 'en'; } catch {}
  const tr = (ru,en) => english ? en : ru;
  if (english) {
    document.documentElement.lang = 'en';
    document.title = 'Admin console · Takt';
    const labels = {'header span':'Admin console','#refresh':'Refresh','[data-tab=overview]':'Overview',
      '[data-tab=queue]':'Requests','[data-tab=registrations]':'Registrations','[data-tab=log]':'Log',
      'h1':'Requests','#previous':'Back','#next':'Next'};
    for (const [selector,text] of Object.entries(labels)) $(selector).textContent = text;
    $('nav').setAttribute('aria-label','Sections');
    $('#kind').setAttribute('aria-label','Category'); $('#status').setAttribute('aria-label','Status');
    const categories = {kind:['All categories','Messages','Accounts','Other complaints','Bugs'],
      status:['All statuses','New','In progress','Closed']};
    for (const [key,options] of Object.entries(categories)) options.forEach((text,i)=>$('#'+key).options[i].text=text);
  }
  const names = english ? {message:'Message',account:'Account',complaint:'Complaint',bug:'Bug',support:'Request'}
    : {message:'Сообщение', account:'Аккаунт', complaint:'Жалоба', bug:'Ошибка', support:'Обращение'};
  const actions = english ? {open:'New',in_progress:'In progress',done:'Closed',submitted:'Submitted',
    dismiss:'Dismissed',remove_message:'Message removed'} : {open:'Новая', in_progress:'В работе', done:'Закрыта', submitted:'Создана',
    dismiss:'Отклонена', remove_message:'Сообщение удалено'};
  const reason = {spam:'Спам', scam:'Мошенничество', harassment:'Травля', other:'Другое'};
  let tab = 'queue', offset = 0, revision = 0, csrf, timer, newest, locked = false;
  const node = (tag, text, cls) => {
    const elem = document.createElement(tag);
    if (text) elem.textContent = text;
    if (cls) elem.className = cls;
    return elem;
  };
  const button = (label, fn, cls) => {
    const elem = node('button',label,cls); elem.type = 'button';
    elem.addEventListener('click',fn);
    return elem;
  };
  const date = time => new Date(time).toLocaleString(tr('ru-RU','en-US'));
  const denied = tr('Доступ закрыт. Войдите в Такт и обновите страницу.','Access denied. Sign in to Takt and refresh this page.');
  const alert = (message, error = false) => {
    notice.textContent = message; notice.classList.toggle('error', error);
  };
  const lock = () => {
    locked = true; revision++; csrf = '';
    clearInterval(timer);
    list.replaceChildren(); updates.textContent = '';
    $('footer').hidden = true;
    document.querySelectorAll('button,select').forEach(elem=>{elem.disabled=true;});
    alert(denied,true);
  };
  const api = async (path, body, method='PATCH') => {
    const response = await fetch(path,{credentials:'same-origin', mode:'same-origin', cache:'no-store',
      ...(body ? {method, headers:{'Content-Type':'application/json','X-CSRF-Token':csrf}, body:JSON.stringify(body)}
        : csrf ? {headers:{'X-CSRF-Token':csrf}} : {})});
    if (response.status===401 || response.status===403) lock();
    const data = await response.json().catch(()=>null);
    if (locked) throw new Error(denied);
    if (!response.ok || !data) throw Object.assign(new Error(data?.error || tr('Не удалось загрузить данные','Could not load data')),{status:response.status});
    return data;
  };
  const reference = (source,id) => names[source] + ' №' + id;
  const log = (item, compact = false) => {
    const card = node(compact ? 'section' : 'article', '', compact ? 'history' : '');
    const line = node('div','','line');
    if (!compact) line.append(node('strong',reference(item.source,item.case_id)));
    line.append(node('span',actions[item.action]),node('small',item.actor ? '@'+item.actor : '—'),node('time',date(item.created_at)));
    card.append(line,node('p',item.note));
    return card;
  };
  const method = item => item.method==='google'?'Google':'Пароль';
  const origin = item => 'Источник · '+(item.source==='unknown'?'неизвестен':item.source)+'   Страна · '+(item.country || 'не определена');
  const registration = item => {
    const card = node('article'), line = node('div','','line');
    line.append(node('strong','@'+item.username),node('span',method(item),'badge'),
      node('time',date(item.created_at)));
    card.append(line,node('p',origin(item),'muted'));
    return card;
  };
  const registrationNotice = (fresh, more) => {
    updates.replaceChildren(node('strong','Новых регистраций · '+fresh.length+(more?'+':'')));
    // Keep the notice short on mobile while making the full list one click away.
    for (const item of fresh.slice(0,3)) {
      updates.append('\n@'+item.username+' · '+method(item)+' · '+date(item.created_at),
        node('small','\n'+origin(item),'muted'));
    }
    if (fresh.length>3) updates.append('\n',button('Все регистрации',()=>$('[data-tab="registrations"]').click()));
  };
  const number = value => value.toLocaleString('ru-RU');
  const overview = data => {
    const {users,queue,daily} = data;
    const grid = node('div','','metrics');
    const metric = (label,value,hint,cls='') => {
      const item = node('div','','metric '+cls);
      item.append(node('span',label),node('strong',number(value)),node('small',hint));
      grid.append(item);
    };
    metric('Сейчас онлайн',users.online,'Из '+number(users.total)+' аккаунтов','live');
    const share = n => users.total ? (n/users.total).toLocaleString('ru-RU',{style:'percent',maximumFractionDigits:1})+' аккаунтов' : 'Нет аккаунтов';
    metric('Активны за 24 ч',users.active_24h,share(users.active_24h));
    metric('Активны за 7 дней',users.active_7d,share(users.active_7d));
    metric('Активны за 30 дней',users.active_30d,share(users.active_30d));
    const chart = node('section','','trend'), table=node('table');
    const title=node('caption','За последние 7 дней');
    const head=table.createTHead().insertRow();
    for (const label of ['День','Регистрации','Сообщения']) head.append(node('th',label));
    const max = key => Math.max(1,...daily.map(d=>d[key]));
    const peaks={registrations:max('registrations'),messages:max('messages')};
    const body = table.createTBody();
    for (const day of daily) {
      const row = body.insertRow();
      const label = new Date(day.date+'T00:00:00Z').toLocaleDateString('ru-RU',{timeZone:'UTC',day:'numeric',month:'short'});
      const dateCell=node('th',label); dateCell.scope='row';row.append(dateCell);
      for (const key of ['registrations','messages']) {
        const meter=node('progress','',key);
        meter.max=peaks[key];meter.value=day[key];meter.setAttribute('aria-hidden','true');
        const cell=row.insertCell(), line=node('div','','trend-count');
        line.append(meter,number(day[key]));cell.append(line);
      }
    }
    table.prepend(title);
    chart.append(table,node('small','Дни по UTC. Сегодняшние данные ещё пополняются.'));
    const side=node('section','','overview-side');
    const link=(label,count,target,status='')=>{
      const btn=button('',()=>{
        if (target==='queue') { $('#kind').value='';$('#status').value=status; }
        $('[data-tab="'+target+'"]').click();
      });
      btn.append(node('span',label),node('strong',number(count)),node('span','›','chevron'));
      return btn;
    };
    const sent=node('div','','sent');
    sent.append(node('span','Сообщения'),node('strong',number(data.messages_24h)));
    side.append(node('h2','За 24 часа'),sent,link('Регистрации',data.registrations_24h,'registrations'),
      node('h2','Обращения'),link('Новые',queue.open,'queue','open'),link('В работе',queue.in_progress,'queue','in_progress'));
    const panels=node('div','','insights');panels.append(chart,side);
    const info=node('details','','metric-info');
    info.append(node('summary','Как считаем активность'),
      node('p','Онлайн — есть подтверждение присутствия за последние 45 секунд. Активные пользователи — аккаунты с отметкой активности за выбранный период. Каждый аккаунт учитывается один раз, даже с нескольких устройств.'),
      node('p','Учитываются существующие аккаунты и сохранённые сообщения людей. Системные сообщения, публикации лент и боты исключены.'));
    list.replaceChildren(grid,panels,node('small','Обновлено '+date(data.as_of)),info);
    $('footer').hidden=true;
  };
  const evidence = message => {
    const quote=node('blockquote','','evidence');
    const label={edited:'Сообщение изменено',deleted:'Сообщение удалено',unavailable:'Оригинал недоступен'}[message.status];
    if (label) quote.append(node('small',label+' · Сохранённый фрагмент'));
    const media=message.media;
    if (media) {
      const kind=media.kind==='gif'?'GIF':'Стикер';
      const box=node('div','','reported-media');
      if (media.provider==='takt' && /^\/api\/packs\/hots\/stickers-[a-z0-9-]+\.svg#[a-z0-9_-]+$/.test(media.url)) {
        const img=node('img');
        img.alt='';img.width=112;img.height=112;img.loading='lazy';
        img.addEventListener('error',()=>{img.remove();box.append(node('small','Не удалось загрузить стикер'));});
        img.src=media.url; box.append(img);
      }
      box.append(node('span',[kind,media.title].filter(Boolean).join(' · ')));
      quote.append(box);
    }
    if (message.body) quote.append(node('div',message.body));
    for (const file of message.attachments || []) {
      quote.append(node('div',[file.name,file.mime_type,number(file.size)+' Б'].filter(Boolean).join(' · '),'reported-file'));
    }
    if (!media && !message.body && !message.attachments?.length) quote.append(node('p','Нет сохранённого содержимого'));
    return quote;
  };
  const replyEditor = (item,privateTools) => {
    const panel = node('section','','support-editor');
    const draft = node('div','','support-reply-draft'), field = node('textarea');
    const label = node('label',tr('Ответ для @','Reply to @')+item.reporter);
    field.name = 'reply'; field.rows = 4; field.autocomplete = 'off';
    field.id = 'reply-'+item.id; label.htmlFor = field.id;
    const hint = node('p',tr('Автор увидит этот текст. После отправки обращение закроется, изменить ответ будет нельзя.',
      'The author will see this text. Sending closes the request. Replies cannot be edited.'),'muted');
    hint.id = field.id+'-hint'; field.setAttribute('aria-describedby',hint.id);
    const count = node('small','0 / 1500');
    const problem = node('p','','support-reply-error'); problem.setAttribute('role','alert');
    const tools = node('div','','line');
    let sending = false;
    const ready = () => !locked && !sending && !document.hidden && !list.hidden && panel.isConnected && !list.hasAttribute('aria-busy');
    const write = button(tr('Ответить автору','Reply to author'),()=>{
      if (!ready()) return;
      const note = privateTools.querySelector('textarea'), status = privateTools.querySelector('select');
      if (note.value.trim() || status.value !== item.status) {
        alert(tr('Сначала сохраните заметку или статус','Save the note or status first'),true);
        (note.value.trim() ? note : status).focus(); return;
      }
      alert(''); privateTools.hidden = write.hidden = true; draft.hidden = false;
      field.focus();
    });
    const cancel = button(tr('Отмена','Cancel'),()=>{
      if (!ready() || draft.hidden) return;
      if (field.value.trim() && !confirm(tr('Удалить черновик ответа?','Discard this draft reply?'))) return;
      field.value = ''; validate(); draft.hidden = true;
      privateTools.hidden = write.hidden = false; write.focus();
    });
    const send = button(tr('Отправить ответ и закрыть','Send reply and close'),async()=>{
      if (!ready() || draft.hidden || !validate()) return;
      const reply = field.value.trim();
      if (!confirm(tr('Отправить окончательный ответ для @','Send the final reply to @')+item.reporter+
        tr(' и закрыть обращение №',' and close request #')+item.id+'?')) return;
      if (!ready()) return;
      const view = revision;
      sending = field.readOnly = send.disabled = cancel.disabled = true;
      try {
        // Older servers ignore unknown PATCH fields and could close a ticket silently.
        const result = await api('/api/admin/queue/support/'+item.id+'/reply',
          {previous:item.status,status:'done',reply},'POST');
        if (result.ok !== true || result.reply_sent !== true) throw new Error();
        if (view === revision && panel.isConnected && !locked) await load(tr('Ответ отправлен','Reply sent'));
      } catch (error) {
        if (locked || !panel.isConnected || view !== revision) return;
        if (error.status === 400 || error.status === 429) {
          sending = field.readOnly = cancel.disabled = false;
          validate();
          problem.textContent = english ? (error.status === 429
            ? 'Too many requests. Try again later.' : 'Check your reply before sending it again.') : error.message;
        } else if (error.status === 404 || error.status === 405) {
          problem.textContent = tr('Ответы для этого обращения недоступны. Скопируйте текст перед обновлением страницы.',
            'Replies are unavailable for this request. Copy your text before refreshing.');
        } else {
          // An interrupted POST may already have committed. Require a fresh read.
          problem.textContent = error.status === 409
            ? tr('Обращение уже изменилось. Обновите список, чтобы увидеть результат.',
              'This request has changed. Refresh the list to see the result.')
            : tr('Отправка не подтверждена. Обновите список перед повторной попыткой.',
              'Delivery is unconfirmed. Refresh the list before trying again.');
        }
      }
    },'primary');
    function validate() {
      const text = field.value.trim(), n = Array.from(text).length;
      const tooLong = n > 1500;
      count.textContent = n+' / 1500';
      field.setAttribute('aria-invalid',String(tooLong));
      problem.textContent = tooLong ? tr('Сократите ответ до 1500 символов.','Shorten the reply to 1,500 characters.') : '';
      send.disabled = sending || !n || tooLong;
      return !send.disabled;
    }
    field.addEventListener('input',validate);
    send.disabled = draft.hidden = true;
    tools.append(send,cancel); draft.append(label,hint,field,count,problem,tools);
    panel.append(write,draft);
    return panel;
  };
  const ticket = item => {
    const card = node('article'), line = node('div','','line');
    const isMessage = item.source==='message', resolved = isMessage && item.status==='done';
    const supportsReply = item.source === 'support' && Object.hasOwn(item,'reply');
    const answered = supportsReply && item.reply !== null;
    line.append(node('strong',reference(item.kind,item.id)),node('span',actions[item.status],'badge '+item.status),node('time',date(item.created_at)));
    const subtitle = ['@'+item.reporter,item.subject?tr('на @','about @')+item.subject:'',reason[item.reason],item.platform,item.version].filter(Boolean);
    card.append(line,node('p',subtitle.join(' · '),'muted'));
    if (isMessage && item.message) card.append(evidence(item.message));
    else if (item.excerpt) card.append(node('blockquote',item.excerpt));
    card.append(node('p',item.details));
    if (item.has_image) {
      const img = node('a',tr('Открыть снимок','Open screenshot'));
      img.target = '_blank'; img.rel = 'noopener noreferrer'; img.href = '/api/admin/screenshots/' + item.id;
      card.append(img);
    }
    if (answered) {
      const published = node('section','','support-published');
      published.append(node('strong',tr('Ответ автору','Reply to author')),node('p',item.reply));
      if (item.reply_at) published.append(node('time',date(item.reply_at)));
      card.append(published);
    }
    if (resolved) card.append(node('p',item.resolution==='no_violation'?'Нарушений нет':'Сообщение удалено','muted'));
    const details = node('details'), history = node('section');
    details.append(node('summary',resolved?tr('История','History'):tr('Обработка и история','Actions and history')),history);
    card.append(details);
    let loaded = false;
    const loadHistory = async (start=0) => {
      loaded = true;
      const query = new URLSearchParams({source:item.source,case_id:item.id,offset:start});
      try {
        const data = await api('/api/admin/log?'+query);
        for (const entry of data.items) history.append(log(entry,true));
        if (data.more) history.append(button(tr('Ещё записи','More entries'),event=>{event.currentTarget.remove();void loadHistory(start+40);}));
      } catch (err) { loaded = false; alert(err.message,true); }
    };
    details.addEventListener('toggle',()=>{if (details.open && !loaded) void loadHistory();});
    if (resolved) return card;
    const note = node('textarea'), tools = node('div','','line'), status = node('select');
    note.placeholder = tr('Заметка только для администраторов','Note for administrators only'); note.setAttribute('aria-label',note.placeholder);
    note.maxLength = 1500; note.rows = 2;
    status.setAttribute('aria-label',tr('Новый статус','New status'));
    for (const key of isMessage?['open','in_progress']:answered?['done']:['open','in_progress','done']) status.append(new Option(actions[key],key));
    status.value = item.status;
    if (answered) status.disabled = true;
    const submit = async (path,data) => {
      const controls = details.querySelectorAll('button:enabled,textarea:enabled,select:enabled');
      controls.forEach(el=>{el.disabled=true;});
      try {
        await api(path,data);
        if (card.isConnected) await load(tr('Изменения сохранены','Changes saved'));
      } catch (err) { alert(err.message,true); }
      finally { controls.forEach(el=>{el.disabled=false;}); }
    };
    const save = () => {
      if (status.value===item.status && !note.value.trim()) { note.focus(); return; }
      void submit('/api/admin/queue/'+item.source+'/'+item.id,{previous:item.status,status:status.value,note:note.value.trim()});
    };
    tools.append(status,button(tr('Сохранить','Save'),save,'primary'));
    if (supportsReply) {
      const privateTools = node('section','','support-private');
      privateTools.append(node('strong',tr('Внутренняя заметка','Internal note')),note,tools);
      details.append(privateTools);
      if (!answered) details.append(replyEditor(item,privateTools));
    } else details.append(note,tools);
    if (isMessage) {
      const decide = action => {
        if (note.value.trim() || status.value!==item.status) { alert('Сначала сохраните заметку или статус',true); return; }
        if (confirm(action==='dismiss'?'Отклонить жалобу?':'Удалить сообщение для всех участников?'))
          void submit('/api/reports/'+item.id,{action});
      };
      tools.append(button('Отклонить',()=>decide('dismiss')),button('Удалить сообщение',()=>decide('remove_message'),'danger'));
    }
    return card;
  };
  const render = data => {
    if (tab==='overview') return overview(data);
    const entries = data.items.map(item=>tab==='queue'?ticket(item):tab==='log'?log(item):registration(item));
    list.replaceChildren(...entries);
    if (!entries.length) list.append(node('p',tab==='queue'?tr('Нет обращений с такими параметрами','No matching requests')
      :tr('Пока нет записей','No entries yet'),'muted'));
    $('footer').hidden = !offset && !data.more;
    $('#previous').disabled = offset===0; $('#next').disabled = !data.more;
    $('#page').textContent = tr('Страница ','Page ') + (offset/40+1);
  };
  const load = async (message='') => {
    const token = ++revision, query = new URLSearchParams({offset});
    if (tab==='queue') { query.set('kind',$('#kind').value); query.set('status',$('#status').value); }
    list.setAttribute('aria-busy','true');
    list.setAttribute('aria-label',$('h1').textContent);
    try {
      const data = await api('/api/admin/'+tab+'?'+query);
      if (token !== revision) return;
      render(data); alert(message);
      if (tab==='registrations' && !offset && (data.items[0]?.id || 0) >= (newest || 0)) {
        newest = data.items[0]?.id || 0; updates.textContent='';
      }
    } catch (err) { if (token===revision) { list.replaceChildren(); $('footer').hidden=true; alert(err.message,true); } }
    finally { if (token===revision) list.removeAttribute('aria-busy'); }
  };
  // Keep drafts intact on registration notifications. Only refresh the registration list.
  let visibility = 0, polling = null;
  const unavailable = tr('Регистрации временно недоступны','Registrations are temporarily unavailable');
  const poll = async () => {
    if (document.hidden || locked || polling===visibility) return;
    const token = revision, view = visibility;
    polling = view;
    try {
      const data = await api('/api/admin/registrations');
      if (view!==visibility || locked) return;
      list.hidden = updates.hidden = false;
      if (updates.textContent===unavailable) updates.textContent='';
      const latest = data.items[0];
      if (latest && newest !== undefined && latest.id > newest) {
        const fresh = data.items.filter(item=>item.id>newest);
        registrationNotice(fresh,data.more && fresh.length===data.items.length);
        if (tab==='registrations' && !offset && token===revision) render(data);
      }
      newest = Math.max(newest || 0,latest?.id || 0);
    } catch (err) {
      if (!locked && view===visibility) { updates.textContent=unavailable; updates.hidden=false; }
    } finally { if (polling===view) polling=null; }
  };
  const start = async () => {
    try {
      const session = await api('/api/session');
      if (!session.authenticated || !session.csrf_token || !session.user?.id) return lock();
      csrf = session.csrf_token;
      for (const control of document.querySelectorAll('[data-tab]')) control.onclick = () => {
        document.querySelectorAll('[data-tab]').forEach(el=>el.setAttribute('aria-pressed',String(el===control)));
        tab = control.dataset.tab; list.replaceChildren(); $('footer').hidden=true; $('h1').textContent = control.textContent;
        filter.hidden = tab!=='queue'; offset = 0; void load();
      };
      filter.onchange = () => { offset = 0; void load(); };
      $('#refresh').onclick = () => { void load(); void poll(); };
      $('#previous').onclick = () => { offset = Math.max(0,offset-40); void load(); };
      $('#next').onclick = () => { offset += 40; void load(); };
      void load(); void poll();
      timer = setInterval(poll,20000);
      window.addEventListener('storage',event=>{
        if (event.key===null || (event.key==='takt.startup.account.v1' && Number(event.newValue)!==session.user.id)) lock();
      });
      document.addEventListener('visibilitychange',()=>{
        // Keep drafts, but conceal private data until a fresh session-bound read succeeds.
        visibility++;
        list.hidden = updates.hidden = true;
        void poll();
      });
      window.addEventListener('pageshow',e=>{if(e.persisted) location.reload();});
      window.addEventListener('pagehide',lock);
    } catch (err) { alert(err.message,true); }
  };
  void start();
})();
