// Search scope, literal queries and visible match context across desktop and mobile.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, openSync, closeSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { checkSearchDialog } from './search-accessibility-checks.mjs';
import { resolveAuditPython, resolveAuditBrowser } from './audit-python.mjs';
const root = process.cwd(), output = mkdtempSync(resolve(tmpdir(),'takt-search-ui-'));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('TAKT_')));
const socket=createServer();await new Promise(done=>socket.listen(0,'127.0.0.1',done));
const port=socket.address().port;await new Promise(done=>socket.close(done));
const base=`http://127.0.0.1:${port}`;
const log=openSync(resolve(output,'server.log'),'w');
const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env:{...env,TAKT_HOST:'127.0.0.1',TAKT_FEEDS_ENABLED:'0',TAKT_FEEDS_POLLING_ENABLED:'0',TAKT_BREACH_CHECK:'0',TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',PORT:String(port)},stdio:['pipe',log,log]});closeSync(log);
let browser;const report=[];
try {
 for(let i=0;i<100;i++){try{if((await fetch(base+'/api/version')).ok)break;}catch{}await new Promise(r=>setTimeout(r,100));}
 browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
 for(const width of [1280,320]) {
  const context=await browser.newContext({viewport:{width,height:844},isMobile:width<820,hasTouch:width<820,serviceWorkers:'block'});
  await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  const auth=await (await context.request.post(base+'/api/auth/demo')).json();
  const headers={'X-CSRF-Token':auth.csrf_token};
  const state=(await (await context.request.get(base+'/api/state')).json());
  const direct=state.chats.find(chat => chat.peer_username && chat.id === 1);
  assert.ok(direct);
  const needle=`клен${width}`;
  const response=await context.request.post(base+'/api/chats/1/messages',{headers,data:{body:'Вступление. '.repeat(70)+`Отчёт ${needle} готов 7`}});
  assert.equal(response.status(),201);const source=(await response.json()).message;
  const otherResponse=await context.request.post(base+'/api/chats/2/messages',{headers,data:{body:`Другой чат ${needle}`}});
  assert.equal(otherResponse.status(),201);
  const otherSource=(await otherResponse.json()).message;
  const upload=await context.request.post(base+'/api/chats/1/attachments',{headers,multipart:{file:{name:`${needle}-смета.txt`,mimeType:'text/plain',buffer:Buffer.from('File contents')}}});
  assert.equal(upload.status(),201);
  const file=(await upload.json()).message;
  const link=await context.request.post(base+'/api/chats/1/messages',{headers,data:{body:'https://example.org/takt-link-'+width}});
  assert.equal(link.status(),201);
  const linkId=(await link.json()).message.id;
  const seeded=spawnSync(resolveAuditPython(root),['-c', `
import sqlite3, sys
with sqlite3.connect(sys.argv[1]) as db:
 db.execute("UPDATE messages SET created_at='2026-09-28T12:00:00.000Z' WHERE id=?", (sys.argv[3],))
 user=db.execute('SELECT sender_id FROM messages WHERE id=?',(sys.argv[2],)).fetchone()[0]
 db.executemany("INSERT INTO messages(chat_id,sender_id,body,created_at) VALUES(1,?,?,'2026-09-28')",((user,'Рабочая запись без маркера') for i in range(1200)))
`,resolve(output,'audit.sqlite3'),String(source.id),String(file.id)],{encoding:'utf8'});
  assert.equal(seeded.status,0,seeded.stderr);
  const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base);await page.locator('.view-card[data-chat-id="1"]').click();
  await page.keyboard.press('Control+f');
  const dialog=page.locator('[data-search-dialog]'), input=page.locator('[data-global-search]');
  await dialog.waitFor({state:'visible'});
  assert.equal(await page.locator('[data-search-scope="current"]').getAttribute('aria-pressed'),'true');
  assert.ok(await page.locator('[data-search-scope-label]').textContent());
  const searchRequests=[];
  page.on('request',request=>{if(request.url().includes('/api/search?') && new URL(request.url()).searchParams.get('q')===needle)searchRequests.push(request.url());});
  await input.fill(needle);
  const card=page.locator(`[data-search-message-id="${source.id}"]`);
  await card.waitFor();
  assert.equal(searchRequests.length,1);
  assert.equal(await card.locator('mark').textContent(),needle);
  assert.ok((await card.locator('.search-source-excerpt').textContent()).startsWith('…'));
  assert.equal(await page.locator('.search-source[data-search-chat-id="2"]').count(),0);
  await page.locator('[data-search-scope="all"]').click();
  await page.locator('.search-source[data-search-chat-id="2"]').waitFor();
  await page.locator('[data-search-kind="files"]').click();
  await page.waitForFunction(()=>document.querySelector('[data-search-filter="kind"]').value==='files' && document.querySelectorAll('.search-source').length===1);
  assert.equal(await input.inputValue(),needle);
  assert.ok((await page.locator('.search-source-excerpt').textContent()).includes(needle));
  assert.equal(await page.locator('[data-search-kind="files"]').getAttribute('aria-pressed'),'true');
  await page.screenshot({path:resolve(output,`files-${width}.png`)});
  await page.locator('[data-search-kind="files"]').click();
  assert.equal(await page.locator('[data-search-kind="files"]').getAttribute('aria-pressed'),'false');
  const shortResponse=page.waitForResponse(r=>r.url().includes('/api/search?') && new URL(r.url()).searchParams.get('q')==='7');
  await input.fill('7'); await shortResponse;
  await page.waitForFunction(()=>[...document.querySelectorAll('.search-source mark')].some(el=>el.textContent==='7'));
  await card.waitFor();
  assert.ok(await card.locator('mark').count());
  const refreshed=page.waitForResponse(r=>r.url().includes('/api/search?') && new URL(r.url()).searchParams.get('q')===needle);
  await input.fill(needle);await refreshed;await card.waitFor();
  await page.waitForFunction(expected=>[...document.querySelectorAll('.search-source mark')].some(el=>el.textContent===expected),needle);
  const fragment=await card.locator('.search-source-excerpt').evaluate(el=>({height:el.clientHeight,scroll:el.scrollHeight}));
  assert.ok(fragment.height>=fragment.scroll-1,JSON.stringify(fragment));
  const geometry=await dialog.evaluate(el=>{const r=el.getBoundingClientRect();return {left:r.left,right:r.right,viewport:innerWidth,scroll:el.scrollWidth,width:el.clientWidth};});
  assert.ok(geometry.left>=0 && geometry.right<=width && geometry.scroll<=geometry.width+1,JSON.stringify(geometry));
  await page.screenshot({path:resolve(output,`search-${width}.png`)});
  const historyRequests=[];
  page.on('request',request=>{if(request.url().includes('/api/chats/1/messages') && new URL(request.url()).searchParams.get('focus')===String(source.id)) historyRequests.push(request.url());});
  await card.click();
  await dialog.waitFor({state:'hidden'});
  const row=page.locator('.message-row[data-message-id="'+source.id+'"]');
  const highlighted=page.locator('.message-row.is-search-focus[data-message-id="'+source.id+'"]');
  await highlighted.waitFor();
  const highlight=await row.evaluate(el=>{
    const strip=getComputedStyle(el,'::before');
    const area=el.closest('.message-area').getBoundingClientRect(), bounds=el.getBoundingClientRect();
    return {paint:strip.backgroundImage,duration:strip.animationDuration,visible:bounds.bottom>area.top&&bounds.top<area.bottom};
  });
  assert.equal(highlight.visible,true);
  assert.match(highlight.paint,/linear-gradient/);
  assert.equal(highlight.duration,'1s');
  assert.equal(await page.locator('[data-history-actions]').isVisible(),false);
  await highlighted.waitFor({state:'hidden'});
  assert.equal(await page.locator('[data-history-actions]').isVisible(),false);
  assert.equal(historyRequests.length,1);
  await page.keyboard.press('Control+f');
  await dialog.waitFor({state:'visible'});
  if (await page.locator('[data-search-scope="all"]').getAttribute('aria-pressed')!=='true') {
    await page.locator('[data-search-scope="all"]').click();
  }
  await input.fill(needle);
  await page.locator('[data-search-message-id="'+otherSource.id+'"]').click();
  await page.locator('.message-row.is-search-focus[data-message-id="'+otherSource.id+'"]').waitFor();
  assert.equal(await page.locator('.view-card[aria-current="true"][data-chat-id="2"]').count(),1);
  assert.equal(await page.locator('[data-history-actions]').isVisible(),false);
  await page.emulateMedia({reducedMotion:'reduce'});
  const accessibility=await keyboardSearch(page, {direct, width, fileId:file.id, linkId, needle});
  await revokedMembership(page, context.request, {headers, user:state.current_user, width});
  assert.deepEqual(errors,[]);
  report.push({width,geometry,oldHistoryInOneRequest:true,scope:true,filters:true,excerpt:true,singleCharacter:true,highlight,historyActionsHidden:true,crossChat:true,keyboard:true,accessibility,revocation:true});
  await context.close();
 }
 console.log(JSON.stringify(report));
} finally {
 writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));
 server.kill();await Promise.race([browser?.close(),new Promise(r=>setTimeout(r,5000))]);
}
console.log(output);


