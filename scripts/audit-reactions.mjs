// Two independent Chromium sessions, a loopback Flask and real reaction mutations.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {closeSync,mkdtempSync,openSync,readFileSync} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {setTimeout as pause} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser,resolveAuditPython} from './audit-python.mjs';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const version=JSON.parse(readFileSync(join(root,'package.json'),'utf8')).version;
const dir=mkdtempSync(join(tmpdir(),'takt-reactions-'));
const socket=createServer();
socket.listen(0,'127.0.0.1');
await once(socket,'listening');
const port=String(socket.address().port);
socket.close();
await once(socket,'close');
const base='http://127.0.0.1:'+port;
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(TAKT_|GIPHY_|GOOGLE_|OPENAI_)/.test(k)));
Object.assign(env,{PORT:port,TAKT_HOST:'127.0.0.1',TAKT_AUDIT_FIXTURE:dir,TAKT_DATABASE:join(dir,'audit.sqlite3'),
  TAKT_UPLOAD_FOLDER:join(dir,'uploads'),TAKT_BACKUP_FOLDER:join(dir,'backup'),TAKT_COOKIE_SECURE:'0',TAKT_PRODUCTION:'0',
  TAKT_DEMO_MODE:'1',TAKT_FEEDS_ENABLED:'0',TAKT_FEEDS_POLLING_ENABLED:'0',TAKT_BREACH_CHECK:'0',TAKT_STUN_URLS:'',
  TAKT_RELEASE:version,TAKT_SECRET_KEY:randomBytes(32).toString('hex')});
const log=openSync(join(dir,'server.log'),'wx',0o600);
const server=spawn(resolveAuditPython(root),['-I','-B','scripts/run-audit-server.py'],
  {cwd:root,env,stdio:['pipe',log,log],windowsHide:true});
closeSync(log);
const errors=[], sides=new Set(), observations=[];
const menu='[data-message-menu]', picker=menu+' .reaction-picker', actions=menu+' .message-menu-actions';
const trigger='[data-message-action="more-reactions"]', input='[data-message-input]';
const row=id=>'.message-row[data-message-id="'+id+'"]';
const choice=emoji=>'[data-message-reaction="'+emoji+'"]';
const draft='Черновик не должен исчезнуть';
const reactions=['😮','😢','🌚','👏','❤️','👎','👍','🔥','🥰','😂','🙏','🎯','🙌','🤝','🗑️'];
let browser, desktop, phone, stage='start';

async function session(mobile) {
  const viewport=mobile?{width:390,height:844}:{width:1350,height:800};
  const context=await browser.newContext({viewport,isMobile:mobile,hasTouch:mobile,serviceWorkers:'block'});
  context.setDefaultTimeout(9500);
  await context.route('**/*',route=>new URL(route.request().url()).origin===base ? route.continue() : route.abort());
  const login=await context.request.post(base+(mobile?'/api/auth/login':'/api/auth/demo'),
    {data:mobile?{username:'anton',password:'demo12345'}:{}});
  assert.equal(login.status(),200);
  const headers={'X-CSRF-Token':(await login.json()).csrf_token};
  const page=await context.newPage();
  page.on('pageerror',error=>errors.push(error.message.slice(0,140)));
  if (mobile) await page.addInitScript(()=>{
    // Chromium headless lacks an IME. Only emulate the viewport occlusion.
    // Focus, taps, long presses, resize handlers and layout stay in the app.
    const view=visualViewport, initial=Object.getOwnPropertyDescriptor(VisualViewport.prototype,'height').get;
    let clipped=0;
    Object.defineProperty(view,'height',{get:()=>clipped||initial.call(view)});
    window.keyboardTo=height=>{clipped=height;view.dispatchEvent(new Event('resize'));};
  });
  const send=async body=>{
    const posted=await context.request.post(base+'/api/chats/1/messages',
      {headers,data:{body,client_id:'reaction-'+randomBytes(9).toString('hex')}});
    assert.equal(posted.status(),201);
    return (await posted.json()).message.id;
  };
  return {page,send};
}

