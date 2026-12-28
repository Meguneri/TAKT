// Real loopback HTTP and service worker. No accounts, push providers or deployment credentials.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {closeSync, mkdtempSync, openSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser,resolveAuditPython} from './audit-python.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dir = mkdtempSync(join(tmpdir(),'takt-pwa-'));
const listener = createServer();
listener.listen(0,'127.0.0.1');
await once(listener,'listening');
const port = String(listener.address().port);
listener.close();
await once(listener,'close');
const base = 'http://127.0.0.1:' + port;
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(TAKT_|GOOGLE_|OPENAI_|GIPHY_)/.test(key)));
Object.assign(env,{PORT:port,TAKT_HOST:'127.0.0.1',TAKT_AUDIT_FIXTURE:dir,TAKT_DATABASE:join(dir,'audit.sqlite3'),
  TAKT_UPLOAD_FOLDER:join(dir,'uploads'),TAKT_BACKUP_FOLDER:join(dir,'backup'),TAKT_COOKIE_SECURE:'0',TAKT_PRODUCTION:'0',
  TAKT_DEMO_MODE:'1',TAKT_FEEDS_ENABLED:'0',TAKT_FEEDS_POLLING_ENABLED:'0',TAKT_BREACH_CHECK:'0',TAKT_STUN_URLS:'',
  TAKT_RELEASE:'qa-first',TAKT_SECRET_KEY:randomBytes(32).toString('hex')});
