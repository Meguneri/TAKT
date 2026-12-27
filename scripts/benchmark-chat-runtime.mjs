// Run the same disposable conversation and browser against either release.
import assert from 'node:assert/strict';
import {spawn,spawnSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync,openSync,closeSync,mkdtempSync} from 'node:fs';
import {createServer} from 'node:net';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {tmpdir} from 'node:os';
import {chromium} from 'playwright-core';
import {resolveAuditPython,resolveAuditBrowser} from './audit-python.mjs';

const root=process.cwd(),source=resolve(process.env.TAKT_BENCH_ROOT || root);
const output=resolve(process.env.TAKT_AUDIT_OUTPUT || mkdtempSync(resolve(tmpdir(),'takt-chat-')));
if(process.env.TAKT_AUDIT_OUTPUT) mkdirSync(output);
// Run each side in a new process with its own SQLite fixture and browser.
// A failed comparison must still leave the other side's diagnostics.
if (process.env.TAKT_BENCH_COMPARE) {
  const widths = process.env.TAKT_BENCH_WIDTH ? [Number(process.env.TAKT_BENCH_WIDTH)] : [390,1440];
  const summary = [];
  let failed = false;
  for (const width of widths) {
    const versions = [['baseline',resolve(process.env.TAKT_BENCH_COMPARE)],['current',source]];
    for (const [label,directory] of versions) {
      const destination = resolve(output,label+'-'+width);
      const run = spawnSync(process.execPath,[...process.execArgv,fileURLToPath(import.meta.url)],{
        stdio:'inherit',env:{...process.env,TAKT_BENCH_COMPARE:'',TAKT_BENCH_WIDTH:String(width),
          TAKT_BENCH_ROOT:directory,TAKT_AUDIT_OUTPUT:destination},
      });
      if (run.status !== 0) {
        failed = true;
        console.error(label,width,run.error || run.signal || run.status);
      }
      try {
        const data = JSON.parse(readFileSync(resolve(destination,'report.json'),'utf8'));
        for (const scenario of data.scenarios) {
          summary.push({label,version:data.version,browser:data.browser,theme:scenario.theme,
            width,cpu:scenario.cpu,passed:run.status===0,errors:scenario.errors,
            firstRowMs:Object.fromEntries(scenario.startups.map(s=>[s.name,s.firstRowMs])),
            phases:scenario.phases.map(({name,maxTask,overBudget,frameP95})=>({name,maxTask,overBudget,frameP95}))});
        }
      } catch(error) { failed=true;console.error(error.message); }
      writeFileSync(resolve(output,'comparison.json'),JSON.stringify(summary,null,2));
    }
  }
  console.log('Comparison',resolve(output,'comparison.json'));
  process.exit(failed?1:0);
}
const socket=createServer();await new Promise(done=>socket.listen(0,'127.0.0.1',done));
const port=socket.address().port;await new Promise(done=>socket.close(done));
const base='http://127.0.0.1:'+port;
const python=resolveAuditPython(root);
const isolated=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('TAKT_')));
const env={...isolated,TAKT_AUDIT_FIXTURE:output,TAKT_DATABASE:resolve(output,'audit.sqlite3'),
  TAKT_UPLOAD_FOLDER:resolve(output,'uploads'),TAKT_BACKUP_FOLDER:resolve(output,'backups'),TAKT_DEMO_MODE:'1',
  TAKT_PRODUCTION:'0',TAKT_BREACH_CHECK:'0',TAKT_COOKIE_SECURE:'0',TAKT_FEEDS_ENABLED:'0',TAKT_FEEDS_POLLING_ENABLED:'0',
  TAKT_HOST:'127.0.0.1',PORT:String(port),TAKT_SECRET_KEY:'isolated-chat-runtime-benchmark'};
