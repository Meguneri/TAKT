import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const read = name => readFileSync(new URL('../' + name, import.meta.url),'utf8');
const css = read('static/css/messenger.css') + read('static/css/account-security.css');
const fixture = `<main class="messenger-app">
  <aside class="nav-rail"><button class="rail-button"><small>Группы</small></button></aside>
  <aside class="list-panel"><div class="inbox-list"><div class="view-card"><div class="view-card-copy">
    <div class="view-card-heading"><strong>Антон</strong><time>14:05</time></div>
    <span class="chat-card-preview">Привет</span>
    <small class="chat-card-status">в сети сегодня в 14:05</small>
  </div></div></div></aside>
  <header class="chat-header"><div class="chat-person"><span>в сети</span></div></header>
  <div class="message-area"><time class="date-divider">Сегодня</time>
    <article class="message-row incoming"><div class="message-bubble"><div class="message-meta">14:05</div></div></article>
    <article class="message-row outgoing"><div class="message-bubble"><div class="message-meta">14:06</div></div></article>
  </div>
  <div class="composer"><div class="composer-row"><textarea placeholder="Сообщение"></textarea>
    <div class="takt-rich-editor" data-empty="true" data-placeholder="Сообщение"></div></div></div>
  <div class="account-security-dialog"><div class="identity-heading">Способы входа</div>
    <span class="method-status">Сменить</span><input placeholder="Поиск"></div>
  <div class="call-card history-call"><time>14:05</time></div>
</main>`;

test('light theme keeps supporting text legible on white surfaces and tinted chat cards',async t=>{
  const browser = await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(()=>browser.close());
  for (const [platform,width] of [['windows',1440],['android',390]]) {
    await t.test(platform,async t=>{
      const page = await browser.newPage({viewport:{width,height:820},hasTouch:width<820,reducedMotion:'reduce'});
      t.after(()=>page.close());
      await page.setContent(`<!doctype html><html data-theme="light" data-app-shell="native" data-native-platform="${platform}" class="${width>820?'has-glass-fog':''}"><style>${css} *{transition:none!important;animation:none!important}</style><body>${fixture}</body></html>`);
      const results = await page.evaluate(()=>{
        const luminance = rgb => rgb.map(n=>n<=10?n/3294.6:((n/255+.055)/1.055)**2.4)
          .reduce((total,n,i)=>total+n*[.2126,.7152,.0722][i],0);
        const samples = {};
        const check = (selector,background,pseudo=null) => {
          const style=getComputedStyle(document.querySelector(selector),pseudo);
          const rgb=style.color.match(/[\d.]+/g).map(Number);
          const alpha=Number(style.opacity)*(rgb[3]??1);
          const ink=background.map((channel,i)=>rgb[i]*alpha+channel*(1-alpha));
          samples[selector]=(luminance(background)+.05)/(luminance(ink)+.05);
        };
        // Tinted desktop sidebar, room for the hover tint, and light message gradients.
        const sidebar=[221,229,245], surface=[238,241,247];
        for (const sel of ['.rail-button small','.chat-card-preview','.chat-card-status','.view-card-heading time','.chat-person span']) check(sel,sidebar);
        document.querySelector('.chat-card-status').classList.add('is-typing');
        check('.chat-card-status.is-typing',sidebar);
        for (const sel of ['.incoming .message-meta','.identity-heading','.method-status','.history-call time','.date-divider']) check(sel,surface);
        check('.outgoing .message-meta',[211,220,239]);
        check('.composer textarea',surface,'::placeholder');
        check('.takt-rich-editor',surface,'::before');
        check('.account-security-dialog input',surface,'::placeholder');
        return samples;
      });
      const failures = Object.entries(results).filter(([,ratio])=>!(ratio>=4.5));
      assert.deepEqual(failures,[]);
    });
  }
});