// After the existing pointer checks, move exclusively with the keyboard.
async function keyboardSearch(page, {direct, width, fileId, linkId, needle}) {
  const keys = page.keyboard;
  const checks = [];
  const dialog = page.locator('[data-search-dialog]');
  const focus = selector => page.waitForFunction(
    selector => document.activeElement.matches(selector), selector, {timeout: 4000},
  );
  const tabTo = async selector => {
    for (let n = 0; n < 18; n++) {
      if (await page.evaluate(selector => document.activeElement.matches(selector), selector)) return;
      await keys.press('Tab');
    }
    throw new Error('Keyboard could not reach ' + selector);
  };
  async function globalSearch(query) {
    await keys.press('Control+Shift+f');
    await focus('[data-global-search]');
    assert.equal(await page.locator('[data-search-scope="all"]').getAttribute('aria-pressed'),'true');
    await keys.press('Control+a');
    await keys.insertText(query);
  }
  await globalSearch('@'+direct.peer_username);
  await tabTo('[data-search-people]');
  await keys.press('Enter');
  await focus('[data-people-input]');
  const person = '[data-person-username="'+direct.peer_username+'"]';
  await page.locator(person).waitFor();
  await keys.press('ArrowDown');
  await focus(person);
  checks.push(await checkSearchDialog(page, {width, output, people:true}));
  await keys.press('Enter');
  await focus('[data-people-input]');
  assert.equal(await page.locator('[data-people-input]').inputValue(), '@'+direct.peer_username);
  await keys.press('Escape');
  await page.locator('[data-new-chat-dialog]').waitFor({state:'hidden'});

  await globalSearch(direct.title);
  await tabTo('[data-search-chats]');
  await keys.press('Enter');
  await focus('[data-global-search]');
  await keys.press('ArrowDown');
  await focus('[data-search-conversation="'+direct.id+'"]');
  await keys.press('ArrowUp');
  await focus('[data-global-search]');
  await keys.press('ArrowDown');
  await keys.press('Enter');
  await dialog.waitFor({state:'hidden'});
  await page.locator('.view-card[aria-current="true"][data-chat-id="'+direct.id+'"]').waitFor({state:'attached'});

  for (const [kind,query,id] of [['files',needle,fileId],['links','takt-link-'+width,linkId]]) {
    await globalSearch(query);
    await tabTo('[data-search-kind="'+kind+'"]');
    await keys.press('Enter');
    const result = '[data-search-message-id="'+id+'"]';
    await page.locator(result).waitFor();
    await tabTo(result);
    await keys.press('Home');
    await focus(result);
    await keys.press('End');
    await focus(result);
    if (kind === 'files') checks.push(await checkSearchDialog(page, {width, output}));
    await keys.press('Enter');
    await dialog.waitFor({state:'hidden'});
    await page.locator('.message-row.is-search-focus[data-message-id="'+id+'"]').waitFor();
  }
  await globalSearch('Рабочая запись');
  await page.locator('[data-search-more]').waitFor();
  await keys.press('ArrowDown');
  await keys.press('End');
  await focus('[data-search-more]');
  await keys.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('[data-search-message-id]').length === 60);
  assert.ok(await page.locator('[data-search-message-id]').nth(30).evaluate(button => button===document.activeElement));
  await keys.press('Escape');
  await dialog.waitFor({state:'hidden'});
  return checks;
}

