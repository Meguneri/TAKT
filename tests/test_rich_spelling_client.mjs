import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const source = readFileSync(new URL('../static/js/spelling.js', import.meta.url), 'utf8');

// The rich editor owns its document and undo history. Exercise the public
// adapter contract without inserting spelling nodes into that document.
async function mountRich(page, html) {
  await page.setContent(`<style>
    .host {position:relative;width:calc(100vw - 50px);max-width:470px;padding:8px;border:2px solid #999}
    [contenteditable] {box-sizing:border-box;min-height:44px;max-height:100px;overflow:auto;padding:8px;border:1px solid #888;font:18px/1.5 sans-serif;outline:none}
    .composer-spelling-overlay {position:absolute;z-index:2;overflow:hidden;pointer-events:none}
    .composer-spelling-overlay > div {color:transparent;white-space:pre-wrap;overflow-wrap:break-word}
  </style><div class="host"><div contenteditable="true" spellcheck="true">${html}</div></div>`);
  await page.evaluate(() => {
    const input = window.richInput = document.querySelector('[contenteditable]');
    const offset = (node, at) => {
      const range = document.createRange(); range.selectNodeContents(input);
      try { range.setEnd(node, at); return range.toString().length; } catch { return input.textContent.length; }
    };
    Object.defineProperties(input, {
      isRich: {value:true},
      value: {get:() => `**${input.textContent}**`},
      plainValue: {get:() => input.textContent},
      plainSelectionStart: {get:() => {
        const selection = getSelection();
        return selection.rangeCount ? offset(selection.getRangeAt(0).startContainer, selection.getRangeAt(0).startOffset) : input.textContent.length;
      }},
      plainSelectionEnd: {get:() => {
        const selection = getSelection();
        return selection.rangeCount ? offset(selection.getRangeAt(0).endContainer, selection.getRangeAt(0).endOffset) : input.textContent.length;
      }},
    });
    input.domRanges = (start, end) => {
      const walker = document.createTreeWalker(input, NodeFilter.SHOW_TEXT), ranges = [];
      let node, cursor = 0;
      while ((node = walker.nextNode())) {
        const right = cursor + node.length;
        if (right > start && cursor < end) {
          const range = document.createRange(); range.setStart(node, Math.max(0, start - cursor)); range.setEnd(node, Math.min(node.length, end - cursor)); ranges.push(range);
        }
        cursor = right;
      }
      return ranges;
    };
    window.workers = [];
    window.Worker = class {
      constructor() {this.requests = []; workers.push(this);}
      postMessage(request) {this.requests.push(request);}
      terminate() {this.terminated = true;}
    };
    input.focus();
    const end = document.createRange(); end.selectNodeContents(input); end.collapse(false);
    getSelection().removeAllRanges(); getSelection().addRange(end);
  });
  await page.addScriptTag({content:source});
  await page.evaluate(() => {window.checker = TaktSpelling.attach(richInput, {workerUrl:'/local-worker.js'});});
  await page.waitForFunction(() => workers[0]?.requests.length > 0);
}

