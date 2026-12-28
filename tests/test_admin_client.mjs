import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const launch = () => chromium.launch({executablePath:resolveAuditBrowser(),headless:true});

test('feedback discloses the outgoing fields and sends a sanitized screenshot only by choice', async () => {
  const browser = await launch();
  try {
    for (const width of [360, 1250]) {
      const page = await browser.newPage({viewport:{width,height:800}});
      page.setDefaultTimeout(10000);
      await page.setContent('<html data-shell-version="0.8.204" data-native-platform="android"><main></main></html>');
      for (const css of ['messenger','account-security']) await page.addStyleTag({content:read('static/css/'+css+'.css')});
      await page.addScriptTag({content:read('static/js/account-security.js')});
      await page.evaluate(() => {
        window.calls = [];
        window.TaktAccountUI({root:document.querySelector('main'), user:()=>({id:3,username:'tester'}), tr:ru=>ru,
          openDialog:d=>d.showModal(),request:async(path,{body})=>{
            window.calls.push([path, ...[...body.entries()].map(([key,v])=>[key,v instanceof File ? v.name : v])]);
            if (window.calls.length===1) return {};
            if (window.calls.length===2) throw Object.assign(new Error('Offline'),{code:'NETWORK_UNAVAILABLE'});
            if (window.calls.length===3) throw Object.assign(new Error('Слишком много обращений'),{status:429});
            if (window.calls.length===4) throw Object.assign(new Error('Pending'),{code:'SESSION_PENDING'});
            return {id:31};
          }}).open('feedback');
      });
      assert.equal(await page.locator('form.support-form').count(),1);
      assert.match(await page.locator('form').innerText(), /android.*0.8.204/i);
      await page.fill('textarea','Баг');
      if (width === 360) {
        const png = await page.screenshot();
        await page.setInputFiles('input[type=file]',{name:'private.png',mimeType:'image/png',buffer:png});
        await page.locator('form img').waitFor({state:'visible'});
      }
      assert.deepEqual(await page.evaluate(()=>window.calls),[]);
      assert.ok(await page.locator('dialog').evaluate(d=>d.scrollWidth<=d.clientWidth+1));
      for (const message of [/могло дойти/, /могло дойти/, /Слишком много обращений/, /Обращение не отправлено/]) {
        await page.click('form [type=submit]');
        assert.match(await page.locator('[role=status]').innerText(),message);
        assert.equal(await page.inputValue('textarea'),'Баг');
        assert.equal(await page.locator('form img').isVisible(),width===360);
        assert.equal(await page.locator('form [type=submit]').isEnabled(),true);
      }
      await page.click('form [type=submit]');
      await page.getByText(/№31/).waitFor();
      const calls = await page.evaluate(()=>window.calls);
      assert.equal(calls.length,5);
      for (const call of calls) assert.deepEqual(call, calls[0]);
      const [[path,...entries]] = calls;
      assert.equal(path,'/api/support');
      assert.deepEqual(Object.fromEntries(entries),{version:'0.8.204',platform:'android',kind:'bug',details:'Баг',
        ...(width===360?{screenshot:'screen.jpg'}:{})});
      await page.close();
    }
  } finally { await browser.close(); }
});

test('console escapes untrusted text, filters and keeps CSRF on notes', async () => {
  const browser = await launch();
  try {
    const page = await browser.newPage({viewport:{width:360,height:800}});
    page.setDefaultTimeout(10000);
    const edits = [];
    await page.route('https://test.invalid/**', async route => {
      const req = route.request(), url = new URL(req.url());
      if (url.pathname==='/admin') return route.fulfill({contentType:'text/html',body:read('templates/admin.html')});
      if (url.pathname.startsWith('/static/')) return route.fulfill({contentType:url.pathname.endsWith('js')?'text/javascript':'text/css',body:read(url.pathname.slice(1))});
      if (url.pathname==='/api/session') return route.fulfill({json:{authenticated:true,csrf_token:'demo',user:{id:1}}});
      if (req.method()==='PATCH') {
        edits.push([url.pathname,req.headers()['x-csrf-token'],req.postDataJSON()]);
        return route.fulfill({json:{ok:true}});
      }
      const items = url.pathname==='/api/admin/queue' && !url.searchParams.get('kind') ? [{
        id:4,kind:'bug',source:'support',reporter:'tester',details:'<img onerror=alert(1)>',status:'open',
        platform:'android',created_at:'2026-01-01T00:00:00Z'
      }] : [];
      return route.fulfill({json:{items}});
    });
    await page.goto('https://test.invalid/admin');
    await page.getByText('<img onerror=alert(1)>').waitFor({timeout:3000});
    assert.equal(await page.locator('[onerror]').count(),0);
    assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth));
    await page.locator('details summary').first().click();
    await page.fill('textarea','Checked');
    await page.locator('article select').selectOption('in_progress');
    await page.getByRole('button',{name:'Сохранить'}).click();
    await page.getByText("Изменения сохранены").waitFor({timeout:3000});
    assert.deepEqual(edits,[['/api/admin/queue/support/4','demo',{previous:'open',status:'in_progress',note:'Checked'}]]);
    await page.selectOption('#kind','message');
    await page.getByText('<img onerror=alert(1)>').waitFor({state:'detached'});
  } finally { await browser.close(); }
});

