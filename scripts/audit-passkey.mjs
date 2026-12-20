// An isolated Flask account and Chromium's virtual authenticator. No live OAuth or DNS.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {createServer} from 'node:net';
import {chromium} from 'playwright-core';
import {resolveAuditPython, resolveAuditBrowser} from './audit-python.mjs';

const socket=createServer();
await new Promise(done=>socket.listen(0,'127.0.0.1',done));
const port=socket.address().port;
await new Promise(done=>socket.close(done));
const base='http://127.0.0.1:'+port;
const origin='https://takt.test';
const root=process.cwd();
const out=resolve(root,'output/ui-audit','passkey-'+Date.now());
mkdirSync(out,{recursive:true});
const server=spawn(resolveAuditPython(root),['scripts/run-audit-server.py'],{cwd:root,env:{
  ...process.env, TAKT_AUDIT_FIXTURE:out,TAKT_DATABASE:resolve(out,'audit.sqlite3'),TAKT_UPLOAD_FOLDER:resolve(out,'uploads'),
  TAKT_BACKUP_FOLDER:resolve(out,'backups'),TAKT_DEMO_MODE:'0',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0',
  TAKT_FEEDS_ENABLED:'0',TAKT_FEEDS_POLLING_ENABLED:'0',TAKT_SECRET_KEY:'isolated-passkey-test',TAKT_HOST:'127.0.0.1',
  PORT:String(port),TAKT_AUTH_ORIGIN:origin,TAKT_BREACH_CHECK:'0',TAKT_GOOGLE_CLIENT_ID:'',TAKT_GOOGLE_CLIENT_SECRET:'',
},stdio:['pipe','ignore','inherit']});
let browser;
try {
  for (let i=0;i<150;i++) {
    assert.equal(server.exitCode,null);
    try {if ((await fetch(base+'/api/version')).ok) break;} catch {}
    await new Promise(done=>setTimeout(done,100));
  }
  browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  const page=await browser.newPage();
  await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Takt</title>'}));
  await page.goto(origin);
  const cdp=await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator',{options:{
    protocol:'ctap2',transport:'internal',hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true,
  }});
  const client=page.context().request;
  const password='only-in-this-fixture';
  const signup=await client.post(base+'/api/auth/register',{data:{username:'test_keys',display_name:'Test',password}});
  const headers={'X-CSRF-Token':(await signup.json()).csrf_token};
  const manage=async(action,extra={})=>client.post(base+'/api/account/identity',{headers,data:{action,current_password:password,...extra}});
  const start=await (await manage('key-start')).json();
  const key=await page.evaluate(async options=>(await navigator.credentials.create({
    publicKey:PublicKeyCredential.parseCreationOptionsFromJSON(options)
  })).toJSON(), start.options);
  assert.equal((await manage('key-confirm',{ticket:start.ticket,credential:key})).status(),200);
  const fresh=await browser.newContext();
  const flow=await (await fresh.request.post(base+'/api/auth/passkey/start',{data:{}})).json();
  const assertion=await page.evaluate(async options=>(await navigator.credentials.get({
    publicKey:PublicKeyCredential.parseRequestOptionsFromJSON(options)
  })).toJSON(),flow.options);
  const login=()=>fresh.request.post(base+'/api/auth/identity',{data:{method:'key',ticket:flow.ticket,credential:assertion}});
  assert.equal((await (await login()).json()).authenticated,true);
  assert.equal((await login()).status(),400);
  assert.equal((await manage('key-off')).status(),200);
  console.log('Passkey registration, independent login, single use and removal OK');
} finally {
  server.stdin.end();
  await browser?.close();
}
