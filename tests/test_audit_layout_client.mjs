import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';
import {settleAuditLayout} from '../scripts/audit-layout-settled.mjs';

test('layout audit waits for finite navigation motion, preserves animations and bounds waiting', async () => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  try {
    const page = await browser.newPage();
    await page.setContent('<button style="width:44px;height:44px">Test</button><i></i><aside style="visibility:hidden"></aside>');
    const evaluate = expression => page.evaluate(expression);
    await evaluate(`document.querySelector('button').animate([{transform:'scale(0.5)'},{transform:'scale(1)'}], {duration:700,fill:'forwards'})`);
    await evaluate(`document.querySelector('i').animate([{opacity:0},{opacity:1}], {duration:100,iterations:Infinity})`);
    await evaluate(`document.querySelector('aside').animate([{opacity:0},{opacity:1}], {duration:12000})`);
    await settleAuditLayout(evaluate);
    assert.equal(await evaluate(`document.querySelector('button').getBoundingClientRect().width`), 44);
    assert.equal(await evaluate(`document.getAnimations().some(a => a.playState === 'running')`), true);
    await evaluate(`document.querySelector('button').animate([{transform:'scale(0.5)'},{transform:'scale(1)'}], {duration:10000})`);
    await assert.rejects(settleAuditLayout(evaluate, 100), /did not settle/);
  } finally { await browser.close(); }
});