async function open(page,id) {
  await page.goto(base,{waitUntil:'domcontentloaded'});
  await page.locator('.view-card[data-chat-id="1"]').click();
  await page.locator(row(id)+' .message-body').waitFor();
  assert.equal(await page.locator('#messenger-app').getAttribute('data-release'),version);
}

async function point(page,id,edge) {
  const body=page.locator(row(id)+' .message-body');
  // Opening a conversation and resizing the keyboard both restore its scroll
  // anchor. Wait for two stable frames at the requested edge before touching.
  let hit;
  for(let trial=0;trial<6;trial++) {
    await body.evaluate((node,edge)=>{
      const area=node.closest('.message-area'), frame=area.getBoundingClientRect(), item=node.getBoundingClientRect();
      const top=edge==='top'?frame.top+12:frame.bottom-item.height-12;
      area.scrollBy({top:item.top-top,behavior:'instant'});
    },edge);
    await pause(180);
    hit=await body.evaluate((node,edge)=>{
      const frame=node.closest('.message-area').getBoundingClientRect(), item=node.getBoundingClientRect();
      const y=edge==='top'?item.top+10:item.bottom-10;
      let x=edge==='top'?item.left+20:item.right-20;
      // The jump-to-latest control floats in the lower right corner.
      if (document.elementFromPoint(x,y)?.closest('.conversation-jump-bottom')) x=Math.max(item.left+20,x-60);
      const target=document.elementFromPoint(x,y);
      return {x,y,gap:edge==='top'?item.top-frame.top:frame.bottom-item.bottom,
        id:target?.closest('.message-row')?.dataset.messageId, target:target?.className};
    },edge);
    if (hit.id===String(id) && Math.abs(hit.gap-12)<2) return hit;
  }
  assert.fail('Unstable message target '+JSON.stringify(hit));
}

async function geometry(page,mobile) {
  const layout=await page.evaluate(({picker,actions})=>{
    const rect=s=>{
      const {x,y,width,height}=document.querySelector(s).getBoundingClientRect();
      return {x,y,width,height};
    };
    return {p:rect(picker),a:rect(actions),w:visualViewport.width,h:visualViewport.height};
  },{picker,actions});
  const {p,a,w,h}=layout;
  for (const r of [p,a]) {
    assert.ok(r.width>0 && r.height>=43 && r.x>=-1 && r.y>=-1 && r.x+r.width<=w+1 && r.y+r.height<=h+1,
      'Menu outside visible viewport '+JSON.stringify(layout));
  }
  if (mobile) assert.ok(p.y+p.height<=a.y && a.y-p.y-p.height<=12,JSON.stringify(layout));
  else {
    assert.ok(p.x+p.width<=a.x+1 || p.x>=a.x+a.width-1,JSON.stringify(layout));
    sides.add(p.x<a.x?'left':'right');
  }
  return layout;
}

async function flyout(id,edge,emoji) {
  const page=desktop.page;
  stage='desktop '+edge+' '+emoji;
  const {x,y}=await point(page,id,edge);
  await page.mouse.click(x,y,{button:'right'});
  const button=page.locator(trigger);
  await button.hover();
  await page.locator(picker).waitFor();
  await pause(170);
  const {p}=await geometry(page,false);
  const from=await button.boundingBox(), to=await page.locator(picker+' '+choice(emoji)).boundingBox();
  const start={x:from.x+from.width/2,y:from.y+from.height/2};
  const end={x:p.x+p.width/2,y:Math.min(p.y+p.height-18,to.y+to.height/2)};
  if (!observations.length) {
    await page.mouse.move(start.x,start.y+50);
    await page.locator(picker).waitFor({state:'hidden',timeout:1200});
    await button.hover();
    await page.locator(picker).waitFor();
    await pause(170);
  }
  // Cross the menu diagonally, more slowly than the ordinary hover timeout.
  for(let step=1;step<=12;step++) {
    await page.mouse.move(start.x+(end.x-start.x)*step/12,start.y+(end.y-start.y)*step/12);
    await pause(45);
  }
  await pause(270);
  assert.ok(await page.locator(picker).isVisible(),'Pointer lost flyout '+JSON.stringify({start,end,p}));
  await page.locator(picker+' '+choice(emoji)).click();
}