test('console notifies about every new registration and hides private data on account changes', async () => {
  const browser = await launch();
  try {
    const page = await browser.newPage({viewport:{width:360,height:800}});
    page.setDefaultTimeout(10000);
    let account = 1;
    const registrations = [];
    await page.addInitScript(() => {
      const schedule = window.setInterval;
      window.setInterval = (fn,delay) => {
        if (delay===20000) window.pollAdmin = fn;
        return schedule(fn,delay);
      };
    });
    await page.route('https://test.invalid/**', async route => {
      const url = new URL(route.request().url());
      if (url.pathname==='/admin') return route.fulfill({contentType:'text/html',body:read('templates/admin.html')});
      if (url.pathname.startsWith('/static/')) return route.fulfill({contentType:url.pathname.endsWith('js')?'text/javascript':'text/css',body:read(url.pathname.slice(1))});
      if (url.pathname==='/api/session') return route.fulfill({json:{authenticated:true,csrf_token:'demo'+account,user:{id:account}}});
      const csrf = route.request().headers()['x-csrf-token'];
      if (csrf && csrf!=='demo'+account) return route.fulfill({status:403,json:{code:'CSRF'}});
      return route.fulfill({json:{items:url.pathname==='/api/admin/registrations'?registrations:[]}});
    });
    await page.goto('https://test.invalid/admin');
    const tab = name => page.locator('[data-tab="'+name+'"]').click();
    const runPoll = () => page.evaluate(()=>window.pollAdmin());
    await page.getByText(/Нет обращений/).waitFor({timeout:3000});
    await tab('registrations');
    await page.getByText(/Пока нет записей/).waitFor({timeout:3000});
    await tab('queue');
    await page.getByText(/Нет обращений/).waitFor({timeout:3000});
    for (const id of [1,2,3]) registrations.unshift({id,username:'user'+id,method:id===1?'google':'password',
      source:'android',country:'KZ',created_at:'2026-01-01T12:00:00Z'});
    await runPoll();
    const summary = await page.locator('#updates').innerText();
    for (const part of ['3','@user1','@user2','@user3','Google','Пароль','android','KZ']) assert.ok(summary.includes(part),part);
    assert.ok(await page.evaluate(()=>document.body.scrollWidth<=innerWidth));
    await runPoll();
    assert.equal(await page.locator('#updates').innerText(),summary);
    for (const id of [4,5,6,7]) registrations.unshift({...registrations[0],id,username:'user'+id});
    await runPoll();
    assert.match(await page.locator('#updates').innerText(),/регистраций · 4/);
    await page.getByRole('button',{name:'Все регистрации'}).click({timeout:3000});
    await page.locator('#list').getByText('@user1').waitFor({timeout:3000});
    account = 2;
    registrations.unshift({...registrations[0],id:8,username:'other'});
    await runPoll();
    assert.equal(await page.locator('#list').textContent(),'');
    assert.equal(await page.locator('#updates').textContent(),'');
    assert.match(await page.locator('#notice').innerText(),/Доступ закрыт/);

    // A request started before logout can still deliver an authorized response.
    await page.reload();
    await page.getByText(/Нет обращений/).waitFor({timeout:3000});
    await tab('registrations');
    await page.locator('#list').getByText('@user1').waitFor({timeout:3000});
    registrations.unshift({...registrations[0],id:9,username:'late'});
    await page.evaluate(async () => {
      const pending = window.pollAdmin();
      window.dispatchEvent(new StorageEvent('storage',{key:'takt.startup.account.v1',newValue:'3'}));
      await pending;
    });
    assert.equal(await page.locator('#list').textContent(),'');
    assert.equal(await page.locator('#updates').textContent(),'');
    assert.match(await page.locator('#notice').innerText(),/Доступ закрыт/);
  } finally { await browser.close(); }
});

