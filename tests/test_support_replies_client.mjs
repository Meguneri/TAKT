import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const read = path => readFileSync(new URL('../' + path,import.meta.url),'utf8');
const launch = () => chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
const stamp = '2026-12-28T09:00:00Z';
const fits = page => page.evaluate(() => [document.documentElement,...document.querySelectorAll('dialog[open], .account-security-shell, article')]
  .every(element => element.scrollWidth <= element.clientWidth + 1));

test('support history is optional, account-bound, paged and independent of the unsent report', async t => {
  const browser = await launch();
  t.after(()=>browser.close());
  for (const [width, english] of [[320,false],[1150,true]]) {
    const page = await browser.newPage({viewport:{width,height:740}});
    page.setDefaultTimeout(3500);
    await page.setContent('<html data-theme="dark"><main></main></html>');
    for (const sheet of ['messenger','account-security']) await page.addStyleTag({content:read('static/css/'+sheet+'.css')});
    await page.addScriptTag({content:read('static/js/account-security.js')});
    await page.evaluate(({english,stamp}) => {
      window.owner = 8;
      window.calls = [];
      window.feature = false;
      window.ui = TaktAccountUI({
        root:document.querySelector('main'),user:()=>({id:owner}),tr:(ru,en)=>english?en:ru,openDialog:d=>d.showModal(),
        request:async (path,opts) => {
          if (path === '/api/account/security') return {support_replies:feature};
          calls.push(path);
          if (path === '/api/support' && opts.method === 'POST') return {id:42};
          if (window.late) return new Promise(resolve=>{window.complete=resolve;});
          if (window.denied) throw Object.assign(new Error('Forbidden'),{status:403});
          if (window.oldServer) throw Object.assign(new Error('Old server'),{status:405});
          const next = path.endsWith('=40');
          return {more:!next,items:[{id:next?2:42,kind:'bug',details:'<b>Own ticket only</b>',note:'PRIVATE NOTE',
            status:next?'in_progress':'done',created_at:stamp,reply:next?null:'Fixed\n<img onerror=alert(1)>'+'x'.repeat(260),reply_at:next?null:stamp}]};
        },
      });
      ui.open('feedback');
    },{english,stamp});
    const history = page.getByRole('button',{name:english?'My requests':'Мои обращения',exact:true});
    assert.equal(await history.count(),0);
    assert.deepEqual(await page.evaluate(()=>calls),[]);
    await page.evaluate(()=>{feature=true;ui.open('feedback');});
    const form = page.locator('.support-form textarea');
    await form.fill('Draft that must stay here');
    await history.click();
    const cards = page.locator('.support-ticket');
    await cards.first().waitFor();
    assert.equal(await cards.count(),1);
    assert.ok((await cards.innerText()).includes('Fixed\n<img onerror=alert(1)>'));
    assert.doesNotMatch(await cards.textContent(),/PRIVATE NOTE/);
    assert.equal(await cards.locator('img,b').count(),0);
    assert.ok(await fits(page));
    if (process.env.TAKT_SHOTS) await page.screenshot({path:process.env.TAKT_SHOTS+'/support-'+width+'.png'});
    await page.getByRole('button',{name:english?'Show more':'Показать ещё'}).click();
    await cards.nth(1).waitFor();
    assert.deepEqual(await page.evaluate(()=>calls),['/api/support?offset=0','/api/support?offset=40']);
    await page.getByRole('button',{name:english?'Write':'Написать',exact:true}).click();
    assert.equal(await form.inputValue(),'Draft that must stay here');
    await page.locator('.support-form [type=submit]').click();
    await page.getByText(/№42/).first().waitFor();
    await history.click();
    await cards.first().waitFor();
    await page.evaluate(()=>{denied=true;});
    await page.getByRole('button',{name:english?'Refresh':'Обновить'}).click();
    await cards.first().waitFor({state:'detached'});
    await page.getByText(english?/Your session changed/:/Сеанс изменился/).waitFor();
    assert.doesNotMatch(await page.locator('main').textContent(),/Fixed/);
    await page.evaluate(()=>{window.denied=false;window.oldServer=true;ui.open('feedback');});
    await form.fill('Remain on downgrade');
    await history.click();
    await history.waitFor({state:'detached'});
    assert.equal(await form.inputValue(),'Remain on downgrade');
    await page.evaluate(()=>{window.oldServer=false;window.late=true;ui.open('feedback');});
    await history.click();
    await page.waitForFunction(()=>!!window.complete);
    await page.evaluate(()=>{owner=4;ui.reset();complete({items:[{id:99,reply:'WRONG ACCOUNT'}]});});
    assert.doesNotMatch(await page.locator('main').textContent(),/WRONG ACCOUNT|Fixed/);
    await page.close();
  }
});