const fixture=args=>{
  const r=spawnSync(python,args,{cwd:source,env,encoding:'utf8',timeout:30000});
  assert.equal(r.status,0,r.error?.message || r.stderr);
};
fixture(['scripts/seed-performance.py']);
fixture(['-c',`
import os,sqlite3
from datetime import datetime,UTC
with sqlite3.connect(os.environ['TAKT_DATABASE']) as db:
    photo = db.execute("SELECT id FROM attachments WHERE content_type='image/png' AND chat_id=2 ORDER BY id LIMIT 1").fetchone()[0]
    db.execute("UPDATE attachments SET chat_id=1,uploader_id=2 WHERE id=?", (photo,))
    db.execute("UPDATE messages SET chat_id=1,sender_id=2,body='Контрольное фото',created_at=? WHERE attachment_id=?",
               (datetime.now(UTC).isoformat(timespec='seconds'),photo))
`]);
const log=openSync(resolve(output,'server.log'),'w');
// Playwright routing disables Chromium's HTTP cache. Refuse API access at the
// fixture instead so genuinely cached, private posters can survive a restart.
const gate=resolve(output,'network.txt');
writeFileSync(gate,'online');
const server=spawn(python,['-c',`
import os,runpy
from pathlib import Path
from flask import request
root = Path(os.environ['TAKT_AUDIT_FIXTURE']).resolve()
if Path(os.environ['TAKT_DATABASE']).resolve() != root / 'audit.sqlite3':
    raise SystemExit('Refusing to start an unisolated server')
from app import app
@app.before_request
def check_test_network():
    if request.path.startswith('/api/') and (root / 'network.txt').read_text() == 'offline':
        return 'Offline fixture', 503, {'Cache-Control': 'no-store'}
runpy.run_path('scripts/run-audit-server.py',run_name='__main__')
`],{cwd:source,env,stdio:['pipe',log,log]});closeSync(log);
let browser;
const report={version:JSON.parse(readFileSync(resolve(source,'package.json'))).version,scenarios:[]};
const save=()=>writeFileSync(resolve(output,'report.json'),JSON.stringify(report,null,2));
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const rounded=n=>Math.round(n*10)/10;
const max=values=>Math.round(Math.max(0,...values));
const percentile=(items,p)=>[...items].sort((a,b)=>a-b)[Math.max(0,Math.ceil(items.length*p)-1)]||0;
try {
  for(let i=0;i<100;i++) {
    assert.equal(server.exitCode,null,'fixture failed');
    try {if((await fetch(base+'/api/version')).ok) break;} catch {}
    await delay(100);
  }
  browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true,args:[
    '--disable-background-networking','--proxy-server=http://127.0.0.1:1','--proxy-bypass-list=localhost;127.0.0.1',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
  ]});
  report.browser=browser.version();
  console.log('Runtime',report.version,report.browser,output);
  for(const theme of (process.env.TAKT_BENCH_THEMES || 'graphite,aurora').split(',')){
    assert.ok(['aurora','graphite'].includes(theme));
    const width=Number(process.env.TAKT_BENCH_WIDTH||390),mobile=width<820;
    assert.ok(Number.isInteger(width) && width>=320 && width<=3840,'Invalid benchmark viewport width');
    const cpu=mobile?4:1,viewport={width,height:mobile?844:900};
    const result={theme,cpu,viewport,startups:[],phases:[],errors:[]};report.scenarios.push(result);
    const context=await browser.newContext({viewport,isMobile:mobile,hasTouch:mobile,serviceWorkers:'block'});
    const auth=await (await context.request.post(base+'/api/auth/demo')).json();
    const current=await (await context.request.get(base+'/api/state')).json();
    const prefs=await context.request.patch(base+'/api/preferences/appearance',{headers:{'X-CSRF-Token':auth.csrf_token},
      data:{theme,message_color:'blue',expected_updated_at:current.appearance?.updated_at || null}});
    assert.ok(prefs.ok(),await prefs.text());
    await context.addInitScript(variant=>{
      if(location.search==='?run=cold' && !localStorage.getItem('takt.theme'))localStorage.setItem('takt.theme',variant);
      const tasks=[],frames=[],variants=[],slowFrames=[],ready=new Set(),regressions=new Set(),resized=new Set();
      // Record only painted loading states. A class added and removed during
      // the same render pass is invisible and does not count as a flicker.
      let watched=null,previousSize;
      const sizeObserver=new ResizeObserver(entries=>{
        for(const {target,contentRect} of entries){
          if(target!==watched || !target.isConnected || contentRect.width<=0)continue;
          const id=target.closest('.message-row')?.dataset.messageId;
          if(previousSize && id===previousSize.id && Math.abs(contentRect.height-previousSize.height)>1)resized.add(id);
          previousSize={id,height:contentRect.height};
        }
      });
      new PerformanceObserver(list=>tasks.push(...list.getEntries().map(e=>[e.startTime,e.duration]))).observe({type:'longtask'});
      if(PerformanceObserver.supportedEntryTypes.includes('long-animation-frame')){
        new PerformanceObserver(list=>{
          for(const e of list.getEntries()){
            slowFrames.push({start:e.startTime,ms:Math.round(e.duration),
              layout:e.styleAndLayoutStart?Math.round(e.startTime+e.duration-e.styleAndLayoutStart):0,
              scripts:e.scripts.map(s=>({name:s.sourceFunctionName||s.invoker,
                ms:Math.round(s.duration),forced:Math.round(s.forcedStyleAndLayoutDuration)}))});
          }
        }).observe({type:'long-animation-frame'});
      }
      const frame=t=>{
        frames.push(t);
        const next=document.documentElement.dataset.themeVariant;
        if(variants.at(-1)!==next)variants.push(next);
        if(!window.probe.started){
          const photo=document.querySelector('.message-area .attachment-image');
          const id=photo?.closest('.message-row')?.dataset.messageId;
          if(id && photo.classList.contains('is-loading') && ready.has(id))regressions.add(id);
          if(id && !photo.classList.contains('is-loading') && photo.querySelector('img')?.naturalWidth){
            ready.add(id);
            if(photo!==watched){sizeObserver.disconnect();watched=photo;sizeObserver.observe(photo);}
          }
        }
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
      window.probe={tasks,frames,variants,slowFrames,regressions,resized,sizeObserver};
    },theme);
    const row='.message-row[data-message-id]:not(.is-window-retained)';
    let page,cdp,area,card;
    const freshTab=async()=>{
      await page?.close();
      page=await context.newPage();page.setDefaultTimeout(20000);
      page.on('pageerror',error=>result.errors.push(error.message));
      cdp=await context.newCDPSession(page);
      await cdp.send('Emulation.setCPUThrottlingRate',{rate:cpu});
      area=page.locator('.message-area');
      card=page.locator('.view-card[data-chat-id="1"]');
    };
    const open=async name=>{
      const t=performance.now();
      await page.goto(base+'/?run='+name,{waitUntil:'domcontentloaded',timeout:45000});
      await card.first().waitFor();
      const listMs=performance.now()-t;
      await card.first().evaluate(node=>node.click());
      await area.locator(row).last().waitFor();
      const firstMs=performance.now()-t;
      await delay(500);
      const readyAt500=await page.evaluate(()=>[...document.querySelectorAll('.message-media-open img')].some(i=>i.complete&&i.naturalWidth));
      if(!readyAt500)await page.waitForFunction(()=>[...document.querySelectorAll('.message-media-open img')].some(i=>i.complete&&i.naturalWidth),null,{timeout:2500}).catch(()=>{});
      const state=await page.evaluate(()=>({variants:window.probe.variants,current:document.documentElement.dataset.themeVariant,
        online:navigator.onLine,repeatedLoading:[...window.probe.regressions],resized:[...window.probe.resized],
        rows:document.querySelectorAll('.message-row[data-message-id]').length,
        readyImages:[...document.querySelectorAll('.message-media-open img')].filter(i=>i.complete&&i.naturalWidth).length}));
      result.startups.push({name,listMs:Math.round(listMs),firstRowMs:Math.round(firstMs),readyAt500,...state});
      save();
      assert.equal(state.current,theme);
      assert.ok(!state.variants.includes('aestryon'),'wrong theme shown at startup');
      if(!state.readyImages || state.repeatedLoading.length || state.resized.length)result.errors.push('unstable poster at '+name);
      if(name==='offline')assert.equal(state.online,false);
      console.log(theme,name,Math.round(firstMs)+' ms',state.rows+' rows',state.readyImages+' images');
    };
    await freshTab();await open('cold');
    await page.waitForFunction(()=>[...document.querySelectorAll('.message-media-open img')].some(i=>i.complete&&i.naturalWidth));
    await delay(1000);
    if(!process.env.TAKT_BENCH_PROFILE_ONLY){
      await open('repeat');await freshTab();await open('restart');
      // Like a packaged WebView the shell remains local while all API traffic fails.
      const network=offline=>cdp.send('Network.overrideNetworkState',{offline,latency:0,downloadThroughput:-1,uploadThroughput:-1});
      await freshTab();writeFileSync(gate,'offline');await network(true);await open('offline');
      const resumed=page.waitForResponse(r=>r.url().startsWith(base+'/api/state') && r.ok());
      writeFileSync(gate,'online');await network(false);await page.evaluate(()=>window.dispatchEvent(new Event('online')));
      await resumed;await delay(500);
      assert.ok(await area.locator(row).count());
      result.reconnected=await page.evaluate(()=>({variants:window.probe.variants,
        repeatedLoading:[...window.probe.regressions],resized:[...window.probe.resized],
        ready:Boolean(document.querySelector('.message-area .attachment-image:not(.is-loading) img')?.naturalWidth)}));
      if(!result.reconnected.ready || result.reconnected.variants.includes('aestryon')
         || result.reconnected.repeatedLoading.length || result.reconnected.resized.length)result.errors.push('unstable reconnect');
      await open('online');
    }
    await page.evaluate(()=>{window.probe.started=true;window.probe.sizeObserver.disconnect();});
    const phase=async(name,action)=>{
      const start=await page.evaluate(()=>performance.now());
      await action();await delay(300);
      const {tasks,gaps,elapsed,slowFrames}=await page.evaluate(t=>{
        const frames=window.probe.frames.filter(f=>f>=t);
        return {tasks:window.probe.tasks.filter(([time])=>time>=t).map(([time,duration])=>[Math.round(time-t),duration]),
          slowFrames:window.probe.slowFrames.filter(f=>f.start>=t),
          gaps:frames.slice(1).map((f,i)=>f-frames[i]),elapsed:performance.now()-t};
      },start);
      const data={name,at:rounded(start-result.profileOrigin),elapsed:rounded(elapsed),maxTask:max(tasks.map(t=>t[1])),longTasks:tasks.length,
        overBudget:tasks.filter(t=>t[1]>=(mobile?250:120)).length,frameP95:rounded(percentile(gaps,.95)),maxFrame:max(gaps),tasks,slowFrames};
      result.phases.push(data);save();
      console.log(theme,name,'max task',data.maxTask,'frame P95',data.frameP95);
    };
    result.profileOrigin=await page.evaluate(()=>performance.now());
    if(process.env.TAKT_AUDIT_PROFILE){
      await cdp.send('Profiler.enable');await cdp.send('Profiler.setSamplingInterval',{interval:2000});await cdp.send('Profiler.start');
    }
    result.history=[];
    const scroll=async()=>{
      await area.evaluate(node=>{
        node.dispatchEvent(new WheelEvent('wheel',{deltaY:-600,bubbles:true}));
        // Reassigning one fixed scrollTop never generates another scroll event.
        node.scrollTop=node.scrollTop===60?20:60;
      });
      await delay(450);
      const state=await area.evaluate(el=>{
        const rows=el.querySelectorAll('.message-row[data-message-id]:not(.is-window-retained)');
        const viewport=el.getBoundingClientRect();
        // An editor can remain mounted far above the current history window.
        // Count actual visible text instead of treating its negative top as a pass.
        for (const row of rows) {
          const rect=row.getBoundingClientRect();
          if (rect.bottom>viewport.top+1 && rect.top<viewport.bottom) {
            return {rows:rows.length,id:row.dataset.messageId,top:Math.round(rect.top-viewport.top)};
          }
        }
        return {rows:rows.length,id:null,top:null};
      });
      result.history.push(state);
      assert.ok(state.rows>0&&state.rows<=72,JSON.stringify(state));
      if(!state.id || state.top>=90) result.errors.push('blank top '+JSON.stringify(state));
    };
    await phase('scroll',async()=>{for(let i=0;i<12;i++)await scroll();});
    if(new Set(result.history.map(h=>h.id)).size<3)result.errors.push('history did not advance');
    if(process.env.TAKT_BENCH_INTERACTIONS==='1'){
      const {exerciseChatInteractions}=await import('./audit-chat-interactions.mjs');
      await exerciseChatInteractions({page,area,row,mobile,phase,delay,cdp,result});
    }
    const input=page.locator('[data-message-input]');
    await phase('typing',async()=>{
      await input.pressSequentially('Проверка ввода длинного сообщения в чате',{delay:25});
      await input.fill('');
    });
    await phase('openEditor',async()=>{
      const target=page.locator(row+'.outgoing').filter({has:page.locator('.message-body')}).last();
      await target.scrollIntoViewIfNeeded();
      await target.locator('[data-action="message-menu"]').evaluate(button=>button.click());
      await page.locator('[data-action="menu-edit"]').click();
    });
    await phase('edit',async()=>{
      const editor=page.locator('.inline-message-edit-input');
      await editor.fill('Несохранённое изменение для проверки прокрутки');
      await editor.evaluate(node=>{node.setSelectionRange(4,8);window.probe.editor=node;});
      for(let i=0;i<3;i++)await scroll();
      assert.ok(await editor.evaluate(node=>node===window.probe.editor && node.selectionStart===4 && node.selectionEnd===8));
      await editor.press('Escape');
    });
    if(process.env.TAKT_AUDIT_PROFILE){
      const {profile}=await cdp.send('Profiler.stop');
      writeFileSync(resolve(output,theme+'.cpuprofile'),JSON.stringify(profile));
    }
    await context.close();save();
  }
  assert.deepEqual(report.scenarios.flatMap(s=>s.errors),[]);
}finally{
  save();server.stdin.end();await browser?.close();
}
