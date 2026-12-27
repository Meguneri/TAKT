// Three real sessions, one disposable loopback Flask instance and no remote media.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync,openSync,closeSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {chromium} from 'playwright-core';
import {resolveAuditPython,resolveAuditBrowser} from './audit-python.mjs';

const root=process.cwd(),output=mkdtempSync(resolve(tmpdir(),'group-fixture-'));
console.log('Isolated group audit', output);
const socket=createServer();await new Promise(done=>socket.listen(0,'127.0.0.1',done));
const port=socket.address().port;await new Promise(done=>socket.close(done));
const base='http://127.0.0.1:'+port;
const isolated = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('TAKT_')));
const env={...isolated,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),
  TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_DEMO_MODE:'0',
  TAKT_PRODUCTION:'0',TAKT_BREACH_CHECK:'0',TAKT_COOKIE_SECURE:'0',TAKT_FEEDS_ENABLED:'0',TAKT_FEEDS_POLLING_ENABLED:'0',TAKT_HOST:'127.0.0.1',PORT:String(port),
  TAKT_SECRET_KEY:'isolated-group-policy-audit',TAKT_FCM_SERVICE_ACCOUNT_B64:'',TAKT_VAPID_PRIVATE_KEY:'',TAKT_ALERT_WEBHOOK_URL:''};
