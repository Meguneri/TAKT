// Manual, repeatable rendering probe. No account, private photos or network.
// Timings describe this machine and this Chromium process, not hardware FPS.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright-core');

async function populate() {
  const sheet = document.querySelector('#sheet'), input = document.querySelector('#files');
  const canvas = document.createElement('canvas'), context = canvas.getContext('2d');
  const extra = new DataTransfer();
  // Four samples are already checked. Use a mix of portrait and landscape files.
  for (let i=0; i<16; i++) {
    canvas.width=i%3?1440:900; canvas.height=i%3?960:1440;
    context.drawImage(sheet,(i%4)*384+5,(Math.floor(i/4)%3)*341+3,372,334,0,0,canvas.width,canvas.height);
    const blob = await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.96));
    extra.items.add(new File([blob],'Test-'+i+'.jpg',{type:blob.type}));
  }
  input.files=extra.files;
  input.dispatchEvent(new Event('change',{bubbles:true}));
}

async function measure(page,session,rate) {
  await session.send('Emulation.setCPUThrottlingRate',{rate});
  const start = await page.evaluate(async()=>{
    const rack=document.querySelector('.photo-rack');
    rack.scrollTop=0;
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const first=rack.querySelector('.photo-thumb').getBoundingClientRect(), view=rack.getBoundingClientRect();
    const ids=()=>[...rack.children].map(node=>node.dataset.photoId);
    const order=ids(), end=rack.scrollHeight-rack.clientHeight;
    let prior,request,insertions=0;
    const intervals=[],long=[];
    const sample=time=>{
      if(prior) intervals.push(time-prior);
      prior=time; request=requestAnimationFrame(sample);
    };
    const observer=new PerformanceObserver(entries=>long.push(...entries.getEntries().map(item=>item.duration)));
    const moves=new MutationObserver(records=>{for(const change of records)insertions+=change.addedNodes.length;});
    window.startMeasurement=()=>{
      observer.observe({entryTypes:['longtask']});
      moves.observe(rack,{childList:true});
      request=requestAnimationFrame(sample);
    };
    window.finishMeasurement=()=>{
      observer.disconnect();moves.disconnect();cancelAnimationFrame(request);
      const ordered=ids();
      const matches=ordered.join()===order.slice(1).concat(order[0]).join() &&
        [...rack.querySelectorAll('.photo-mark')].every((node,i)=>!node.textContent && node.getAttribute('aria-label')==='Убрать фото '+(i+1));
      const sorted=intervals.sort((a,b)=>a-b);
      const percentile=p=>Number(sorted[Math.floor(sorted.length*p)].toFixed(1));
      return {matches,insertions,frames:sorted.length,medianMs:percentile(.5),p95Ms:percentile(.95),maxMs:percentile(.999),longTasks:long};
    };
    return {x:first.left+20,y:first.top+first.height*.64,right:view.right-8,bottom:view.bottom-6,end};
  });
  const touch=(type,x,y)=>session.send('Input.dispatchTouchEvent',{type,touchPoints:x==null?[]:[{x,y,id:1}]});
  await touch('touchStart',start.x,start.y);
  await page.locator('.photo-tile.is-dragging').waitFor({timeout:3000});
  await page.evaluate(()=>startMeasurement());
  for(let i=1;i<=14;i++) {
    await touch('touchMove',start.x+(start.right-start.x)*i/14,start.y+(start.bottom-start.y)*i/14);
  }
  // Observe the last row without polling for layout on the throttled thread.
  await page.locator('.photo-rack').evaluate((node,end)=>new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(new Error('The last row never arrived')),8000);
    const check=()=>{
      if(node.scrollTop<end-1)return;
      clearTimeout(timeout);node.removeEventListener('scroll',check);resolve();
    };
    node.addEventListener('scroll',check,{passive:true});
    check();
  }),start.end);
  await page.waitForTimeout(240);
  const limit=await page.locator('.photo-rack').evaluate(node=>node.scrollHeight-node.clientHeight);
  assert.ok(Math.abs(limit-start.end)<=1,'Holding at the edge expanded the grid');
  await touch('touchEnd');
  await page.waitForTimeout(320);
  const stats=await page.evaluate(()=>finishMeasurement());
  assert.ok(stats.frames && stats.matches,'A long press must move the first photo to the last place');
  assert.equal(stats.insertions,1,'Only the first photo should move in the DOM');
  console.log(JSON.stringify({rate,...stats}));
}

(async()=>{
  const {resolveAuditBrowser}=await import('../../../scripts/audit-python.mjs');
  const browser=await chromium.launch({executablePath:resolveAuditBrowser()});
  try {
    const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.route(/^https?:/,route=>{errors.push('Remote request');return route.abort();});
    await page.setContent(fs.readFileSync(process.argv[2]||path.join(__dirname,'Takt-Gallery-Live.html'),'utf8'));
    await page.waitForSelector('html[data-ready][data-artwork]');
    await page.evaluate(populate);
    await page.waitForFunction(()=>document.querySelectorAll('.photo-tile.is-checked').length===20 &&
      document.querySelector('.photo-count small')?.textContent && [...document.querySelectorAll('.photo-thumb img')].every(i=>i.naturalWidth));
    await page.locator('[data-photo-action=grid]').tap();
    await page.evaluate(()=>Promise.all(document.getAnimations().filter(a=>a.effect.getTiming().iterations!==Infinity).map(a=>a.finished.catch(()=>{}))));
    const session=await page.context().newCDPSession(page);
    for(const rate of [1,4]) await measure(page,session,rate);
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