async function phoneMenu(id,edge,emoji,width,height,hold=false) {
  const page=phone.page;
  stage='mobile '+width+' '+edge+' '+emoji;
  await page.setViewportSize({width,height:820});
  const editor=page.locator(input);
  await editor.focus();
  await page.evaluate(h=>keyboardTo(h),height);
  await page.waitForFunction(()=>document.documentElement.hasAttribute('data-composer-keyboard'));
  await pause(350);
  const {x,y}=await point(page,id,edge);
  assert.ok(y>0 && y<height,'Keyboard covers selected message '+JSON.stringify({x,y,height}));
  if (hold) {
    const cdp=await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
    await pause(650);
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await cdp.detach();
  } else await page.touchscreen.tap(x,y);
  await page.locator(menu).waitFor({timeout:2600});
  await pause(170);
  await geometry(page,true);
  await page.locator('[data-menu-reactions]').tap();
  await geometry(page,true);
  assert.equal(await page.locator(picker+' [data-message-reaction]:visible').count(),15);
  // The keyboard retracts after the menu takes focus.
  for(const next of [height+85,0]) {
    await page.evaluate(h=>keyboardTo(h),next);
    await pause(100);
    await geometry(page,true);
  }
  await page.locator(picker+' '+choice(emoji)).tap();
  assert.equal(await editor.innerText(),draft);
}

async function agree(id,emoji,mine,his) {
  stage+=' → sync '+Number(mine)+Number(his);
  const count=Number(mine)+Number(his);
  await Promise.all([[desktop.page,mine],[phone.page,his]].map(async ([page,active])=>{
    await page.waitForFunction(({selector,count,active,emoji})=>{
      const badges=document.querySelectorAll(selector);
      if (!count) return !badges.length;
      return badges.length===1 && badges[0].getAttribute('aria-pressed')===String(active)
        && badges[0].getAttribute('aria-label')===emoji+' · '+count;
    },{selector:row(id)+' .message-reaction'+choice(emoji),count,active,emoji});
  }));
  observations.push(emoji+':'+count);
}

try {
  for(let i=0;i<140;i++) {
    assert.equal(server.exitCode,null);
    try {if ((await fetch(base+'/api/version')).ok) break;} catch {}
    await pause(100);
  }
  browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true,
    args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
  desktop=await session(false);
  phone=await session(true);
  const spacer='Фрагмент длинной истории\n'.repeat(20);
  await desktop.send(spacer+'I');
  await phone.send(spacer+'II');
  const a=await desktop.send('Сообщение для проверки');
  const b=await phone.send('Сообщение собеседника с длинной строкой, проверяем переход мыши в список быстрых реакций.');
  await desktop.send(spacer+'III');
  await phone.send(spacer+'IV');
  await Promise.all([open(desktop.page,a),open(phone.page,b)]);
  await phone.page.locator(input).fill(draft);
  const cases=[[a,'top',390,426],[b,'bottom',320,364],[b,'top',390,352],[a,'bottom',320,414]];
  for (const [index,emoji] of reactions.entries()) {
    const [id,edge,width,height]=cases[index%cases.length];
    await flyout(id,edge,emoji);
    await agree(id,emoji,true,false);
    await phoneMenu(id,edge,emoji,width,height,edge==='bottom');
    await agree(id,emoji,true,true);
    await desktop.page.locator(row(id)+' .message-reaction'+choice(emoji)).click();
    await agree(id,emoji,false,true);
    await phone.page.locator(row(id)+' .message-reaction'+choice(emoji)).tap();
    await agree(id,emoji,false,false);
  }
  assert.equal(sides.size,2);
  assert.deepEqual(errors,[]);
  console.log('Takt reactions verified',JSON.stringify({version,sides:[...sides],reactions:reactions.length,operations:observations.length}));
} catch(error) {
  console.error('Reaction fixture',dir,stage,observations,errors);
  throw error;
} finally {
  await browser?.close();
  if (server.exitCode===null) { server.stdin.end(); await once(server,'exit'); }
}