const log=openSync(resolve(output,'server.log'),'w');
const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env,stdio:['pipe',log,log],windowsHide:true});closeSync(log);
let browser;const clients=[],errors=[];
try {
  for(let i=0;i<80;i++) {
    assert.equal(server.exitCode,null,'fixture closed');
    try {if((await fetch(base+'/api/version')).ok) break;} catch {}
    await new Promise(done=>setTimeout(done,100));
  }
  browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true,args:['--disable-background-networking']});
  const client=async (username,width)=>{
    const context=await browser.newContext({viewport:{width,height:width<640?718:830},isMobile:width<640,hasTouch:width<640,serviceWorkers:'block',reducedMotion:'reduce'});
    await context.route('**/*',route=>route.request().url().startsWith(base+'/')?route.continue():route.abort());
    const auth=await context.request.post(base+'/api/auth/register',{data:{username,display_name:username+' Морозов',password:'strong-test-password'}});
    assert.equal(auth.status(),201,await auth.text());
    const login=await auth.json(),headers={'X-CSRF-Token':login.csrf_token};
    const api=async (method,path,data,status=200)=>{
      const r=await context.request.fetch(base+path,{method,headers,data});
      assert.equal(r.status(),status,method+' '+path+': '+(r.status()===status?'':await r.text()));return r.json();
    };
    const id=(await api('GET','/api/state')).current_user.id;
    const page=await context.newPage();page.setDefaultTimeout(12000);
    page.on('pageerror',error=>errors.push(username+' '+error.message));
    const el=selector=>page.locator(selector);
    const click=selector=>el(selector).click();
    const open=async hash=>{await page.goto(base+'/#'+hash,{waitUntil:'domcontentloaded'});};
    const members=async()=>{await click('[data-action="chat-menu"]');await click('[data-group-action]');await el('[data-group-dialog]').waitFor();};
    const item={username,width,id,api,open,page,el,click,members};
    clients.push(item);return item;
  };
  const owner=await client('creator',1280),peer=await client('second',320),guest=await client('third',390);
  const title='Планы на выходные';
  const {chat}=await owner.api('POST','/api/chats',{kind:'group',title,usernames:[peer.username]},201);
  const path='/api/chats/'+chat.id;
  const secret='раньше был только этот текст';
  const {message:original}=await owner.api('POST',path+'/messages',{body:secret},201);
  const invite=await owner.api('POST',path+'/invites',undefined,201);
  const go=async member=>{await member.open('chat='+chat.id);await member.el('.chat-person strong').filter({hasText:title}).waitFor();};
  await Promise.all([go(owner),go(peer)]);
  await Promise.all([owner.members(),peer.members()]);
  console.log('Opened both layouts');
  await owner.click('[data-group-policy] summary');
  await owner.el('[data-group-history]').uncheck();
  await owner.el('[data-group-policy] summary').filter({hasText:'с момента'}).waitFor();
  await owner.el('[data-group-approval]').check();
  await owner.el('[data-group-policy] summary').filter({hasText:'По заявке'}).waitFor();
  assert.equal(await peer.el('[data-group-policy]').isVisible(),false);
  const option=(action,id)=>'[data-member-action="'+action+'"][data-member-id="'+id+'"]';
  const role=async (admin,target,key)=>{
    await admin.click(option('options',target.id));
    await admin.click('[data-member-role="'+key+'"][data-member-id="'+target.id+'"]');
  };
  await role(owner,peer,'restricted');
  await peer.el('.member-row').filter({hasText:'только чтение'}).waitFor();
  await peer.click('[data-action="close-group"]');
  await peer.el('[data-feed-notice]').filter({hasText:'только чтение'}).waitFor();
  assert.equal(await peer.el('[data-action="attach"]').isDisabled(),true);
  assert.equal(await peer.el('[data-action="send"]').isVisible(),false);
  console.log('Read-only role applied to open mobile composer');
  await guest.open('invite='+invite.token);
  await owner.el('[data-member-action="approve"]').waitFor();
  await owner.page.screenshot({path:resolve(output,'requests.jpg'),quality:58,scale:'css'});
  await owner.click('[data-member-action="approve"]');
  await owner.el(option('options',guest.id)).waitFor();
  await owner.api('POST',path+'/messages',{body:'теперь видно',reply_to_id:original.id,reply_quote:secret},201);
  await guest.el('.view-card[data-chat-id="'+chat.id+'"]').click();
  await guest.el('.message-bubble').filter({hasText:'теперь видно'}).first().waitFor();
  await guest.el('.message-author').filter({hasText:'creator Морозов'}).first().waitFor();
  assert.equal(await guest.page.getByText(secret,{exact:false}).count(),0);
  console.log('Approval from link and hidden earlier reply');
  await role(owner,peer,'member');
  await peer.el('[data-feed-notice]').waitFor({state:'hidden'});
  await peer.el('[data-action="attach"]:enabled').waitFor();
  await peer.members();
  const transfer=async (admin,target)=>{
    await admin.click(option('options',target.id));
    await admin.click(option('transfer',target.id));
    await admin.click('[data-confirm-accept]');
    await target.el('[data-group-policy]').waitFor();
    await admin.el('[data-group-policy]').waitFor({state:'hidden'});
  };
  await transfer(owner,peer);
  await peer.click('[data-group-policy] summary');
  await peer.click(option('options',guest.id));
  await peer.page.screenshot({path:resolve(output,'actions.jpg'),quality:68,scale:'css'});
  assert.equal(await peer.page.evaluate(()=>[...document.querySelectorAll('.group-shell, .member-row, .member-add, .group-actions, [data-group-policy], .invite-item')].every(el=>el.scrollWidth <= el.clientWidth+1)),true);
  await guest.members();
  await peer.click(option('remove',guest.id));
  await peer.click('[data-confirm-accept]');
  await guest.el('[data-group-dialog]').waitFor({state:'hidden'});
  await guest.el('.message-bubble').filter({hasText:'теперь видно'}).waitFor({state:'detached'});
  await guest.api('POST','/api/invites/'+invite.token+'/join',undefined,403);
  await guest.api('GET',path+'/messages',undefined,404);
  await peer.el('[data-member-add-form] input').fill('@'+guest.username);
  await peer.click('[data-member-add-form] [type="submit"]');
  await peer.el(option('options',guest.id)).waitFor();
  await guest.el('.view-card[data-chat-id="'+chat.id+'"]').click();
  await guest.el('.chat-person strong').filter({hasText:title}).waitFor();
  const final = await owner.api('POST',path+'/messages',{body:'Сообщение после возврата'},201);
  await guest.el('[data-message-id="'+final.message.id+'"]').first().waitFor();
  assert.equal(await guest.el('.message-bubble').filter({hasText:'теперь видно'}).count(),0);
  console.log('Transfer, restriction lifted, revocation');
  assert.deepEqual(errors,[]);
} catch(error) {
  console.error(errors);
  for(const c of clients) {
    console.log('Diagnostics:',c.username,output);
    await c.page.screenshot({path:resolve(output,c.username+'.jpg'),quality:55,scale:'css'}).catch(()=>{});
  }
  throw error;
} finally {
  server.stdin.end();
  await browser?.close();
}