test('rich spelling checks visible UTF-16 text and follows formatted DOM geometry on phone and desktop', async () => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser(), headless:true});
  try {
    for (const width of [390, 1280]) {
      const page = await browser.newPage({viewport:{width, height:844}});
      const errors = []; page.on('pageerror', error => errors.push(String(error)));
      await mountRich(page, '<strong>превет</strong> <em>helo</em> <code>ошипка</code> 🙂 ');
      const initial = await page.evaluate(() => ({html:richInput.innerHTML, text:richInput.plainValue, active:document.activeElement === richInput, caret:richInput.plainSelectionStart}));
      assert.equal(await page.evaluate(() => workers[0].requests[0].text), initial.text);
      assert.equal(initial.caret, initial.text.length);
      await page.evaluate(() => workers[0].onmessage({data:{id:workers[0].requests[0].id, ranges:[{start:0,end:6},{start:7,end:11},{start:12,end:18}]}}));
      assert.deepEqual(await page.locator('.spelling-mistake').allTextContents(), ['превет','helo'], 'formatted code is excluded as before');
      const exact = await page.evaluate(() => {
        const line = document.querySelector('.spelling-mistake span').getBoundingClientRect();
        const text = richInput.domRanges(0,6)[0].getBoundingClientRect();
        return {left:line.left - text.left, width:line.width - text.width, bottom:line.bottom - text.bottom};
      });
      assert.ok(Math.abs(exact.left) < 1 && Math.abs(exact.width) < 1 && Math.abs(exact.bottom) < 1, JSON.stringify(exact));
      assert.equal(await page.evaluate(() => richInput.innerHTML), initial.html);
      assert.equal(await page.evaluate(() => richInput.plainSelectionStart), initial.caret);
      assert.equal(await page.evaluate(() => document.activeElement === richInput), true);
      assert.equal(await page.locator('[contenteditable] .spelling-mistake').count(), 0);
      // Formatting changes do not change plaintext, but they do move glyphs.
      await page.evaluate(() => {richInput.querySelector('strong').style.fontSize='30px'; richInput.dispatchEvent(new Event('input'));});
      await page.waitForFunction(() => {
        const line=document.querySelector('.spelling-mistake span').getBoundingClientRect(), text=richInput.domRanges(0,6)[0].getBoundingClientRect();
        return Math.abs(line.width-text.width)<1 && Math.abs(line.left-text.left)<1;
      });
      assert.equal(await page.evaluate(() => workers[0].requests.length), 1, 'a layout-only formatting change does not recheck or serialize Markdown');
      // The unfinished word is suppressed using visual rather than raw offsets.
      await page.evaluate(() => {const r=richInput.domRanges(3,3)[0] || document.createRange(); r.setStart(richInput.querySelector('strong').firstChild,3);r.collapse(true); getSelection().removeAllRanges();getSelection().addRange(r);richInput.dispatchEvent(new Event('select'));});
      assert.deepEqual(await page.locator('.spelling-mistake').allTextContents(), ['helo']);
      // A long formatted draft scrolls in the editor, rather than in the
      // sibling overlay. Geometry must be measured again after that scroll.
      await page.evaluate(() => {
        richInput.innerHTML=`${'<em>Привет всем </em>'.repeat(30)}<strong>превет</strong> `;
        const end=document.createRange();end.selectNodeContents(richInput);end.collapse(false);getSelection().removeAllRanges();getSelection().addRange(end);
        checker.sync();
      });
      await page.waitForFunction(() => workers[0].requests.length === 2);
      await page.evaluate(() => {
        const request=workers[0].requests.at(-1), start=request.text.lastIndexOf('превет');
        workers[0].onmessage({data:{id:request.id,ranges:[{start,end:start+6}]}});
        richInput.scrollTop=richInput.scrollHeight;richInput.dispatchEvent(new Event('scroll'));
      });
      await page.waitForFunction(() => {
        const start=richInput.plainValue.lastIndexOf('превет'), line=document.querySelector('.spelling-mistake span')?.getBoundingClientRect(), text=richInput.domRanges(start,start+6)[0].getBoundingClientRect();
        return richInput.scrollTop>0 && line && Math.abs(line.top-text.bottom+1)<1;
      });
      assert.equal(await page.locator('.spelling-mistake').textContent(), 'превет');
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {await browser.close();}
});

test('rich spelling keeps IME text intact and drops stale draft results synchronously', async () => {
  const browser = await chromium.launch({executablePath:resolveAuditBrowser(), headless:true});
  try {
    const page = await browser.newPage();
    await mountRich(page, '<strong>превет</strong> ');
    await page.evaluate(() => workers[0].onmessage({data:{id:workers[0].requests[0].id,ranges:[{start:0,end:6}]}}));
    assert.equal(await page.locator('.spelling-mistake').count(), 1);
    const result = await page.evaluate(() => {
      richInput.dispatchEvent(new CompositionEvent('compositionstart'));
      richInput.append('нов'); richInput.dispatchEvent(new InputEvent('input',{isComposing:true,data:'нов'}));
      workers[0].onmessage({data:{id:workers[0].requests[0].id,ranges:[{start:0,end:6}]}});
      return {html:richInput.innerHTML, marks:[...document.querySelectorAll('.spelling-mistake')].map(node=>node.textContent)};
    });
    assert.equal(result.html, '<strong>превет</strong> нов');
    assert.deepEqual(result.marks, ['превет']);
    await page.evaluate(() => {
      richInput.textContent='hello '; checker.sync();
      richInput.dispatchEvent(new CompositionEvent('compositionend'));
      workers[0].onmessage({data:{id:workers[0].requests[0].id,ranges:[{start:0,end:6}]}});
    });
    assert.equal(await page.locator('.spelling-mistake').count(), 0);
    assert.equal(await page.evaluate(() => richInput.textContent), 'hello ');
    assert.equal(await page.locator('[contenteditable]').evaluate(el => el.spellcheck), true);
    await page.close();
  } finally {await browser.close();}
});
