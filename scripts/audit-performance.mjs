import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {spawn, spawnSync} from 'node:child_process';
import {existsSync, mkdirSync, writeFileSync, readFileSync, openSync, closeSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:net';
import {resolveAuditPython} from './audit-python.mjs';
import {observeSpoilerClick,settleAuditLayout} from './audit-layout-settled.mjs';
import {capturePreviewValidation} from './audit-preview-cache.mjs';
import {clearSelectionAtReadingPosition} from './audit-chat-interactions.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const output=resolve(process.env.TAKT_AUDIT_OUTPUT || resolve(root,'output/ui-audit',new Date().toISOString().replaceAll(':','-')));
mkdirSync(output,{recursive:true});
const python=resolveAuditPython(root);
const playwright=process.env.TAKT_PLAYWRIGHT_PATH
  ? createRequire(resolve(process.env.TAKT_PLAYWRIGHT_PATH))('playwright')
  : await import('playwright').catch(()=>import('playwright-core'));
const browserCandidates = process.platform === 'win32'
  ? ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe']
  : process.platform === 'darwin'
    ? ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
    : ['/usr/bin/microsoft-edge', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'];
const executable=process.env.TAKT_BROWSER || browserCandidates.find(existsSync);
if (!executable) throw new Error('Release browser is unavailable. Install Edge/Chrome/Chromium or set TAKT_BROWSER to its executable.');
const port=await new Promise(resolvePort=>{const socket=createServer();socket.listen(0,'127.0.0.1',()=>{const port=socket.address().port;socket.close(()=>resolvePort(port));});});
const env={...process.env,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),
  TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),
  TAKT_HOST:'127.0.0.1',PORT:String(port),TAKT_DEMO_MODE:'1',TAKT_PRODUCTION:'0',TAKT_COOKIE_SECURE:'0'};
if(existsSync(env.TAKT_DATABASE)) throw new Error('Use a fresh output directory; existing fixtures are never overwritten.');
const seed=spawnSync(python,[resolve(root,'scripts/seed-performance.py')],{env,cwd:root,encoding:'utf8',windowsHide:true});
if(seed.status!==0) throw new Error(seed.error?.message || seed.stderr || seed.stdout);
const log=openSync(resolve(output,'server.log'),'w');
const server=spawn(python,[resolve(root,'scripts/run-audit-server.py')],{env,cwd:root,stdio:['pipe',log,log],windowsHide:true});
closeSync(log);
const base=`http://127.0.0.1:${port}/`;
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
// Follow the existing Playwright polling cadence. Preserve the raster state
// before a retained poster or crossfade disappears, including on timeouts.
const installPreviewDiagnostics = () => {
  const samples = [];
  window.auditPreviewFrames = ({started, limit}, final = false) => {
    const elapsedMs = Date.now() - started;
    if (!final && (samples.length >= 2 || elapsedMs < (samples.length ? limit : 1000))) return;
    const area = document.querySelector('.message-area');
    const bounds = area?.getBoundingClientRect();
    const tiles = [...area?.querySelectorAll('.attachment-image') || []].map(tile => {
      const rect = tile.getBoundingClientRect();
      return {
        visible: rect.width > 0 && rect.height > 0 && rect.bottom > bounds.top && rect.top < bounds.bottom,
        loading: tile.classList.contains('is-loading'),
        frames: [...tile.querySelectorAll('img')].map(image => ({
          quality: ['thumb', 'display'].includes(image.dataset.previewQuality) ? image.dataset.previewQuality : 'other',
          retained: image.classList.contains('attachment-preview-retained'),
          upgrade: image.classList.contains('attachment-preview-upgrade'),
          complete: image.complete, width: image.naturalWidth, opacity: Number(getComputedStyle(image).opacity),
        })),
      };
    });
    samples.push({elapsedMs, busy: area?.getAttribute('aria-busy') === 'true', tiles});
    if (final) return samples;
  };
};
// Record pending transfers too. Keep neither URLs, tokens nor response bodies.
const watchPreviewTransfers = cdp => {
  const records = new Map();
  const request = ({requestId, request}) => {
    const url = new URL(request.url);
    const asset = /^\/api\/attachments\/(\d+)$/.exec(url.pathname);
    if (url.origin !== new URL(base).origin || !asset) return;
    const variant = url.searchParams.get('preview');
    records.set(requestId, {fixture: Number(asset[1]), variant: ['display', 'thumb'].includes(variant) ? variant : 'other',
      start: Date.now()});
  };
  const response = ({requestId, response}) => {
    const record = records.get(requestId);
    if (record) Object.assign(record, {status: response.status, headersMs: Date.now() - record.start});
  };
  const finish = ({requestId, encodedDataLength}) => {
    const record = records.get(requestId);
    if (record) Object.assign(record, {durationMs: Date.now() - record.start, bytes: encodedDataLength,
      failed: encodedDataLength === undefined});
  };
  const events = [['requestWillBeSent', request], ['responseReceived', response],
    ['loadingFinished', finish], ['loadingFailed', finish]];
  for (const [name, fn] of events) cdp.on('Network.' + name, fn);
  return started => {
    for (const [name, fn] of events) cdp.off('Network.' + name, fn);
    return [...records.values()].map(({start, ...rest}) => ({startMs: start - started, ...rest}));
  };
};
// The first photo can start above the lazy-load margin. Time what is
// visible on open, then reveal every other photo and require full previews.
// This version of Playwright treats a returned Promise as a truthy predicate
// before its value is known. Await decode and repeat failed samples in-page.
const visiblePreviewsReady = async ({display = false, all, index, messageId, started, limit, timeout = 0}) => {
  const check = async () => {
    if (started) window.auditPreviewFrames({started, limit});
    const area = document.querySelector('.message-area');
    if (!area || area.getAttribute('aria-busy') === 'true') return false;
    // Reconciliation may retain the provisional row's decoded poster while a
    // new primary frame loads. Count photo tiles, never temporary image layers.
    const tiles = [...area.querySelectorAll('.attachment-image')];
    if (tiles.length !== 4) return false;
    const clip = (tile, image = tile) => {
      const a = area.getBoundingClientRect(), b = tile.getBoundingClientRect(), r = image.getBoundingClientRect();
      const left = Math.max(0, a.left, b.left, r.left), top = Math.max(0, a.top, b.top, r.top);
      const right = Math.min(innerWidth, a.right, b.right, r.right), bottom = Math.min(innerHeight, a.bottom, b.bottom, r.bottom);
      return right > left && bottom > top && {x:(left + right) / 2, y:(top + bottom) / 2};
    };
    const selected = tiles.filter((tile, i) => {
      if (messageId != null) return tile.closest('[data-message-id]')?.dataset.messageId === messageId;
      if (index != null) return i === index;
      return all || clip(tile);
    });
    if (!selected.length) return false;
    const primary = 'img:not(.attachment-preview-upgrade):not(.attachment-preview-retained)';
    const images = selected.map(tile => tile.querySelector(primary));
    if (images.some(image => !image?.complete || !image.naturalWidth || !image.naturalHeight
      || (display && (image.dataset.previewQuality !== 'display' || image.naturalWidth <= 96)))) return false;
    try { await Promise.all(images.map(image => image.decode())); } catch { return false; }
    for (const [i, tile] of selected.entries()) {
      const image = images[i];
      if (!image.isConnected || tile.querySelector(primary) !== image || tile.matches('.is-loading,.is-unavailable')) return false;
      if (all && !clip(tile)) continue; // Recovery also requires every offscreen display to decode.
      const point = clip(tile, image);
      const style = getComputedStyle(image);
      if (!point || style.visibility !== 'visible' || Number(style.opacity) < .99
        || !image.checkVisibility({checkOpacity:true, checkVisibilityCSS:true})) return false;
      const hit = document.elementFromPoint(point.x, point.y);
      if (hit !== image && hit !== image.parentElement) return false;
      // Retained frames ignore hit testing. The same decoded raster is harmless,
      // but a different opaque poster must not mask a supposedly ready display.
      for (const overlay of tile.querySelectorAll('.attachment-preview-retained,.attachment-preview-upgrade')) {
        if (overlay.currentSrc !== image.currentSrc && clip(tile, overlay)
          && getComputedStyle(overlay).visibility === 'visible' && Number(getComputedStyle(overlay).opacity) > .01) return false;
      }
    }
    return selected.length;
  };
  if (!timeout) return check();
  return new Promise((resolve, reject) => {
    let finished = false;
    const timer = setTimeout(() => {
      finished = true;
      reject(new Error('Visible preview did not decode within ' + timeout + ' ms'));
    }, timeout);
    const sample = async () => {
      if (finished) return;
      try {
        const count = await check();
        if (finished) return;
        if (!count) { requestAnimationFrame(sample); return; }
        clearTimeout(timer);
        resolve(count);
      } catch (error) {
        clearTimeout(timer);
        reject(error);
      }
    };
    void sample();
  });
};
// Programmatic scrolling alone doesn't detach from the live edge. An online
// refresh or a decoded preview can otherwise take us back to the last photo.
const readEarlierPhotos = page => page.locator('.message-area').evaluate(area =>
  area.dispatchEvent(new WheelEvent('wheel', {deltaY:-300,bubbles:true})));
