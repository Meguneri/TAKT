import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const read = name => readFileSync(new URL('../'+name, import.meta.url), 'utf8');
test('desktop time marks only use the current visible history and stay clear of messages', async t => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(()=>browser.close());
  const page = await browser.newPage({viewport:{width:1280,height:760}});
  const nav = read('templates/messenger.html').match(/<nav class="message-map".*?<\/nav>/)[0];
  await page.setContent(`<!doctype html><html data-theme="dark"><style>${read('static/css/messenger.css')}
    .message-stage {width:900px;height:650px}</style>
    <div class="message-stage"><section class="message-area"></section>${nav}</div></html>`);
  await page.addScriptTag({content:read('static/js/message-map.js')});
  await page.evaluate(()=>{
    const messages=Array.from({length:1001},(_,i)=>({
      id:i+1,chat_id:7,created_at:'12:30',body:'private body',mine:i%200===0,
    }));
    const make=(tag,cls,text='')=>Object.assign(document.createElement(tag),{className:cls||'',textContent:text});
    window.state={current:7,session:1,messages,clicks:[]};
    window.sync=TaktMessageMap({
      messageArea:document.querySelector('.message-area'),
      getActiveChatId:()=>state.current, getRenderedChatId:()=>7, getSessionGeneration:()=>state.session,
      make, tr:(_,en)=>en, formatTime:time=>time,formatConversationDate:()=>'Today',
      jump:id=>state.clicks.push(id),
    });
    sync({id:7},messages);
  });
  const points=page.locator('[data-point]');
  assert.equal(await points.count(),11);
  assert.equal(await points.last().getAttribute('data-point'),'1001');
  assert.equal(await points.first().getAttribute('aria-label'),'Go to message · Today · 12:30');
  assert.ok(!await page.locator('[data-message-map]').evaluate(n=>n.innerHTML.includes('private body')));
  const point=await points.first().elementHandle();
  await page.evaluate(()=>sync({id:7},state.messages));
  assert.ok(await point.evaluate(n=>n.isConnected));
  assert.ok(await page.evaluate(()=>{
    const area=document.querySelector('.message-area'),map=document.querySelector('[data-message-map]');
    return area.getBoundingClientRect().right-parseFloat(getComputedStyle(area).paddingRight)<=map.getBoundingClientRect().left;
  }));
  await points.last().click();
  await page.evaluate(()=>{state.current=8});
  await point.click();
  await page.evaluate(()=>{state.current=7;state.session++});
  await point.click();
  assert.deepEqual(await page.evaluate(()=>state.clicks),[1001]);
  await page.evaluate(()=>{
    const list=state.messages.slice(0,8);
    for(const [i,prop] of ['deleted','pending','failed','provisional'].entries()) list[i][prop]=true;
    list[4].chat_id=9;
    list[5].id=-10;
    sync({id:7},list);
  });
  assert.deepEqual(await points.evaluateAll(ns=>ns.map(n=>n.dataset.point)),['7','8']);
  await page.evaluate(()=>document.querySelector('.message-stage').style.width='500px');
  assert.ok(!await points.first().isVisible());
  await page.setViewportSize({width:390,height:844});
  await page.waitForFunction(()=>!document.querySelector('[data-point]'));
  await page.setViewportSize({width:1280,height:760});
  await page.waitForFunction(()=>document.querySelector('[data-point]'));
  await page.evaluate(()=>sync({id:7,feed_key:'news'},state.messages));
  assert.equal(await points.count(),0);
  await page.evaluate(()=>{sync({id:7},state.messages);sync()});
  assert.equal(await points.count(),0);
});