test('support reply is explicit, final, and separate from notes and message reports', async t => {
  const browser = await launch();
  t.after(()=>browser.close());
  for (const [width, english] of [[320,false],[1150,true]]) {
    const page = await browser.newPage({viewport:{width,height:880}});
    page.setDefaultTimeout(3500);
    const edits = [];
    let status = 'open', reply = null, responseCode = 409, revoked = false;
    await page.addInitScript(en=>{localStorage.setItem('takt.locale',en?'en':'ru');},english);
    await page.route('**/*',async route=>{
      const req = route.request(), {pathname:path,origin} = new URL(req.url());
      if (origin !== 'https://test.invalid') return route.abort();
      if (path === '/admin') return route.fulfill({contentType:'text/html',body:read('templates/admin.html')});
      if (path.startsWith('/static/')) return route.fulfill({contentType:path.endsWith('js')?'text/javascript':path.endsWith('svg')?'image/svg+xml':'text/css',body:read(path.slice(1))});
      if (path==='/api/session') return route.fulfill({json:{authenticated:true,csrf_token:'abc',user:{id:1}}});
      if (revoked || req.headers()['x-csrf-token']!=='abc') return route.fulfill({status:403,json:{}});
      if (['PATCH','POST'].includes(req.method())) {
        const data=req.postDataJSON();
        edits.push([req.method(),path,data]);
        if (data.reply && responseCode === 409) return route.fulfill({status:409,json:{error:'Changed'}});
        if (data.reply && responseCode === 405) return route.fulfill({status:405,body:'Method not allowed'});
        if (data.reply && responseCode === 202) return route.fulfill({json:{ok:true}});
        if (data.reply && responseCode === 203) return route.fulfill({json:{ok:false,reply_sent:true}});
        status=data.status;
        if (data.reply) reply=data.reply;
        return route.fulfill({json:{ok:true,reply_sent:!!data.reply}});
      }
      const row = {source:'support',kind:'bug',reporter:'reporter',status,details:'Broken image',created_at:stamp};
      return route.fulfill({json:{items:path==='/api/admin/queue'?[
        {...row,id:4,reply,reply_at:reply?stamp:null},{...row,id:9},{...row,id:7,kind:'message',source:'message',reply:null},
      ]:[]}});
    });
    await page.goto('https://test.invalid/admin');
    const ticket=page.locator('article').first();
    const expand=()=>ticket.locator('summary').first().click();
    await expand();
    const write = page.getByRole('button',{name:english?'Reply to author':'Ответить автору',exact:true});
    assert.equal(await write.count(),1);
    await ticket.locator('textarea').first().fill('Private work note');
    await ticket.locator('select').selectOption('in_progress');
    await ticket.getByRole('button',{name:english?'Save':'Сохранить',exact:true}).click();
    await page.getByText(english?'Changes saved':'Изменения сохранены',{exact:true}).waitFor();
    assert.deepEqual(edits,[['PATCH','/api/admin/queue/support/4',{previous:'open',status:'in_progress',note:'Private work note'}]]);
    await expand();
    const body='Public answer\n<img onerror=alert(1)>';
    const send=page.getByRole('button',{name:english?'Send reply and close':'Отправить ответ и закрыть',exact:true});
    const field=ticket.locator('[name="reply"]');
    await write.click();
    await field.fill('  ');
    assert.ok(await send.isDisabled());
    await field.fill('a'.repeat(1501));
    assert.ok(await send.isDisabled());
    await field.fill(' '+body+' ');
    if (process.env.TAKT_SHOTS) await page.screenshot({path:process.env.TAKT_SHOTS+'/support-admin-'+width+'.png'});
    assert.ok(await fits(page));
    page.once('dialog',d=>d.dismiss());
    await send.click();
    assert.equal(edits.length,1);
    page.once('dialog',d=>d.accept());
    await send.click();
    await ticket.getByText(english?/Refresh the list/:/Обновите список/).first().waitFor();
    assert.ok(await send.isDisabled());
    for (const code of [405,202,203,200]) {
      responseCode=code;
      await page.locator('#refresh').click();
      await field.waitFor({state:'hidden'});
      await expand();
      await write.click();
      await field.fill(body);
      page.once('dialog',d=>d.accept());
      await send.click();
      if (code!==200) {
        await ticket.locator('.support-reply-error').waitFor();
        assert.equal(await field.inputValue(),body);
        assert.ok(await send.isDisabled());
        assert.equal(await ticket.locator('.support-published').count(),0);
      }
    }
    await ticket.locator('.support-published').waitFor();
    const expected=['POST','/api/admin/queue/support/4/reply',{previous:'in_progress',status:'done',reply:body}];
    assert.deepEqual(edits.slice(1),Array(5).fill(expected));
    assert.equal(await page.locator('[onerror]').count(),0);
    assert.ok((await ticket.textContent()).includes(body));
    // Opening details schedules a history fetch on toggle. Let it finish while
    // access is still valid so only the subsequent refresh can lock the page.
    const [history] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === '/api/admin/log'),
      expand(),
    ]);
    assert.equal(history.status(),200);
    assert.equal(await write.count(),0);
    assert.ok(await fits(page));
    revoked=true;
    await page.locator('#refresh').click();
    await ticket.waitFor({state:'detached'});
    assert.ok(await page.locator('#refresh').isDisabled());
    assert.doesNotMatch(await page.locator('body').textContent(),/Public answer/);
    await page.close();
  }
});