const revealForReconnect = async (page, id) => {
  await readEarlierPhotos(page);
  const retry = page.locator(`.message-area [data-message-id="${id}"] .attachment-image.is-unavailable .media-load-retry`);
  await retry.scrollIntoViewIfNeeded({timeout:5000});
  const inView = await retry.evaluate(button => {
    const area = button.closest('.message-area').getBoundingClientRect(), r = button.getBoundingClientRect();
    return Math.min(innerHeight, area.bottom, r.bottom) > Math.max(0, area.top, r.top)
      && Math.min(innerWidth, area.right, r.right) > Math.max(0, area.left, r.left);
  });
  if (!inView) throw new Error('Retry button outside the conversation before reconnect');
};
const revealPreviews = async (page, timeout) => {
  const photos = page.locator('.message-area .attachment-image');
  await readEarlierPhotos(page);
  for (let index = 3; index >= 0; --index) {
    await photos.nth(index).scrollIntoViewIfNeeded({timeout});
    await page.evaluate(visiblePreviewsReady, {display:true, index, timeout});
  }
  assert.equal(await photos.count(), 4);
};
const replaceEditorText=async(page,editor,text)=>{
  await editor.focus();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Backspace');
  await page.keyboard.insertText(text);
};
let browser,peerBrowser;
const report={at:new Date().toISOString(),scenarios:[]};
const anchor=page=>page.evaluate(()=>{const area=document.querySelector('.message-area'),rect=area.getBoundingClientRect();
  const row=[...area.querySelectorAll('.message-row:not(.is-window-retained)')].find(row=>row.getBoundingClientRect().bottom>rect.top+1 && row.getBoundingClientRect().top<rect.bottom);
  return row?{id:row.dataset.messageId,offset:row.getBoundingClientRect().top-rect.top}:null;});