// A successful response started under the previous admission must disappear
// when access changes, even if it arrives after the next admission.
async function revokedMembership(page, peer, {headers, user, width}) {
  const owner = await browser.newContext({serviceWorkers:'block'});
  const login = await owner.request.post(base + '/api/auth/login', {data:{username:'anton', password:'demo12345'}});
  assert.equal(login.status(), 200);
  const auth = {'X-CSRF-Token': (await login.json()).csrf_token};
  const group = await owner.request.post(base + '/api/chats', {
    headers:auth, data:{kind:'group', title:'Search group ' + width, usernames:[user.username]},
  });
  assert.equal(group.status(), 201);
  const {id} = (await group.json()).chat;
  const path = base + '/api/chats/' + id;
  const marker = 'областьдоступа' + width;
  const send = async body => {
    const response = await owner.request.post(path + '/messages', {headers: auth, data:{body}});
    assert.equal(response.status(), 201);
    return (await response.json()).message.id;
  };
  const old = await send(marker + ' прежний');
  const invite = await owner.request.post(path + '/invites', {headers:auth});
  assert.ok(invite.ok());
  const token = (await invite.json()).token;
  const policy = await owner.request.patch(path + '/group-policy', {headers:auth, data:{history:'from_join'}});
  assert.equal(policy.status(), 200);
  const card = page.locator('.view-card[data-chat-id="' + id + '"]');
  await card.waitFor({state:'attached'});
  const dialog = page.locator('[data-search-dialog]');
  await page.keyboard.press('Control+Shift+f');
  await page.keyboard.insertText(marker);
  const oldResult = page.locator('[data-search-message-id="' + old + '"]');
  await oldResult.waitFor();
  let release, ready;
  const gate = new Promise(resolve => { release = resolve; });
  const held = new Promise(resolve => { ready = resolve; });
  const intercept = async route => {
    const response = await route.fetch();
    ready((await response.json()).results.map(message => message.id));
    await gate;
    await route.fulfill({response}).catch(() => {}); // A revoked fetch should already be aborted.
  };
  const stale = url => url.pathname === '/api/search' && url.searchParams.get('q') === marker + ' прежний';
  await page.route(stale, intercept);
  try {
    await page.keyboard.insertText(' прежний');
    const captured = await Promise.race([held, new Promise(resolve => {
      const timer = setTimeout(() => resolve(null), 10000);
      timer.unref();
    })]);
    assert.deepEqual(captured, [old]);
    const leave = await peer.delete(path + '/members/' + user.id, {headers});
    assert.equal(leave.status(), 200);
    await dialog.waitFor({state:'hidden'});
    await card.waitFor({state:'detached'});
    assert.equal(await oldResult.count(), 0);
    assert.equal(await page.locator('[data-global-search]').inputValue(), '');
    const join = await peer.post(base + '/api/invites/' + token + '/join', {headers});
    assert.equal(join.status(), 200);
    await card.waitFor({state:'attached'});
    const current = await send(marker + ' новый');
    await page.keyboard.press('Control+Shift+f');
    await page.keyboard.insertText(marker);
    await page.locator('[data-search-message-id="' + current + '"]').waitFor();
  } finally {
    release();
    await page.unroute(stale, intercept);
    await owner.close();
  }
  assert.equal(await oldResult.count(), 0);
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
}