test('overview shows unique activity and daily counts, links to queues and clears on logout', async t => {
  const browser = await launch();
  t.after(()=>browser.close());
  const sticker='/api/packs/hots/stickers-heroes-v2-04.svg#malfurion';
  const longText='Начало\n'+'я'.repeat(1000)+'\nКонец <img onerror=alert(1)>';
  const messages=[
    {status:'original',media:{provider:'takt',kind:'sticker',title:'Малфурион',url:sticker}},
    {status:'original',body:longText,attachments:[{name:'Фото 1.jpg',size:32768,mime_type:'image/jpeg'}]},
    {status:'edited',body:'Сохранённый текст'},
    {status:'deleted',media:{provider:'giphy',kind:'gif',title:'Танец',url:'https://example.org/a.gif'}},
    {status:'unavailable',media:{provider:'takt',kind:'sticker',title:'Неизвестный',url:'//example.org/b.svg'}},
  ];
  const items=messages.map((message,i)=>({id:i+1,kind:'message',source:'message',message,reporter:'tester',
    excerpt:'__TAKT_STICKER__:1:hots-malfurion',details:'Рассмотрите жалобу',status:'open',created_at:'2026-12-25T12:00:00Z'}));
  for (const width of [320,1280]) {
    const page=await browser.newPage({viewport:{width,height:980}});
    page.setDefaultTimeout(3500);
    const requests=[],errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',async route=>{
      const req=route.request(), url=new URL(req.url()), path=url.pathname;
      if (url.origin!=='https://test.invalid') { errors.push(url.origin);return route.abort(); }
      if (path==='/admin') return route.fulfill({contentType:'text/html',body:read('templates/admin.html')});
      if (path.startsWith('/static/')) return route.fulfill({contentType:path.endsWith('.js')?'text/javascript':path.endsWith('.svg')?'image/svg+xml':'text/css',body:read(path.slice(1))});
      if (path===sticker.split('#')[0]) return route.fulfill({contentType:'image/svg+xml',body:read('static'+path.slice(4))});
      if (path==='/api/session') return route.fulfill({json:{authenticated:true,csrf_token:'demo',user:{id:1}}});
      if (req.headers()['x-csrf-token']!=='demo') return route.fulfill({status:403,json:{code:'CSRF'}});
      requests.push(path+url.search);
      if (path==='/api/admin/overview') return route.fulfill({json:{
        as_of:'2026-12-26T12:15:00Z',users:{online:3,active_24h:19,active_7d:82,active_30d:110,total:142},
        registrations_24h:7,messages_24h:978,queue:{open:5,in_progress:2},
        daily:[1,4,11,6,3,0,7].map((n,i)=>({date:'2026-12-'+(20+i),registrations:n,messages:132*i}))}});
      return route.fulfill({json:{items:path==='/api/admin/queue'?items:[]}});
    });
    await page.goto('https://test.invalid/admin');
    const list=page.locator('#list');
    await list.getByText('Малфурион',{exact:false}).first().waitFor();
    assert.equal(await page.locator('header img').evaluate(img=>img.decode().then(()=>img.naturalWidth>0)),true);
    assert.equal(await list.locator('img').count(),1);
    assert.equal(await list.locator('img').getAttribute('src'),sticker);
    assert.ok(await list.locator('img').evaluate(img=>img.decode().then(()=>img.naturalWidth>0)));
    assert.equal(await list.locator('[onerror]').count(),0);
    if(process.env.TAKT_SHOTS)await page.screenshot({path:process.env.TAKT_SHOTS+'/evidence-'+width+'.png'});
    const text=await list.textContent();
    assert.ok(text.includes(longText) && text.includes('Фото 1.jpg') && text.includes('Танец'));
    assert.doesNotMatch(text,/TAKT_STICKER|example.org/);
    assert.match(text,/изменено/i);assert.match(text,/удалено/i);
    const fits=()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth);
    assert.ok(await fits());
    await page.locator('[data-tab=overview]').click();
    await list.getByText('Сейчас онлайн').waitFor();
    assert.equal(await list.locator('tbody tr').count(),7);
    assert.ok(await page.locator('nav button').evaluateAll(bs=>bs.every(b=>b.scrollWidth<=b.clientWidth+1)));
    for (const number of ['3','19','82','110','142','978']) assert.ok((await list.innerText()).includes(number));
    assert.ok(await fits());
    assert.ok(await page.locator('footer').isHidden());
    if(process.env.TAKT_SHOTS)await page.screenshot({path:process.env.TAKT_SHOTS+'/admin-'+width+'.png',fullPage:true});
    await list.getByRole('button',{name:/В работе/}).click();
    await page.locator('#list article').first().waitFor();
    assert.equal(await page.inputValue('#status'),'in_progress');
    assert.ok(requests.some(url=>url.includes('status=in_progress')));
    await page.locator('[data-tab=overview]').click();
    await list.getByText('Сейчас онлайн').waitFor();
    await page.evaluate(()=>window.dispatchEvent(new StorageEvent('storage',{key:'takt.startup.account.v1',newValue:'4'})));
    assert.equal(await list.innerText(),'');
    assert.deepEqual(errors,[]);
    await page.close();
  }
});
