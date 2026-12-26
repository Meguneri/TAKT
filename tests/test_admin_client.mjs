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