// History reconciliation can replace the row while Playwright waits for a
// stable element. Resolve and scroll the live avatar in one browser turn.
const revealGroupAvatar=selector=>{
  const area=document.querySelector('.message-area');
  if(!area || area.getAttribute('aria-busy')==='true') return false;
  const avatar=Array.from(area.querySelectorAll(selector)).at(-1);
  if(!avatar || !avatar.getClientRects().length) return false;
  avatar.scrollIntoView({block:'nearest',behavior:'instant'});
  const box=avatar.getBoundingClientRect(),view=area.getBoundingClientRect();
  return box.bottom>view.top && box.top<view.bottom;
};
const inspectPeerAvatar=async(page,locator,expectedUserId,label)=>{
  await locator.waitFor({state:'attached',timeout:15000});
  const selector=await locator.evaluate(node=>{
    node.dataset.p0AvatarProbe=crypto.randomUUID();
    return `[data-p0-avatar-probe="${node.dataset.p0AvatarProbe}"]`;
  });
  await page.waitForFunction(selector=>{
    const state=document.querySelector(selector)?.dataset.avatarState;
    return state&&state!=='loading';
  },selector,{timeout:15000}).catch(()=>{});
  const diagnostic=await locator.evaluate(async(node,{expected,label})=>{
    const image=node.querySelector('img'),source=node.dataset.avatarValue||'';
    let decoded=false,decodeError='';
    try {await image?.decode();decoded=Boolean(image);} catch(error) {decodeError=String(error?.message||error);}
    let status=0,mime='',size=0,requestError='';
    try {
      const response=await fetch(source,{cache:'no-store',credentials:'include'});
      status=response.status;mime=response.headers.get('content-type')||'';
      const blob=await response.blob();size=blob.size;
    } catch(error) {requestError=String(error?.message||error);}
    const rect=image?.getBoundingClientRect(),style=image?getComputedStyle(image):null;
    let reportedSource=source;
    try {const url=new URL(source,location.href);url.searchParams.delete('__takt_native_token');reportedSource=url.href;} catch {}
    return {label,expected,sourceUserId:Number(node.dataset.avatarUserId||0),source:reportedSource,state:node.dataset.avatarState,
      status,mime,size,decoded,decodeError,requestError,natural:[image?.naturalWidth||0,image?.naturalHeight||0],
      visible:Boolean(rect&&style&&rect.width>0&&rect.height>0&&style.display!=='none'&&style.visibility!=='hidden'&&Number(style.opacity)!==0)};
  },{expected:expectedUserId,label});
  assert.equal(diagnostic.sourceUserId,expectedUserId,`${label}: wrong avatar owner ${JSON.stringify(diagnostic)}`);
  assert.equal(diagnostic.state,'visible',`${label}: avatar did not reach visible state ${JSON.stringify(diagnostic)}`);
  assert.equal(diagnostic.status,200,`${label}: avatar HTTP request failed ${JSON.stringify(diagnostic)}`);
  assert.match(diagnostic.mime,/^image\//i,`${label}: avatar MIME is not an image ${JSON.stringify(diagnostic)}`);
  assert.ok(diagnostic.size>0,`${label}: avatar response is empty ${JSON.stringify(diagnostic)}`);
  assert.equal(diagnostic.decoded,true,`${label}: avatar decode failed ${JSON.stringify(diagnostic)}`);
  assert.equal(diagnostic.visible,true,`${label}: decoded avatar is not visibly rendered ${JSON.stringify(diagnostic)}`);
  await locator.evaluate(node=>delete node.dataset.p0AvatarProbe);
  return diagnostic;
};
const closeAuditSurface = async (surface) => {
  if (!surface) return;
  let timer;
  try {
    await Promise.race([surface.close(), new Promise(done => {
      timer = setTimeout(() => { report.closeTimeouts = (report.closeTimeouts || 0) + 1; done(); }, 5000);
    })]);
  } finally { clearTimeout(timer); }
};
try {
  for(let attempt=0;attempt<100;attempt++){try{if((await fetch(base+'api/version')).ok)break;}catch{}if(server.exitCode!==null)throw new Error('Audit server exited');await delay(100);}
  browser=await playwright.chromium.launch({
    executablePath:executable,
    headless:true,
    // The audit deliberately keeps two complete clients alive. Windows Edge
    // otherwise freezes IndexedDB/timers in the background renderer while the
    // foreground client is CPU-throttled, which can strand the peer on boot.
    args:['--disable-background-timer-throttling','--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding'],
  });
  // A distinct process models another device and cannot inherit the primary
  // page's deliberate mobile CPU throttling on Windows Edge.
  peerBrowser=await playwright.chromium.launch({
    executablePath:executable,headless:true,
    args:['--disable-background-timer-throttling','--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding'],
  });
  report.browser=browser.version();
  if(process.env.TAKT_AUDIT_CONTROLS_ONLY !== '1') {
  for(const [name,width,height,cpu] of [['desktop',1440,900,1],['mobile',390,844,4]]) {
    const context=await browser.newContext({viewport:{width,height},isMobile:name==='mobile',hasTouch:name==='mobile',serviceWorkers:'block'});
    await context.request.post(base+'api/auth/demo');
    await context.addInitScript(()=>{
      localStorage.setItem('takt.theme','dark');
      window.auditTasks=[];window.auditErrors=[];window.auditNativeConfirmCalls=0;
      window.confirm=()=>{window.auditNativeConfirmCalls+=1;return false;};
      const originalFetch=window.fetch.bind(window);let abortRealtimeOnce=true;
      window.fetch=(input,options)=>{
        if(abortRealtimeOnce&&String(input).includes('/api/events?')){
          abortRealtimeOnce=false;window.auditRealtimeAbortInjected=true;
          return Promise.reject(new DOMException('Synthetic suspended transport','AbortError'));
        }
        return originalFetch(input,options);
      };
      new PerformanceObserver(list=>window.auditTasks.push(...list.getEntries().map(e=>({start:e.startTime,duration:e.duration})))).observe({type:'longtask',buffered:true});
      window.addEventListener('error',event=>window.auditErrors.push(event.message));
    });
    const page=await context.newPage(),cdp=await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate',{rate:cpu});
    const result={name,viewport:[width,height],cpu};report.scenarios.push(result);
    await page.goto(base,{waitUntil:'domcontentloaded',timeout:60000});
    result.peerAvatars=[];
    result.peerAvatars.push(await inspectPeerAvatar(page,page.locator('.view-card[data-chat-id="1"] > .avatar'),2,`${name}:chat-list`));
    const historyResponse=page.waitForResponse(response=>{
      const url=new URL(response.url());
      return url.pathname==='/api/chats/1/messages'&&url.searchParams.get('read')==='1';
    });
    const historyStarted=Date.now();
    await page.locator('.view-card[data-chat-id="1"]').click();
    const history=await historyResponse;
    assert.equal(history.status(),200,`${name}: opening history failed`);
    assert.equal(new URL(history.url()).searchParams.get('limit'),'80',`${name}: opening history was unbounded`);
    assert.ok((await history.json()).messages.length<=80,`${name}: server exceeded the opening page`);
    await page.waitForFunction(()=>document.querySelector('.message-area')?.getAttribute('aria-busy')!=='true');
    result.chatHistoryReadyMs=Date.now()-historyStarted;
    assert.ok(result.chatHistoryReadyMs<10000,`${name}: opening history took ${result.chatHistoryReadyMs} ms`);
    await page.waitForSelector('.message-row');await delay(400);
    result.peerAvatars.push(await inspectPeerAvatar(page,page.locator('.chat-header .avatar'),2,`${name}:chat-header`));
    for (const [sender, ownerId] of [['incoming', 2], ['outgoing', 1]]) {
      const rows=page.locator(`.message-area .is-direct.${sender}`);
      // The previous viewport added 23 incoming messages. A correctly
      // bounded initial viewport may not yet contain the other sender.
      for(let attempt=0;attempt<20 && !(await rows.count());attempt++){
        await page.locator('.message-area').evaluate(area=>{area.scrollTop=Math.max(0,area.scrollTop-area.clientHeight);});
        await delay(180);
      }
      await rows.locator('.message-bubble').first().waitFor({timeout:3000});
      assert.equal(await rows.locator('.message-author').count(),0);
      if (name==='mobile') {
        assert.equal(await rows.locator('.message-author-avatar:visible').count(),0);
      } else {
        const avatar=rows.locator('.message-author-avatar').last();
        result.peerAvatars.push(await inspectPeerAvatar(page, avatar, ownerId, `${name}:direct-${sender}`));
      }
    }
    await page.locator('.message-area').evaluate(area=>{area.scrollTop=area.scrollHeight;});
    // Keep the direct chat scroll and measurements intact while checking groups.
    const groupPage=await context.newPage();
    try {
      await groupPage.goto(base,{waitUntil:'domcontentloaded',timeout:60000});
      await groupPage.locator('.view-card[data-chat-id="2"]').click();
      const peerSelector='.message-author-avatar[data-avatar-expected-user-id="3"]';
      const peerMessageAvatar=groupPage.locator('.message-area').locator(peerSelector).last();
      if (name==='mobile') {
        await groupPage.locator('.message-area .message-author[data-action="open-peer-profile"]').first().waitFor({timeout:15000});
        assert.equal(await groupPage.locator('.message-area .message-author-avatar:visible').count(),0);
      } else {
        await groupPage.waitForFunction(revealGroupAvatar,peerSelector,{timeout:15000});
        result.peerAvatars.push(await inspectPeerAvatar(groupPage,peerMessageAvatar,3,`${name}:peer-message`));
      }
      result.loadedMessageAvatars=await groupPage.locator('.message-area .message-author-avatar[data-avatar-expected-user-id="3"] img:visible').count();
    } finally {
      await groupPage.close();
    }
    await page.locator('.chat-profile-trigger').click();
    result.peerAvatars.push(await inspectPeerAvatar(page,page.locator('[data-peer-profile-avatar]'),2,`${name}:peer-profile`));
    await page.keyboard.press('Escape');
    if(name==='mobile') {
      const messageSwipePoint=await page.evaluate(()=>{
        const area=document.querySelector('.message-area'),areaRect=area.getBoundingClientRect();
        const row=[...area.querySelectorAll('.message-row[data-message-id]')]
          .find(candidate=>{
            const rect=candidate.getBoundingClientRect();
            return !candidate.matches('.is-system, .is-deleted, .is-pending, .is-failed, .is-editing')
              && rect.bottom>areaRect.top+12&&rect.top<areaRect.bottom-12;
          });
        const target=row?.querySelector('.message-bubble-stack'),rect=target?.getBoundingClientRect();
        if(!target||!rect)return null;
        const x=Math.max(80,Math.min(innerWidth-80,rect.left+rect.width/2));
        const y=Math.max(areaRect.top+12,Math.min(areaRect.bottom-12,rect.top+Math.min(24,rect.height/2)));
        return {x,y};
      });
      assert.ok(messageSwipePoint,'mobile: no message available for swipe audit');
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{...messageSwipePoint,id:71}]});
      await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:messageSwipePoint.x-70,y:messageSwipePoint.y+8,id:71}]});
      await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      result.messageSwipeReply=await page.locator('[data-replying]').evaluate(element=>!element.hidden);
      assert.equal(result.messageSwipeReply,true,'mobile: swiping a message left did not select it for reply');
      await page.locator('[data-action="cancel-reply"]').click();
      const backSwipePoint=messageSwipePoint;
      await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{...backSwipePoint,id:72}]});
      await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:backSwipePoint.x+92,y:backSwipePoint.y+8,id:72}]});
      await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      await page.waitForFunction(()=>!document.querySelector('.messenger-app').classList.contains('chat-open'));
      result.messageSwipeBack=true;
      await page.locator('.view-card[data-chat-id="1"]').click();
      await page.waitForSelector('.message-row');
    }
    const senderContext=await peerBrowser.newContext({serviceWorkers:'block'});
    await senderContext.addInitScript(()=>{
      window.auditHidden=false;
      window.auditStartupErrors=[];
      Object.defineProperty(document,'hidden',{configurable:true,get:()=>window.auditHidden});
      Object.defineProperty(document,'hasFocus',{configurable:true,value:()=>true});
      const originalError=console.error.bind(console);
      console.error=(...values)=>{
        window.auditStartupErrors.push(values.map(value=>value instanceof Error
          ? `${value.name}: ${value.message}${value.stack ? `\n${value.stack}` : ''}` : String(value)).join(' '));
        originalError(...values);
      };
    });
    const senderPage=await senderContext.newPage();
    await senderPage.goto(base,{waitUntil:'domcontentloaded',timeout:60000});
    const senderLogin=await senderPage.evaluate(async credentials=>{
      const response=await fetch('/api/auth/login',{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(credentials),
      });
      return {status:response.status,payload:await response.json()};
    },{username:'anton',password:'demo12345'});
    assert.equal(senderLogin.status,200,`${name}: realtime sender login failed`);
    const senderSession=senderLogin.payload;
    await senderPage.reload({waitUntil:'domcontentloaded',timeout:60000});
    await senderPage.bringToFront();
    try {
      await senderPage.waitForFunction(()=>{
        const app=document.querySelector('.messenger-app');
        return app&&!app.classList.contains('is-booting');
      },null,{timeout:60000});
    } catch(error) {
      const diagnostic=await senderPage.evaluate(()=>({
        url:location.href,readyState:document.readyState,hidden:document.hidden,focused:document.hasFocus(),
        appClass:document.querySelector('.messenger-app')?.className||'',
        bootText:document.querySelector('[data-boot-screen]')?.textContent?.trim().slice(0,500)||'',
        authOpen:Boolean(document.querySelector('[data-auth-dialog][open]')),
        startupErrors:(window.auditStartupErrors||[]).slice(-5),
      })).catch(diagnosticError=>({diagnosticError:String(diagnosticError)}));
      throw new Error(`${name}: realtime sender did not finish booting: ${JSON.stringify(diagnostic)}`,{cause:error});
    }
    await page.bringToFront();
    const realtimeBody=`Realtime ${name} ${Date.now()}`;
    const realtimeStarted=Date.now();
    const sent=await senderContext.request.post(base+'api/chats/1/messages',{
      headers:{'X-CSRF-Token':senderSession.csrf_token},
      data:{body:realtimeBody,client_id:`audit-realtime-${name}-${Date.now()}`},
    });
    assert.equal(sent.status(),201,`${name}: realtime send failed`);
    await page.waitForFunction(expected=>[...document.querySelectorAll('.message-area .message-body')]
      .some(node=>node.textContent===expected),realtimeBody,{timeout:1500});
    result.realtimeMessageMs=Date.now()-realtimeStarted;
    await page.waitForFunction(expected=>document.querySelector('.view-card[data-chat-id="1"] .chat-card-preview-copy')
      ?.textContent?.includes(expected),realtimeBody,{timeout:1500});
    result.realtimeChatCardMs=Date.now()-realtimeStarted;
    result.realtimeAbortRecovered=await page.evaluate(()=>window.auditRealtimeAbortInjected===true);
    assert.equal(result.realtimeAbortRecovered,true,`${name}: realtime abort probe did not run`);
    result.loadedProfileAvatars=result.peerAvatars.length;
    if(process.env.TAKT_AUDIT_AVATARS_ONLY==='1') {
      result.errors=await page.evaluate(()=>window.auditErrors);
      assert.deepEqual(result.errors,[]);
      await page.screenshot({path:resolve(output,`${name}-avatars.png`)});
      await closeAuditSurface(senderContext);
      await closeAuditSurface(context);
      continue;
    }
    // A voice message must keep playing when its row leaves the rendered window.
    // A previous viewport's overnight batch can move the seeded voice message
    // out of the virtual tail. Bring it into view before starting playback.
    for(let attempt=0;attempt<20 && await page.locator('.message-area audio').count()===0;attempt++) {
      await page.locator('.message-area').evaluate(area=>{area.scrollTop=Math.max(0,area.scrollTop-area.clientHeight);});
      await delay(180);
    }
    await page.locator('.message-area audio').evaluate(async audio=>{window.auditAudio=audio;audio.loop=true;await audio.play();});
    const started=await page.evaluate(()=>performance.now());
    // Long task entries are relative to navigation, while the CPU profile
    // begins here. Keep the offset so slow interactions can be located later.
    result.profileOrigin=started;
    if(process.env.TAKT_AUDIT_PROFILE){await cdp.send('Profiler.enable');await cdp.send('Profiler.start');}
    result.history=[];
    const earlierPages=new Set();
    const recordEarlierPage=response=>{
      const url=new URL(response.url());
      if(response.ok() && url.pathname==='/api/chats/1/messages' && url.searchParams.has('before')) {
        earlierPages.add(url.searchParams.get('before'));
      }
    };
    page.on('response',recordEarlierPage);
    for(let index=0;index<12;index++) {
      await page.locator('.message-area').evaluate(area=>{area.dispatchEvent(new WheelEvent('wheel',{deltaY:-600,bubbles:true}));area.scrollTop=60;});
      await delay(450);
      const count=await page.locator('.message-row:not(.is-window-retained)').count();
      assert.ok(count<=72,`Unbounded DOM: ${count}`);result.history.push(count);
    }
    page.off('response',recordEarlierPage);
    result.earlierPages=earlierPages.size;
    assert.ok(result.earlierPages>0,`${name}: scroll never reached an earlier server page`);
    assert.equal(await page.evaluate(()=>window.auditAudio.isConnected&&!window.auditAudio.paused&&window.auditAudio.currentTime>0),true,'Windowing interrupted voice playback');
    assert.equal(await page.evaluate(()=>window.auditAudio.closest('.message-row').classList.contains('is-window-retained')),true);
    await page.evaluate(()=>window.auditAudio.pause());
    await page.locator('.message-area').evaluate(area=>area.scrollTop=600);await delay(250);
    result.before=await anchor(page);assert.ok(result.before);
    if(name==='mobile')await page.locator('[data-action="mobile-back"]').click();
    await page.locator('.view-card[data-chat-id="3"]').click();await delay(350);
    if(name==='mobile')await page.locator('[data-action="mobile-back"]').click();
    await page.locator('.view-card[data-chat-id="1"]').click();await delay(600);
    result.after=await anchor(page);
    assert.equal(result.after?.id,result.before.id,'Switching chats lost the reading anchor');
    assert.ok(Math.abs(result.after.offset-result.before.offset)<=1,'Switching chats moved the reading anchor');
    // Scroll through the virtual tail back to the actual newest row.
    for(let index=0;index<5;index++){await page.locator('.message-area').evaluate(area=>area.scrollTop=area.scrollHeight);await delay(180);}
    const tail=await page.evaluate(()=>{const area=document.querySelector('.message-area');return area.scrollHeight-area.scrollTop-area.clientHeight;});
    assert.ok(tail<=2,`Cannot reach conversation end: ${tail}`);
    // Both endpoints of a multi-message selection must survive window movement.
    await settleAuditLayout(code=>page.evaluate(code));
    const selectionProbe=await page.evaluate(()=>{
      const texts=[...document.querySelectorAll('.message-area .message-body')].filter(node=>node.firstChild?.nodeType===Node.TEXT_NODE).slice(-4);
      const selection=getSelection();selection.setBaseAndExtent(texts[0].firstChild,0,texts.at(-1).firstChild,texts.at(-1).firstChild.textContent.length);
      const rows=[...document.querySelectorAll('.message-area .message-row:not(.is-window-retained)')];
      const first=rows.indexOf(texts[0].closest('.message-row')),last=rows.indexOf(texts.at(-1).closest('.message-row'));
      window.auditSelectionEndpoints={anchorNode:selection.anchorNode,anchorOffset:selection.anchorOffset,focusNode:selection.focusNode,focusOffset:selection.focusOffset};
      return {rowSpan:Math.abs(last-first)+1};
    });
    // selectionchange reveals the existing mobile quick-action button. Sample
    // after that event, not before its asynchronous layout-only update.
    await page.waitForFunction(()=>getSelection()?.anchorNode?.parentElement?.closest('.message-row')?.classList.contains('is-text-selected'));
    await settleAuditLayout(code=>page.evaluate(code));
    result.selected=await page.evaluate(()=>getSelection().toString());result.selectedRowSpan=selectionProbe.rowSpan;
    assert.ok(result.selected.length>0);
    for(let index=0;index<3;index++){await page.locator('.message-area').evaluate(area=>area.scrollTop=60);await delay(250);}
    await settleAuditLayout(code=>page.evaluate(code));
    assert.equal(await page.evaluate(()=>getSelection().toString()),result.selected,'Windowing changed a multi-message selection');
    assert.equal(await page.evaluate(()=>{const actual=getSelection(),saved=window.auditSelectionEndpoints;return actual.anchorNode===saved.anchorNode&&actual.anchorOffset===saved.anchorOffset&&actual.focusNode===saved.focusNode&&actual.focusOffset===saved.focusOffset;}),true,'Windowing changed selection endpoints');
    result.selectionWindowRows=await page.locator('.message-row:not(.is-window-retained)').count();
    assert.ok(result.selectionWindowRows<=72+result.selectedRowSpan,
      `Selection retained unrelated invisible history: ${result.selectionWindowRows} rows for a ${result.selectedRowSpan}-row selection`);
    result.selectionPosition=await clearSelectionAtReadingPosition(page);
    assert.ok(result.selectionPosition.stable,'Scrolling with a selection or clearing it lost the reading position');
    for(let index=0;index<3;index++){await page.locator('.message-area').evaluate(area=>area.scrollTop=area.scrollHeight);await delay(180);}
    assert.ok(await page.locator('.message-area').evaluate(area=>area.scrollHeight-area.scrollTop-area.clientHeight<=2),
      'An explicit return to the latest message after clearing selection did not reach the end');
    // The preceding viewport leaves a burst of incoming messages in this chat.
    // Mount the nearest editable row instead of assuming it is still at the tail.
    const latestOutgoing=async()=>{
      const row=page.locator('.message-row.outgoing:not(.is-window-retained)').filter({has:page.locator('.message-body')}).last();
      for(let attempt=0;attempt<20 && !(await row.count());attempt++){
        await page.locator('.message-area').evaluate(area=>{area.scrollTop=Math.max(0,area.scrollTop-area.clientHeight);});
        await delay(180);
      }
      await row.scrollIntoViewIfNeeded();
      return row;
    };
    const editRow=await latestOutgoing();
    await editRow.locator('[data-action="message-menu"]').evaluate(button=>button.click());
    await page.locator('[data-action="menu-edit"]').click();
    const editor=page.locator('.inline-message-edit-input');
    await replaceEditorText(page,editor,'Несохранённое изменение для проверки прокрутки');
    await editor.evaluate(input=>{window.auditEditor=input;input.setSelectionRange(4,8);});
    for(let index=0;index<3;index++){await page.locator('.message-area').evaluate(area=>area.scrollTop=60);await delay(200);}
    assert.equal(await page.evaluate(()=>window.auditEditor.isConnected&&document.activeElement===window.auditEditor),true,'Windowing lost the active editor');
    assert.equal(await editor.evaluate(node=>node.value),'Несохранённое изменение для проверки прокрутки');
    assert.deepEqual(await editor.evaluate(input=>[input.selectionStart,input.selectionEnd]),[4,8]);
    // Touch selection gets the first Escape. A still-open inline editor
    // holds this chat in reading mode even after later navigation.
    const formatMenu=page.locator('[data-text-format-context]');
    if(await formatMenu.isVisible()) {
      await page.keyboard.press('Escape');
      await formatMenu.waitFor({state:'detached',timeout:1500});
      assert.equal(await editor.count(),1,'Closing the selection menu must preserve the inline edit');
    }
    await page.keyboard.press('Escape');
    await editor.waitFor({state:'detached',timeout:1500});
    await page.evaluate(()=>{delete window.auditEditor;});
    for(let index=0;index<3;index++){await page.locator('.message-area').evaluate(area=>area.scrollTop=area.scrollHeight);await delay(180);}
    const deleteRow=await latestOutgoing();
    const deleteMessageId=await deleteRow.getAttribute('data-message-id');
    assert.match(deleteMessageId,/^\d+$/,'Delete audit requires a persisted outgoing message');
    await deleteRow.locator('[data-action="message-menu"]').evaluate(button=>button.click());
    await page.locator('[data-action="menu-delete"]').click();
    await page.locator('[data-confirm-dialog]').waitFor({state:'visible'});
    result.deleteConfirmation=await page.locator('[data-confirm-dialog]').evaluate(dialog=>({
      open:dialog.open,title:dialog.querySelector('[data-confirm-title]')?.textContent,
      message:dialog.querySelector('[data-confirm-message]')?.textContent,
    }));
    assert.equal(result.deleteConfirmation.open,true,`${name}: app delete confirmation did not open`);
    assert.match(result.deleteConfirmation.message,/участник|everyone/i);
    assert.equal(await page.evaluate(()=>window.auditNativeConfirmCalls),0,`${name}: deletion called a native browser confirm`);
    await page.locator('[data-confirm-cancel]').click();
    assert.equal(await page.locator(`[data-message-id="${deleteMessageId}"]`).count(),1,`${name}: cancelling deletion removed the message`);
    await deleteRow.locator('[data-action="message-menu"]').evaluate(button=>button.click());
    await page.locator('[data-action="menu-delete"]').click();
    const deleteResponse=page.waitForResponse(response=>response.request().method()==='DELETE'
      && new URL(response.url()).pathname===`/api/messages/${deleteMessageId}`);
    await page.locator('[data-confirm-accept]').click();
    assert.equal((await deleteResponse).status(),200,`${name}: message DELETE request failed`);
    await page.waitForFunction(id=>!document.querySelector(`[data-message-id="${id}"]`),deleteMessageId);
    result.messageDeletion=true;
    await page.screenshot({path:resolve(output,`${name}-chat.png`)});
    result.tasks=await page.evaluate(started=>window.auditTasks.filter(task=>task.start>=started),started);
    result.maxTaskMs=Math.max(0,...result.tasks.map(task=>task.duration));
    if(process.env.TAKT_AUDIT_PROFILE){const {profile}=await cdp.send('Profiler.stop');writeFileSync(resolve(output,`${name}.cpuprofile`),JSON.stringify(profile));}
    // Regression ceilings for this fixture, not a claim of universal 60 fps.
    result.performanceBudgetPassed=result.maxTaskMs< (name==='mobile'?250:120);
    result.errors=await page.evaluate(()=>window.auditErrors);
    assert.deepEqual(result.errors,[]);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    result.responsive=[];
    for(const [w,h] of name==='mobile'?[[320,720],[844,390],[390,844]]:[[1024,768],[1440,900]]) {
      await page.setViewportSize({width:w,height:h});await delay(200);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,`Horizontal overflow at ${w}x${h}`);
      assert.ok(await page.locator('[data-action="send"]').isVisible());
      result.responsive.push([w,h]);
    }
    if(name==='mobile') {
      // The list is revealed by a moving clip. A forced click through the
      // covered part targets the shell. Tap as soon as the card can receive it.
      await page.locator('[data-action="mobile-back"]').click();
      await page.locator('.view-card[data-chat-id="1"]').tap({timeout:1500});
      await delay(400);
      assert.equal(await page.locator('.messenger-app.chat-open').count(),1);
      assert.ok(await page.locator('.message-row:not(.is-window-retained)').count()>0);
    }
    // Send an album through the actual composer, preserving its original bytes.
    if(name==='mobile')await page.locator('[data-action="mobile-back"]').click();
    await page.locator('.view-card[data-chat-id="3"]').click();await delay(300);
    await senderPage.bringToFront();
    await senderPage.locator('.view-card[data-chat-id="3"]').click();
    await senderPage.waitForSelector('.message-row');
    const crossClientBody=`UI delivery ${name} ${Date.now()}`;
    await replaceEditorText(page,page.locator('[data-message-input]'),crossClientBody);
    await page.locator('[data-action="send"]').click();
    await page.waitForFunction(expected=>[...document.querySelectorAll('.message-area .message-body')]
      .filter(node=>node.textContent===expected).length===1,crossClientBody,{timeout:30000});
    await senderPage.waitForFunction(expected=>[...document.querySelectorAll('.message-area .message-body')]
      .some(node=>node.textContent===expected),crossClientBody,{timeout:30000});
    result.crossClientText=true;
    const previousIds=await page.locator('.message-row').evaluateAll(rows=>rows.map(row=>row.dataset.messageId));
    await page.locator('[data-file-input]').setInputFiles([resolve(output,'uploads/audit-image-0.png'),resolve(output,'uploads/audit-image-1.png')]);
    await page.locator('[data-action="send"]').click();
    await page.waitForFunction(previous=>[...document.querySelectorAll('.message-area .message-row')].some(row=>row.querySelectorAll('.attachment-image').length===2
      &&!row.dataset.messageId?.startsWith('pending')&&!previous.includes(row.dataset.messageId)),previousIds,{timeout:90000});
    await page.waitForFunction(()=>document.querySelector('[data-action="send"]').getAttribute('aria-busy')==='false');
    const album=page.locator('.message-row').filter({has:page.locator('.attachment-image')}).last();
    const albumId=await album.getAttribute('data-message-id');
    assert.match(albumId,/^\d+$/,`${name}: persisted album has no server message id`);
    await senderPage.waitForFunction(id=>document.querySelector(`[data-message-id="${id}"]`)?.querySelectorAll('.attachment-image').length===2,
      albumId,{timeout:90000});
    result.crossClientAlbum=true;
    const mediaCount=await page.locator('.message-area [data-open-media]').count();
    await album.locator('.message-media-open').first().click();
    await page.waitForFunction(count=>document.querySelector('[data-media-viewer-counter]').textContent.endsWith(`/ ${count}`),mediaCount);
    // Exercise the real viewer and document handlers with a simulated native IPC.
    // Rust streaming and Android publication have separate native tests.
    await page.evaluate(()=>{
      window.auditNativeDownloads=[];
      window.TaktNativeDownloads={download:(url,fileName,onProgress)=>new Promise(resolve=>{
        window.auditNativeDownloads.push({url,fileName});
        onProgress({received:65536,total:131072});
        window.auditFinishDownload=()=>resolve({status:'saved'});
      })};
    });
    const downloadButton=page.locator('[data-viewer-download]');
    await downloadButton.click();
    assert.equal(await downloadButton.getAttribute('data-download-progress'),'50%');
    assert.equal(await downloadButton.isDisabled(),true);
    const viewerNextButton=page.locator('[data-action="viewer-next"]');
    const viewerPreviousButton=page.locator('[data-action="viewer-previous"]');
    const viewerNavigationButton=await viewerNextButton.isEnabled()?viewerNextButton:viewerPreviousButton;
    assert.equal(await viewerNavigationButton.isEnabled(),true,`${name}: opened media has no navigable gallery neighbour`);
    await viewerNavigationButton.click();
    assert.equal(await downloadButton.isEnabled(),true,'A different photo must be available for a parallel download');
    assert.equal(await downloadButton.getAttribute('data-download-progress'),null);
    await (viewerNavigationButton===viewerNextButton?viewerPreviousButton:viewerNextButton).click();
    assert.equal(await downloadButton.isDisabled(),true,'Changing gallery items reset an active download');
    assert.equal(await downloadButton.getAttribute('data-download-progress'),'50%');
    await page.screenshot({path:resolve(output,`${name}-download-progress.png`)});
    await page.evaluate(()=>window.auditFinishDownload());
    await page.waitForFunction(()=>!document.querySelector('[data-action="viewer-download"]').disabled);
    assert.equal(await downloadButton.getAttribute('data-download-progress'),null);
    await page.keyboard.press('Escape');
    result.albumSent=true;
    const documentName=`audit-${name}.c`;
    await page.locator('[data-file-input]').setInputFiles({name:documentName,mimeType:'text/plain',buffer:Buffer.from('int main(void) { return 0; }')});
    await page.locator('[data-action="send"]').click();
    const documentLink=page.locator(`.message-row:not([data-message-id^="pending"]) .file-card[download="${documentName}"]`);
    await documentLink.waitFor();
    assert.equal(await documentLink.evaluate(link=>{
      let intercepted;
      // Observe the real handler, then prevent browser navigation in this test.
      link.addEventListener('click',event=>{intercepted=event.defaultPrevented;event.preventDefault();},{once:true});
      link.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,ctrlKey:true}));
      return intercepted;
    }),false,'Modifier click was intercepted');
    await documentLink.click();
    assert.equal(await page.evaluate(()=>window.auditNativeDownloads.at(-1).fileName),documentName);
    await page.evaluate(()=>window.auditFinishDownload());
    await page.waitForFunction(name=>!document.querySelector(`.file-card[download="${name}"]`).disabled,documentName);
    result.nativeDownloadUi=true;
    await page.evaluate(()=>delete window.TaktNativeDownloads);
    await page.waitForFunction(()=>document.querySelector('[data-action="send"]').getAttribute('aria-busy')==='false');
    const previousVideos=await page.locator('.attachment-video').evaluateAll(cards=>cards.map(card=>card.closest('.message-row').dataset.messageId));
    const movie=await page.evaluate(async()=>{
      const canvas=document.createElement('canvas');canvas.width=320;canvas.height=180;
      const drawing=canvas.getContext('2d');drawing.fillStyle='#567ada';drawing.fillRect(0,0,320,180);
      const stream=canvas.captureStream(10), recorder=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8'}),chunks=[];
      recorder.ondataavailable=event=>chunks.push(event.data);
      const stopped=new Promise(resolve=>recorder.onstop=resolve);
      let frame=0;const paint=setInterval(()=>{drawing.fillStyle=`hsl(${frame++*12} 60% 55%)`;drawing.fillRect(0,0,320,180);},50);
      recorder.start();await new Promise(resolve=>setTimeout(resolve,1600));recorder.stop();await stopped;clearInterval(paint);
      stream.getTracks().forEach(track=>track.stop());
      return Array.from(new Uint8Array(await new Blob(chunks,{type:'video/webm'}).arrayBuffer()));
    });
    await page.locator('[data-file-input]').setInputFiles({name:'audit-video.webm',mimeType:'video/webm',buffer:Buffer.from(movie)});
    await page.locator('[data-action="send"]').click();
    await page.waitForFunction(previous=>[...document.querySelectorAll('.message-area .attachment-video')].some(card=>{
      const image=card.querySelector('img'),id=card.closest('.message-row').dataset.messageId;
      return image?.complete&&image.naturalWidth>0&&!id.startsWith('pending')&&!previous.includes(id);
    }),previousVideos,{timeout:30000});
    await page.locator('.message-area .attachment-video .message-media-open').last().click();
    const videoSelector='[data-media-viewer-video]';
    const video=page.locator(videoSelector).last();
    await page.waitForFunction(selector=>{
      const candidates=[...document.querySelectorAll(selector)],candidate=candidates.at(-1);
      return candidate&&!candidate.hidden&&candidate.readyState>=2;
    },videoSelector,{timeout:30000}).catch(async error=>{
      const state=await video.evaluate(candidate=>({src:candidate.src,currentSrc:candidate.currentSrc,readyState:candidate.readyState,
        networkState:candidate.networkState,error:candidate.error&&{code:candidate.error.code,message:candidate.error.message},hidden:candidate.hidden,
        status:candidate.closest('.message-youtube-player')?.querySelector('.inline-video-error')?.textContent || ''}));
      throw new Error(`Video readiness timed out: ${JSON.stringify(state)}; ${error.message}`);
    });
    await video.evaluate(async video=>{video.muted=true;video.loop=true;video.currentTime=0;await video.play();});
    await delay(100);
    assert.equal(await video.evaluate(video=>video.currentTime>0&&video.videoWidth===320),true,'Uploaded video cannot play');
    result.videoSentAndPlayed=true;
    await page.keyboard.press('Escape').catch(()=>{});
    await cdp.send('HeapProfiler.enable');
    // Compare retained trees once navigation and finite transitions settle.
    // A throttled mobile frame can still own outgoing nodes immediately after
    // the 30 ms navigation burst; those are not a persistent DOM leak.
    const settleNavigation = async () => {
      await page.waitForFunction(()=>document.querySelector('.message-area')?.getAttribute('aria-busy')!=='true',null,{timeout:5000});
      await delay(600);
    };
    await settleNavigation();
    await cdp.send('HeapProfiler.collectGarbage');
    const soak={before:{...(await cdp.send('Memory.getDOMCounters')),...(await cdp.send('Runtime.getHeapUsage'))}};
    for(let index=0;index<20;index++) {
      await page.evaluate((chatId)=>{
        [...document.querySelectorAll('dialog[open]')].reverse().forEach(dialog=>dialog.close());
        document.querySelector(`[data-chat-id="${chatId}"]`)?.click();
        document.querySelector('[data-action="settings"]')?.click();
        document.querySelector('[data-settings-dialog]')?.close();
      },index%2?1:3);
      await delay(30);
    }
    await settleNavigation();
    await cdp.send('HeapProfiler.collectGarbage');
    soak.after={...(await cdp.send('Memory.getDOMCounters')),...(await cdp.send('Runtime.getHeapUsage'))};
    assert.ok(soak.after.documents<=soak.before.documents+1,`${name}: repeated navigation leaked documents ${JSON.stringify(soak)}`);
    assert.ok(soak.after.nodes<=soak.before.nodes+500,`${name}: repeated navigation leaked DOM nodes ${JSON.stringify(soak)}`);
    assert.ok(soak.after.usedSize<=soak.before.usedSize+8*1024*1024,`${name}: repeated navigation retained excessive JS heap ${JSON.stringify(soak)}`);
    result.soak=soak;
    await delay(500);
    // Measure catch-up from the live edge. Holding an older reading
    // position is intentional and covered independently by audit-reading-focus.
    const toLatest=page.locator('[data-action="jump-to-bottom"]');
    if(await toLatest.isVisible()) await toLatest.click();
    await page.waitForFunction(id=>{
      const area=document.querySelector('.message-area');
      return area.querySelector(`.message-row[data-message-id="${id}"]`)
        && area.scrollHeight-area.scrollTop-area.clientHeight<=2
        && !area.querySelector('.conversation-window-spacer.is-bottom, [data-inline-message-editor]');
    },(await sent.json()).message.id,{timeout:1500});
    // Simulate a sleeping transport and messages sent while this device was away.
    // A slow state snapshot must not serialize the visible conversation behind it.
    let releaseEvents, releaseState;
    const eventsHeld=new Promise(resolve=>{releaseEvents=resolve;});
    const stateHeld=new Promise(resolve=>{releaseState=resolve;});
    const holdEvents=async route=>{await eventsHeld;await route.continue().catch(()=>{});};
    const holdState=async route=>{await stateHeld;await route.continue().catch(()=>{});};
    await page.route('**/api/events?*',holdEvents);
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await delay(300);
    let overnightBody='';
    for(let index=0;index<20;index++) {
      overnightBody=`Resume ${name} ${Date.now()} ${index}`;
      const response=await senderContext.request.post(base+'api/chats/1/messages',{
        headers:{'X-CSRF-Token':senderSession.csrf_token},
        data:{body:overnightBody,client_id:`audit-resume-${name}-${Date.now()}-${index}`},
      });
      assert.equal(response.status(),201,`${name}: overnight message send failed`);
    }
    await page.route('**/api/state',holdState);
    const resumeStarted=Date.now();
    try {
      await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
      await page.waitForFunction(expected=>[...document.querySelectorAll('.message-area .message-body')]
        .some(node=>node.textContent===expected),overnightBody,{timeout:1500});
      result.resumeWithBlockedStateMs=Date.now()-resumeStarted;
    } finally {
      releaseEvents();releaseState();
      await page.unroute('**/api/events?*',holdEvents);
      await page.unroute('**/api/state',holdState);
    }
    await delay(350);
    result.resumeUniqueMessages=await page.locator('.message-row[data-message-id]').evaluateAll(rows=>{
      const ids=rows.map(row=>row.dataset.messageId);return new Set(ids).size===ids.length;
    });
    assert.equal(result.resumeUniqueMessages,true,`${name}: resume duplicated messages`);
    // The next morning's document must join a saved conversation with only
    // the missing tail, even after another device has posted while it was away.
    await delay(500);
    let releaseOvernightEvents;
    const overnightEventsHeld=new Promise(resolve=>{releaseOvernightEvents=resolve;});
    const holdOvernightEvents=async route=>{await overnightEventsHeld;await route.continue().catch(()=>{});};
    await page.route('**/api/events?*',holdOvernightEvents);
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await delay(300);
    let latestAfterReload='';
    try {
      for(let index=0;index<3;index++) {
        latestAfterReload=`Overnight ${name} ${Date.now()} ${index}`;
        const response=await senderContext.request.post(base+'api/chats/1/messages',{
          headers:{'X-CSRF-Token':senderSession.csrf_token},
          data:{body:latestAfterReload,client_id:`audit-overnight-${name}-${Date.now()}-${index}`},
        });
        assert.equal(response.status(),201,`${name}: overnight delta message send failed`);
      }
      const deltaResponse=page.waitForResponse(response=>response.url().includes('/api/chats/1/messages?')
        && response.url().includes('after=') && response.url().includes('complete=1'),{timeout:15000});
      await page.reload({waitUntil:'domcontentloaded'});
      const delta=await deltaResponse;
      assert.equal(delta.status(),200,`${name}: cached conversation delta failed`);
      const deltaPage=await delta.json();
      assert.equal(deltaPage.next_after,null,`${name}: small overnight delta was incomplete`);
      assert.equal(deltaPage.messages.at(-1)?.body,latestAfterReload,`${name}: newest overnight message missing from delta`);
      result.overnightDeltaMessages=deltaPage.messages.length;
    } finally {
      releaseOvernightEvents();
      await page.unroute('**/api/events?*',holdOvernightEvents);
    }
    await closeAuditSurface(senderContext);
    await closeAuditSurface(context);
  }
  if(process.env.TAKT_AUDIT_AVATARS_ONLY!=='1') {
  for(const [name,width,height,cpu] of [['desktop',1440,900,1],['mobile',390,844,4]]) {
  const context=await browser.newContext({viewport:{width,height},isMobile:name==='mobile',hasTouch:name==='mobile',serviceWorkers:'block'});
  await context.request.post(base+'api/auth/demo');
  await context.addInitScript(()=>localStorage.setItem('takt.theme','dark'));
  const page=await context.newPage(),cdp=await context.newCDPSession(page);
  await page.addInitScript(installPreviewDiagnostics);
  const stopPreviewTransfers=watchPreviewTransfers(cdp);
  const validatePreviews=capturePreviewValidation(cdp,base);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions',{offline:false,latency:150,downloadThroughput:200000,uploadThroughput:100000});
  await cdp.send('Emulation.setCPUThrottlingRate',{rate:cpu});
  const bootStarted=Date.now();await page.goto(base,{waitUntil:'domcontentloaded'});
  await page.waitForSelector('.view-card[data-chat-id="2"]',{timeout:60000});
  const chatListReadyMs=Date.now()-bootStarted;
  const media={name:`${name}-media`,chatListReadyMs};
  report.scenarios.push(media);
  const started=Date.now(), probe={started,limit:3500};
  try {
    await page.locator('.view-card[data-chat-id="2"]').click();
    const visible=await page.evaluate(visiblePreviewsReady,{...probe,timeout:15000});
    media.visiblePreviewsMs=Date.now()-started;
    media.visibleCount=visible;
    assert.ok(Number.isInteger(visible) && visible>0, 'Expected decoded visible previews');
    assert.ok(media.visiblePreviewsMs<probe.limit,`Slow previews: ${media.visiblePreviewsMs}ms`);
  } catch(error) {
    media.previewSamples=await page.evaluate(probe=>window.auditPreviewFrames(probe,true),probe).catch(()=>[]);
    throw error;
  } finally {
    const transfers=stopPreviewTransfers(started);
    if (media.previewSamples) media.previewTransfers=transfers;
  }
  await page.evaluate(visiblePreviewsReady,{display:true,timeout:15000});
  media.displayReadyMs=Date.now()-started;
  await revealPreviews(page,15000);
  media.allPreviewsMs=Date.now()-started;
  media.requests=await page.evaluate(()=>performance.getEntriesByType('resource').filter(e=>e.name.includes('/api/attachments/')).map(e=>({url:new URL(e.name).pathname+new URL(e.name).search,bytes:e.encodedBodySize,duration:e.duration})));
  assert.ok(media.requests.every(request=>request.url.includes('preview=')), 'The list or conversation fetched original images');
  assert.equal(await page.evaluate(()=>performance.getEntriesByType('resource').some(e=>e.name.includes('cosmos-real-sky'))),false);
  await page.screenshot({path:resolve(output,`${name}-media.png`)});
  // A new document has no decoded-image map: prove the authenticated browser
  // cache supplies already-seen previews without downloading the bytes again.
  validatePreviews.startWarm();
  await page.reload({waitUntil:'load'});
  // Measure the warm chat open, as on the cold-open probe above. A document
  // load event can precede async session/state boot; waiting for its card
  // inside the timed locator would incorrectly count app startup as preview
  // rendering, especially under the deliberate mobile CPU/network throttle.
  await page.locator('.view-card[data-chat-id="2"]').waitFor();
  await page.waitForFunction(()=>!document.querySelector('.messenger-app')?.classList.contains('is-booting'));
  const warmStarted=Date.now();
  await page.locator('.view-card[data-chat-id="2"]').evaluate(card=>card.click());
  await page.evaluate(visiblePreviewsReady,{display:true,timeout:5000});
  media.warmPreviewsMs=Date.now()-warmStarted;
  await revealPreviews(page,5000);
  media.warmAllPreviewsMs=Date.now()-warmStarted;
  media.warmPreviewRequests=await page.evaluate(()=>performance.getEntriesByType('resource')
    .filter(entry=>/\/api\/attachments\/\d+\?preview=/.test(entry.name))
    .map(entry=>({url:new URL(entry.name).pathname+new URL(entry.name).search,
      bytes:entry.transferSize,encoded:entry.encodedBodySize,decoded:entry.decodedBodySize})));
  // Resource Timing specifies 0 for local cache and 300 for a validated cached
  // response. A downloaded nonempty body reports encodedBodySize + 300 instead.
  // Reload may revalidate; the cached image bytes must still not be downloaded.
  // https://www.w3.org/TR/resource-timing/#dom-performanceresourcetiming-transfersize
  await validatePreviews(media.requests,media.warmPreviewRequests);
  assert.ok(media.warmPreviewsMs<1200,`Warm preview render was delayed: ${media.warmPreviewsMs}ms`);
  await page.locator('.message-area .message-media-open').first().click();
  await page.waitForFunction(()=>{const image=document.querySelector('[data-media-viewer-image]');return image.complete&&Math.max(image.naturalWidth,image.naturalHeight)>960;},null,{timeout:45000});
  assert.equal(await page.locator('[data-media-viewer-counter]').textContent(),'1 / 4');
  await closeAuditSurface(context);
  }
  }
  }
  if(process.env.TAKT_AUDIT_AVATARS_ONLY!=='1') {
  for (const [name,width,height] of [['desktop',1440,900],['mobile',390,844]]) {
    const recoveryContext=await browser.newContext({viewport:{width,height},isMobile:name==='mobile',hasTouch:name==='mobile',serviceWorkers:'block'});
    await recoveryContext.request.post(base+'api/auth/demo');
    const recoveryPage=await recoveryContext.newPage();let mode='thumb-failed',originals=0;
    const recoveryCdp=await recoveryContext.newCDPSession(recoveryPage);
    await recoveryCdp.send('Network.enable');
    await recoveryCdp.send('Network.setCacheDisabled',{cacheDisabled:true});
    recoveryPage.on('pageerror',error=>(report.pageErrors ||= []).push(error.message));
    await recoveryPage.route(/\/api\/attachments\/[1-4](?:\?|$)/,async route=>{
      const variant=new URL(route.request().url()).searchParams.get('preview');
      if(!variant) originals++;
      if(mode==='all-failed'||(mode==='thumb-failed'&&variant==='thumb')) return route.fulfill({status:503,body:'Unavailable',headers:{'cache-control':'no-store'}});
      return route.continue();
    });
    await recoveryPage.route(/\/api\/users\/\d+\/avatar(?:\?|$)/,route=>mode==='all-failed'
      ? route.fulfill({status:503,body:'Unavailable',headers:{'cache-control':'no-store'}}) : route.continue());
    await recoveryPage.goto(base,{waitUntil:'domcontentloaded',timeout:60000});
    await recoveryPage.locator('.view-card[data-chat-id="2"]').click();
    await revealPreviews(recoveryPage,15000);
    await recoveryPage.evaluate(visiblePreviewsReady,{display:true,all:true,timeout:30000});
    assert.equal(originals,0,'A failed thumbnail fetched an original despite an available display preview');
    mode='all-failed';await recoveryPage.reload({waitUntil:'load'});
    const chat=recoveryPage.locator('.view-card[data-chat-id="2"]');
    await chat.waitFor({state:'attached',timeout:15000});
    await chat.evaluate(card=>card.click());
    const failingMedia=recoveryPage.locator('.message-area .attachment-image').last();
    await failingMedia.waitFor({timeout:15000});
    await failingMedia.scrollIntoViewIfNeeded();
    const retry=failingMedia.locator('.media-load-retry:visible');
    await retry.waitFor({timeout:15000});
    await recoveryPage.locator('.chat-header [data-avatar-retry-value]').waitFor({timeout:10000});
    const retryId=await retry.evaluate(node=>node.closest('[data-message-id]').dataset.messageId);
    const loaded=recoveryPage.locator(`.message-area [data-message-id="${retryId}"] .attachment-image`);
    const before=await loaded.boundingBox();
    await recoveryPage.screenshot({path:resolve(output,`${name}-media-retry.png`)});
    // Do not resolve the first visible retry again after the screenshot.
    // While the network is down, more retry buttons can appear above it.
    mode='healthy';await loaded.locator('.media-load-retry').click();
    // A nearby photo may recover first. Compare the exact retried message.
    await recoveryPage.evaluate(visiblePreviewsReady,{messageId:retryId,timeout:15000});
    const after=await loaded.boundingBox();
    assert.ok(Math.abs(before.height-after.height)<1,`Retry changed reserved media height for ${retryId} from ${before.height} to ${after.height}`);
    await loaded.locator('.message-media-open').click();
    await recoveryPage.waitForFunction(()=>{const image=document.querySelector('[data-media-viewer-image]');return image.complete&&Math.max(image.naturalWidth,image.naturalHeight)>960;},null,{timeout:30000});
    report.scenarios.push({name:`${name}-media-recovery`,displayFallback:true,retry:true,originalViewer:true});
    await recoveryPage.keyboard.press('Escape');
    await recoveryPage.waitForFunction(()=>!document.querySelector('[data-media-viewer]').open);
    const anotherFailed=recoveryPage.locator('.message-area .attachment-image.is-unavailable').first();
    const failedId=await anotherFailed.evaluate(node=>node.closest('[data-message-id]').dataset.messageId);
    await replaceEditorText(recoveryPage,recoveryPage.locator('[data-message-input]'),'Черновик после восстановления картинки');
    assert.equal(await recoveryPage.locator('[data-message-input]').evaluate(node=>node.value),'Черновик после восстановления картинки');
    // Focusing the composer may scroll to the tail; recover an image which is
    // actually visible at the time the network returns.
    await revealForReconnect(recoveryPage,failedId);
    const reconnectedAt=Date.now();
    await recoveryPage.evaluate(()=>window.dispatchEvent(new Event('online')));
    await recoveryPage.evaluate(visiblePreviewsReady,{messageId:failedId,timeout:5000});
    await recoveryPage.locator('.chat-header .avatar[data-avatar-state="visible"]').waitFor({timeout:5000});
    assert.equal(await recoveryPage.locator('[data-message-input]').evaluate(node=>node.value),'Черновик после восстановления картинки');
    report.scenarios.push({name:`${name}-image-reconnect`,recoveryMs:Date.now()-reconnectedAt,avatarRecovered:true,draftPreserved:true});
    if(name==='mobile')await recoveryPage.locator('[data-action="mobile-back"]').click();
    await recoveryPage.locator(`.view-card[data-chat-id="${name==='mobile'?4:3}"]`).click();
    await recoveryPage.locator('[data-file-input]').setInputFiles(resolve(output,'uploads/audit-image-0.png'));
    if(name==='mobile')await recoveryPage.locator('.photo-shot').press('Shift+F10');
    const spoilerToggle = recoveryPage.locator(name === 'mobile' ? '[data-photo-action="spoiler"]' : '[data-toggle-spoiler]');
    await spoilerToggle.click();
    if(name==='mobile')assert.ok(await recoveryPage.locator('.photo-shot .photo-veil').isVisible());
    else assert.equal(await spoilerToggle.getAttribute('aria-pressed'),'true');
    await recoveryPage.screenshot({path:resolve(output,`${name}-spoiler-composer.png`)});
    await recoveryPage.locator('[data-action="send"]').click();
    const cover=recoveryPage.locator('.message-row:not([data-message-id^="pending"]) .media-spoiler-cover').last();
    await cover.waitFor({timeout:30000});
    const spoilerId=await cover.evaluate(button=>button.closest('[data-message-id]').dataset.messageId);
    const currentCover=recoveryPage.locator(`.message-row[data-message-id="${spoilerId}"] .media-spoiler-cover`);
    const concealedOpen=currentCover.locator('..').locator('.message-media-open');
    assert.equal(await concealedOpen.isDisabled(),true,'Concealed spoiler media remains interactive');
    assert.equal(await concealedOpen.evaluate(element=>{element.focus();return document.activeElement===element;}),false,'Concealed spoiler media remains focusable');
    await recoveryPage.screenshot({path:resolve(output,`${name}-spoiler.png`)});
    // A delivery event can replace the row before Playwright clicks. Capture
    // the height on the actual target before the app removes the cover.
    await recoveryPage.evaluate(observeSpoilerClick,spoilerId);
    await currentCover.click();
    const concealed=await recoveryPage.evaluate(()=>window.auditSpoilerReveal);
    assert.ok(concealed?.height>0,'Spoiler must reserve media height before the click');
    assert.equal(concealed.revealed,true);
    const revealed=recoveryPage.locator(`.message-row[data-message-id="${spoilerId}"] .message-media:not(.is-spoiler)`);
    await revealed.waitFor({state:'visible',timeout:5000});
    assert.ok(Math.abs(await revealed.evaluate(element=>element.getBoundingClientRect().height)-concealed.height)<1);
    assert.equal(await revealed.locator('.media-spoiler-cover').count(),0);
    await revealed.locator('.message-media-open').click();
    await recoveryPage.waitForFunction(()=>document.querySelector('[data-media-viewer-image]').naturalHeight>960,null,{timeout:30000});
    await recoveryPage.keyboard.press('Escape');
    await recoveryPage.waitForFunction(()=>document.querySelector('[data-action="send"]').getAttribute('aria-busy')==='false');
    await recoveryPage.waitForFunction(()=>document.querySelector('[data-composer-attachments]').hidden && !document.querySelector('[data-message-input]').disabled);
    await recoveryPage.waitForFunction(()=>!document.querySelector('[data-media-viewer]').open);
    await replaceEditorText(recoveryPage,recoveryPage.locator('[data-message-input]'),'💕');
    await recoveryPage.locator('[data-action="send"]').click();
    const emoji=recoveryPage.locator('.message-row.is-single-emoji:not([data-message-id^="pending"])').last();
    await emoji.waitFor({timeout:15000});
    assert.equal(await emoji.locator('.message-body').evaluate(node=>getComputedStyle(node).fontSize),'56px');
    assert.ok(await emoji.locator('.message-meta').count());
    await emoji.scrollIntoViewIfNeeded(); await delay(3500);
    await recoveryPage.screenshot({path:resolve(output,`${name}-single-emoji.png`)});
    await recoveryPage.locator('[data-action="settings"]').first().evaluate(button=>button.click());
    await recoveryPage.locator('[data-settings-dialog]').waitFor();
    await delay(350);
    if(name==='mobile') {
      for(const settingsWidth of [320,390,520]) {
        await recoveryPage.setViewportSize({width:settingsWidth,height});
        const geometry=await recoveryPage.locator('.settings-dialog-header').evaluate(header=>{
          const rect=element=>element.getBoundingClientRect();
          const h=rect(header.closest('[data-settings-dialog]')), title=rect(header.querySelector('h2')), back=rect(header.querySelector('.settings-header-leading')), close=rect(header.querySelector(':scope > button'));
          return {offset:Math.abs(title.x+title.width/2-h.x-h.width/2),back:[back.width,back.height,back.y],close:[close.width,close.height,close.y]};
        });
        assert.ok(geometry.offset<1,JSON.stringify(geometry));assert.ok(geometry.back.every((value,index)=>Math.abs(value-geometry.close[index])<.25),JSON.stringify(geometry));
        await recoveryPage.screenshot({path:resolve(output,`settings-${settingsWidth}.png`)});
      }
    }
    await recoveryPage.evaluate(()=>localStorage.setItem('audit.keep-draft','keep'));
    // Both the desktop rail and the mobile list open a dedicated storage page.
    await recoveryPage.locator('[data-settings-page="data"]:visible').click();
    const [cleared]=await Promise.all([
      recoveryPage.waitForResponse(response=>response.url().endsWith('/api/cache/clear')),
      recoveryPage.locator('[data-action="clear-cache"]').click(),
    ]);
    assert.equal(cleared.status(),200);
    assert.equal(await recoveryPage.evaluate(()=>localStorage.getItem('audit.keep-draft')),'keep');
    report.scenarios.push({name:`${name}-spoiler-settings-cache`,spoiler:true,stableReveal:true,settingsAligned:true,clearCache:true});
    await closeAuditSurface(recoveryContext);
  }
  }
  assert.doesNotMatch(readFileSync(resolve(output,'server.log'),'utf8'), /"event":"server_error"|Traceback/);
  assert.ok(report.scenarios.every(scenario=>scenario.performanceBudgetPassed!==false),'Long-task performance budget exceeded; see scenario measurements');
} catch(error) {
  report.error=error.stack;process.exitCode=1;
  // Persist the original failure before CDP capture or console output can
  // stall. Windows PowerShell renders large native stderr dumps very slowly.
  writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));
  console.log(`P0 audit failed: ${error.stack}`);
  // CI keeps the failed gate closed and exposes only isolated fixture data.
  // Capture before closing pages so a delivery timeout has actionable evidence.
  report.failedPages=[];
  for(const client of [browser,peerBrowser]) for(const context of client?.contexts()||[]) for(const page of context.pages()) {
    try { report.failedPages.push(await page.evaluate(()=>({
      url:location.pathname,visibility:document.visibilityState,errors:window.auditErrors,
      chat:document.querySelector('.view-card.is-active')?.dataset.chatId,
      rows:[...document.querySelectorAll('.message-row')].slice(-5).map(row=>({id:row.dataset.messageId,text:row.querySelector('.message-body')?.textContent})),
      composer:document.querySelector('[data-message-input]')?.value,
      sendBusy:document.querySelector('[data-action="send"]')?.getAttribute('aria-busy'),
      scrollTop:document.querySelector('.message-area')?.scrollTop,
      photos:[...document.querySelectorAll('.message-area .attachment-image')].slice(-4).map(tile=>({
        id:tile.closest('.message-row')?.dataset.messageId,top:Math.round(tile.getBoundingClientRect().top),
        frames:[...tile.querySelectorAll('img')].map(img=>[img.dataset.previewQuality,img.naturalWidth,img.complete]),
      })),
      toasts:[...document.querySelectorAll('[role="status"],[role="alert"]')].map(node=>node.textContent).slice(-10),
      videos:[...document.querySelectorAll('.attachment-video')].slice(-3).map(card=>({id:card.closest('.message-row')?.dataset.messageId,
        image:card.querySelector('img')&&{complete:card.querySelector('img').complete,width:card.querySelector('img').naturalWidth,src:card.querySelector('img').getAttribute('src')}})),
    }))); } catch(captureError) { report.failedPages.push({captureError:captureError.message}); }
  }
  writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));
  console.log(`Failure diagnostics saved to ${output}`);
}
finally {
  writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));
  await closeAuditSurface(peerBrowser);
  await closeAuditSurface(browser);
  server.stdin.end();
  await new Promise(done => {
    if (server.exitCode !== null || server.signalCode !== null) { done(); return; }
    const timer = setTimeout(() => { server.kill(); done(); }, 5000);
    server.once('exit', () => { clearTimeout(timer); done(); });
  });
  writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));
  console.log(resolve(output,'report.json'));
  if(report.error)console.log(report.error);
}

// Closing a Chromium transport may stay pending after all assertions and reports.
// Exit only after the saved result; a failed assertion retains exit code 1.
process.exit(process.exitCode || 0);