let server;
async function start(version='qa-first') {
  const log = openSync(join(dir,'server.log'),'a',0o600);
  server = spawn(resolveAuditPython(root),['-I','-B','scripts/run-pwa-audit-server.py'],{
    cwd:root,env:{...env,TAKT_RELEASE:version},stdio:['pipe',log,log]});
  closeSync(log);
  // Flask has to import the whole application on each cold restart. Keep
  // this fixture budget separate from the page and worker assertions.
  const deadline = Date.now()+30000;
  while (Date.now()<deadline) {
    assert.equal(server.exitCode,null);
    assert.equal(server.signalCode,null);
    try { if ((await fetch(base+'/api/version',{signal:AbortSignal.timeout(2000)})).ok) return; } catch {}
    await pause(100);
  }
  throw new Error('Local audit server did not start');
}
async function stop() {
  if (server?.exitCode !== null) return;
  server.stdin.end();
  await once(server,'exit');
}
const release = async step => assert.ok((await fetch(base+'/__audit/pwa/'+step,{method:'POST'})).ok);
const shellRequests = () => fetch(base+'/__audit/pwa/shell').then(r=>r.json());
const registrations = () => fetch(base+'/__audit/pwa').then(r=>r.json());
const device = 'takt-pwa-browser-0123456789';
const chat = '.view-card[data-chat-id="1"]';
const editor = '[data-message-input]';
let context, page;
const errors = [];
const action = name => page.locator('[data-action="'+name+'"]').first().evaluate(button=>button.click());
// This Playwright version tests a predicate before awaiting its result, so
// waitForFunction(async () => false) can resolve on the first poll.
async function waitForStoredState(page, expected, timeout=15000) {
  const deadline = Date.now() + timeout;
  let actual;
  do {
    actual = await page.evaluate(async () => {
      const sw = navigator.serviceWorker;
      const [registration, shell, owner] = await Promise.all([
        sw.getRegistration(),
        caches.match('/?source=offline-shell',{cacheName:'takt-public-shell-v1'}),
        caches.match('/__takt/push-account',{cacheName:'takt-push-deliveries-v1'}),
      ]);
      const version = worker => worker && new URL(worker.scriptURL).searchParams.get('v');
      return {
        shell:shell?.headers.get('x-takt-offline-shell'), owner:owner && await owner.json(),
        controller:version(sw.controller), active:version(registration?.active), status:registration?.active?.state,
        installing:version(registration?.installing), waiting:version(registration?.waiting),
      };
    });
    if (Object.entries(expected).every(([key, value]) => actual[key] === value)) return;
    await pause(100);
  } while (Date.now() < deadline);
  assert.fail('Expected ' + JSON.stringify(expected) + ', observed ' + JSON.stringify(actual));
}
const waitForOwner = (page, owner) => waitForStoredState(page, {owner});
// Shell downloads have their own 20 s deadline. Also allow Chromium to
// finish installing, activate the worker and claim the existing client.
const waitForRelease = (page, version) => waitForStoredState(page, {
  controller:version, active:version, status:'activated', shell:version, installing:null, waiting:null,
},30000);
const shellEntries = page => page.evaluate(async()=>{
  const cache=await caches.open('takt-public-shell-v1');
  return (await cache.keys()).map(entry=>entry.url).sort();
});
async function checkChat(page, version, draft) {
  await page.waitForFunction(value=>document.querySelector('#messenger-app')?.dataset.release===value
    && document.documentElement.dataset.auditScript===value
    && getComputedStyle(document.documentElement).getPropertyValue('--takt-audit-style').trim()===value,version);
  await page.locator(chat).waitFor({state:'attached'});
  if (!await page.locator(editor).isVisible()) await page.locator(chat).click();
  if (draft!==undefined) await page.waitForFunction(text=>document.querySelector('[data-message-input]')?.value===text,draft);
  await page.locator(editor).waitFor();
}
async function acceptUpdate(page, width, draft, previous, version) {
  await page.waitForFunction(()=>Boolean(document.querySelector('[data-update-banner]:not([hidden])')));
  assert.equal(await page.locator(editor).evaluate(input=>input.value),draft);
  assert.equal(await page.locator('#messenger-app').getAttribute('data-release'),previous);
  // The existing mobile design reserves the update strip for the chat list.
  if (width<800) await page.locator('[data-action="mobile-back"]').click();
  await page.locator('[data-action="reload-app"]:visible').first().click();
  await checkChat(page,version,draft);
  await waitForRelease(page,version);
}
async function switchThroughMenu(page, width) {
  const firstDraft = await page.locator(editor).evaluate(element => element.value);
  assert.ok(firstDraft);
  for (const [username, id, expected] of [['anton', 2, ''], ['alexey', 1, firstDraft]]) {
    if (width < 800) {
      await page.locator('[data-action="mobile-back"]').click();
      await page.locator('.mobile-settings-button').click();
      await page.locator('[data-settings-dialog] [data-action="switch-account"]').click();
    } else {
      await page.locator('[data-action="profile"]').click();
      await page.locator('[data-profile-popover] [data-action="switch-account"]').click();
    }
    await page.locator('[data-cancel-account-switch]').waitFor();
    // Wait for the menu's deferred focus before filling the second field.
    await page.locator('[data-auth-form] [name="username"]:focus').waitFor();
    await page.locator('[data-auth-form] [name="username"]').fill(username);
    await page.locator('[data-auth-form] [name="password"]').fill('demo12345');
    const [login] = await Promise.all([
      page.waitForResponse(base+'/api/auth/login'),
      page.locator('[data-auth-submit]').click(),
    ]);
    assert.equal(login.status(),200);
    await waitForOwner(page,id);
    await page.waitForFunction(id=>localStorage.getItem('takt.startup.account.v1')===String(id), id);
    await page.locator(chat).click();
    await page.locator(editor).waitFor();
    assert.equal(await page.locator(editor).evaluate(element => element.value),expected);
    assert.equal(await page.locator('[data-auth-submit]').isVisible(),false);
  }
  console.log('Verified account menu, isolated drafts and return to first account at', width);
}
async function verifyReplacedCookie(context, page) {
  const text = 'Локальный черновик прежнего профиля';
  await page.locator(editor).fill(text);
  await page.waitForFunction(text => JSON.parse(localStorage.getItem('takt.composer.text.1:1') || '{}').body === text, text);
  // Simulate another tab replacing the cookie while this tab is suspended.
  // A request through the shared cookie jar generates no storage event.
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})));
  const replacement = await context.request.post(base+'/api/auth/login', {
    headers:{'X-Takt-Device-Id':device}, data:{username:'anton',password:'demo12345'},
  });
  assert.equal(replacement.status(),200);
  const writes = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.endsWith('/draft') && request.method() !== 'GET') writes.push(request.method());
  });
  let verifiedAfterTimer = false;
  await page.route('**/api/state', async route => {
    await pause(700); // Let an armed timer fire before the account is verified.
    verifiedAfterTimer = true;
    await route.continue();
  }, {times:1});
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
  await page.locator('[data-auth-submit]').waitFor();
  assert.equal(await page.locator('[data-cancel-account-switch]').isVisible(),false);
  assert.equal(await page.locator('[data-auth-form] [name="password"]').inputValue(),'');
  await pause(650); // Include the entire delayed draft-save interval.
  const state = await (await context.request.get(base+'/api/state',{headers:{'X-Takt-Device-Id':device}})).json();
  assert.equal(state.current_user.id,2);
  assert.equal(verifiedAfterTimer,true);
  assert.ok(!state.drafts.some(draft=>draft.body===text));
  assert.deepEqual(writes,[]);
  assert.equal(await page.locator(editor).evaluate(element=>element.value),'');
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('takt.composer.text.1:1')).body),text);
  console.log('Verified a cookie change without a storage event keeps the draft on its original device and account');
}
async function pushAndSwitch(context, page) {
  await waitForOwner(page,1);
  const cdp = await context.newCDPSession(page);
  let registrationId;
  cdp.on('ServiceWorker.workerRegistrationUpdated', ({registrations}) => {
    const active = registrations.find(entry => entry.scopeURL === base+'/' && !entry.isDeleted);
    if (active) registrationId = active.registrationId;
  });
  await cdp.send('ServiceWorker.enable');
  for(let n=0;n<30 && !registrationId;n++) await pause(50);
  assert.ok(registrationId);
  const deliver = user => cdp.send('ServiceWorker.deliverPushMessage', {origin:base,registrationId,
    data:JSON.stringify({type:'message',user_id:user,chat_id:1,message_id:401,force_show:true,title:'Fixture '+user,body:'Receiver '+user})});
  const controller = await page.evaluate(()=>navigator.serviceWorker.controller.scriptURL);
  const worker = context.serviceWorkers().find(w => w.url()===controller);
  assert.ok(worker);
  await worker.evaluate(()=>{
    // Some headless notification centres dismiss alerts immediately. Observe
    // successful completion of the actual browser API, not desktop dwell time.
    const show = self.registration.showNotification.bind(self.registration);
    self.observedPosts = [];
    self.registration.showNotification = async (title,options)=>{
      const result = await show(title,options);
      self.observedPosts.push(title);
      return result;
    };
  });
  async function expectPosts(expected) {
    for(let n=0;n<40;n++) {
      const posted = await worker.evaluate(()=>self.observedPosts);
      if (posted.length >= expected.length) {assert.deepEqual(posted,expected);return;}
      await pause(50);
    }
    throw new Error('Browser did not post the expected notification');
  }
  const notifications = () => page.evaluate(async()=>(await (await navigator.serviceWorker.ready).getNotifications())
    .map(notification=>notification.title));
  await deliver(1);
  await expectPosts(['Fixture 1']);
  await page.evaluate(()=>{localStorage.removeItem('fixture.endpoint');window.dispatchEvent(new Event('online'));});
  await page.waitForFunction(()=>localStorage.getItem('fixture.endpoint'));
  await page.route('**/api/auth/logout',route=>route.fulfill({status:503,json:{error:'Offline fixture'}}),{times:1});
  await action('logout');
  await page.locator('[data-toast-copy]').filter({hasText:'Offline fixture'}).waitFor();
  assert.equal(await page.evaluate(()=>localStorage.getItem('takt.startup.account.v1')),'1');
  await waitForOwner(page,1);
  await action('switch-account');
  await page.locator('[data-cancel-account-switch]').waitFor();
  await page.route('**/api/auth/login',route=>route.abort('internetdisconnected'),{times:1});
  await page.locator('[data-auth-form] [name="username"]').fill('anton');
  await page.locator('[data-auth-form] [name="password"]').fill('demo12345');
  await page.locator('[data-auth-submit]').click();
  await page.locator('[data-auth-error]').waitFor();
  await waitForOwner(page,1);
  await page.locator('[data-cancel-account-switch]').click();
  await page.waitForFunction(()=>localStorage.getItem('takt.startup.account.v1')==='1');
  await action('logout');
  await page.locator('[data-auth-submit]').waitFor();
  await waitForOwner(page,0);
  assert.deepEqual(await registrations(),[]);
  await deliver(1);
  assert.deepEqual(await notifications(),[]);
  assert.equal(await page.evaluate(()=>localStorage.getItem('takt.startup.account.v1')),null);
  await page.locator('[data-auth-form] [name="username"]').fill('anton');
  await page.locator('[data-auth-form] [name="password"]').fill('demo12345');
  await page.locator('[data-auth-submit]').click();
  await waitForOwner(page,2);
  await page.waitForFunction(()=>localStorage.getItem('takt.startup.account.v1')==='2');
  await deliver(1);
  await deliver(2);
  await expectPosts(['Fixture 1','Fixture 2']);
  await action('notifications');
  const toggle = page.locator('[data-notification-toggle]');
  await toggle.click();
  await waitForOwner(page,0);
  await page.reload({waitUntil:'domcontentloaded'});
  await page.locator(chat).waitFor({state:'attached'});
  await page.waitForFunction(()=>!document.querySelector('#messenger-app')?.classList.contains('is-booting'));
  assert.deepEqual(await registrations(),[]);
  await release('legacy');
  await page.reload({waitUntil:'domcontentloaded'});
  await page.locator(chat).click();
  await page.locator(editor).waitFor();
  assert.equal(await page.locator(editor).evaluate(input=>input.value),'');
  assert.equal(await page.locator('[data-update-banner]:visible').count(),0);
  assert.deepEqual(await registrations(),[]);
  await action('logout');
  await page.locator('[data-auth-submit]').waitFor();
  await stop();
  await context.setOffline(true);
  await page.reload({waitUntil:'domcontentloaded'});
  // With no authenticated snapshot, an unreachable session endpoint must
  // offer a retry without assuming either login or logout.
  const retry = page.locator('[data-action="retry-startup"]');
  await retry.waitFor();
  assert.equal(await page.locator(chat).count(),0);
  assert.equal(await page.evaluate(()=>localStorage.getItem('takt.startup.account.v1')),null);
  await start('qa-second');
  await context.setOffline(false);
  await retry.click();
  await page.locator('[data-auth-submit]').waitFor();
  assert.equal(await page.locator(chat).count(),0);
  console.log('Verified local push, failed and completed logout/switch, opt-out, older API and signed-out offline reload');
}
async function openBrowser(width) {
  context = await chromium.launchPersistentContext(join(dir,'profile-'+width), {
    executablePath:resolveAuditBrowser(),headless:true,
    viewport:{width,height:800},isMobile:width<800,hasTouch:width<800,
    args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  });
  context.setDefaultTimeout(15000);
  await context.route('**/*',route=>new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  await context.grantPermissions(['notifications'],{origin:base});
  await context.addInitScript(device=>{
    localStorage.setItem('takt.device.id',device);
    // Keep PushManager itself off the network. Subscription storage, session
    // cookies, server registration, SW activation and fetches remain real.
    const subscription = () => {
      const endpoint = localStorage.getItem('fixture.endpoint');
      return endpoint ? {endpoint,options:{applicationServerKey:new Uint8Array([1,2,3,4]).buffer},
        toJSON:()=>({endpoint,keys:{p256dh:'F'.repeat(88),auth:'A'.repeat(23)}}),
        unsubscribe:async()=>{localStorage.removeItem('fixture.endpoint');return true;}} : null;
    };
    const manager = {getSubscription:async()=>subscription(),subscribe:async()=>{
      localStorage.setItem('fixture.endpoint','https://fcm.googleapis.com/fcm/send/isolated-'+device);
      return subscription();
    }};
    Object.defineProperty(ServiceWorkerRegistration.prototype,'pushManager',{get:()=>manager});
  },device);
  page = context.pages()[0] || await context.newPage();
  page.on('pageerror',err=>errors.push(err.message.slice(0,140)));
}
try {
  await start();
  for (const width of [1280,390]) {
    await release('initial');
    await openBrowser(width);
    const login = await context.request.post(base+'/api/auth/demo',{headers:{'X-Takt-Device-Id':device}});
    assert.equal(login.status(),200);
    await page.goto(base+'/?source=installed',{waitUntil:'domcontentloaded'});
    await page.locator(chat).click();
    await page.waitForFunction(()=>localStorage.getItem('takt.startup.account.v1')==='1');
    await waitForStoredState(page,{controller:'qa-first',active:'qa-first',status:'activated',shell:undefined});
    assert.deepEqual(await shellRequests(),{templates:1,errors:1});
    await release('first');
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await waitForRelease(page,'qa-first');
    assert.deepEqual(await shellRequests(),{templates:2,errors:1});
    // A warm launch must not fetch the complete bundle again.
    await page.reload({waitUntil:'domcontentloaded'});
    await checkChat(page,'qa-first');
    const resources=await page.evaluate(async()=>{
      const shell=await caches.open('takt-public-shell-v1');
      const entries=(await shell.keys()).map(r=>r.url);
      const manifest = await (await fetch(document.querySelector('link[rel="manifest"]').href)).json();
      const images = await Promise.all(manifest.icons.map(async icon=>{
        const item = await fetch(new URL(icon.src,document.querySelector('link[rel="manifest"]').href));
        return item.ok && item.headers.get('content-type')?.startsWith('image/');
      }));
      return {count:entries.length,images,all: [...document.querySelectorAll('script[src],link[rel="stylesheet"]')]
        .every(node=>entries.includes(node.src || node.href)),private: entries.some(url=>url.includes('/api/'))};
    });
    assert.ok(resources.all && !resources.private && resources.images.every(Boolean), JSON.stringify(resources));
    assert.equal((await registrations()).length,1);
    const draft = 'Сохраняю при обновлении ' + width;
    await page.locator(editor).fill(draft);
    if (width===1280) {
      // Headers arrive now. The body stays open until the next worker controls the page.
      const status = await page.evaluate(async () => (await fetch('/static/qa-delayed.js?v=qa-first')).status);
      assert.equal(status,200);
    }
    const legacy = width===1280 ? 'legacy' : 'legacy405';
    await release(legacy);
    await Promise.all([
      page.waitForResponse(r=>r.url().startsWith(base+'/api/version?t=') && r.status()===(width===1280 ? 404 : 405)),
      page.waitForResponse(r=>r.url()===base+'/api/session' && r.ok()),
      page.evaluate(()=>window.dispatchEvent(new Event('online'))),
    ]);
    assert.deepEqual(await shellRequests(),{templates:2,errors:1});
    await acceptUpdate(page,width,draft,'qa-first','qa-'+legacy);
    // Only now let the server finish the outstanding desktop asset.
    await release('second');
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    await acceptUpdate(page,width,draft,'qa-'+legacy,'qa-second');
    const before = await shellEntries(page);
    assert.equal(before.length,resources.count);
    await release('incomplete');
    await page.evaluate(()=>navigator.serviceWorker.register('/service-worker.js?v=qa-incomplete',
      {scope:'/',updateViaCache:'none'}).then(()=>true));
    await waitForRelease(page,'qa-second');
    assert.equal((await shellRequests()).errors,2);
    assert.deepEqual(await shellEntries(page),before);
    // Page-level network emulation can leave worker fetches online.
    await stop();
    await context.setOffline(true);
    const offline = await page.reload({waitUntil:'domcontentloaded'});
    assert.equal(offline.headers()['x-takt-offline-shell'],'qa-second');
    await checkChat(page,'qa-second',draft);
    // A real browser and backend restart, same profile, same release and
    // worker URL. A repaired stylesheet must reach both the page and the cache.
    await context.close();
    await start('qa-incomplete');
    await openBrowser(width);
    await page.goto(base+'/?source=installed',{waitUntil:'domcontentloaded'});
    await checkChat(page,'qa-incomplete',draft);
    await waitForRelease(page,'qa-incomplete');
    assert.deepEqual(await shellEntries(page),before.map(url=>url.replace('v=qa-second','v=qa-incomplete')));
    await stop();
    await context.setOffline(true);
    const repaired = await page.reload({waitUntil:'domcontentloaded'});
    assert.equal(repaired.headers()['x-takt-offline-shell'],'qa-incomplete');
    await checkChat(page,'qa-incomplete',draft);
    await start('qa-incomplete');
    await context.setOffline(false);
    await page.waitForFunction(()=>!document.querySelector('#messenger-app')?.classList.contains('is-connection-lost'));
    assert.deepEqual(errors,[]);
    console.log('Verified',width,resources.count,'shell entries, old API, draft, incomplete rollout and JS/CSS after restart and offline');
    await switchThroughMenu(page,width);
    if (width===1280) await verifyReplacedCookie(context,page);
    if (width===390) await pushAndSwitch(context,page);
    assert.deepEqual(errors,[]);
    await context.close();
  }
} catch (error) {
  console.error('See',dir,errors);
  if (page && !page.isClosed()) console.error(await page.evaluate(async()=>({
    release:document.querySelector('#messenger-app')?.dataset.release,classes:document.querySelector('#messenger-app')?.className,
    editor:document.querySelector('[data-message-input]')?.value?.length,sw:navigator.serviceWorker.controller?.scriptURL,
    caches:await caches.keys(), notifications:Notification.permission,
  })).catch(()=>null));
  throw error;
} finally {
  await stop();
  await context?.close();
}
