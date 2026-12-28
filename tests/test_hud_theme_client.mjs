import {setAppearanceMedia} from '../scripts/audit-appearance-media.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const themes=['dark','graphite','cosmos','light','kda-firestar','aurora','aestryon'];
const html=readFileSync(new URL('../templates/messenger.html',import.meta.url),'utf8');
const dialog=html.match(/<dialog class="media-viewer"[\s\S]*?<\/dialog>/)[0];

test('the player follows live theme changes and the idle prompt remains translucent',async t=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage({reducedMotion:'reduce'});
  await setAppearanceMedia(page, {reducedMotion:'reduce'});
  await page.setContent('<!doctype html><main class="chat-panel has-no-chat"><div class="message-area"><div class="empty-conversation">Выберите чат</div></div></main>'+dialog);
  await page.addStyleTag({path:'static/css/messenger.css'});
  await page.evaluate(()=>{
    const viewer=document.querySelector('dialog');
    viewer.classList.add('is-video-viewer');
    viewer.querySelector('.media-viewer-video-controls').hidden=false;
    viewer.showModal();
  });
  for(const width of [390,1280]){
    await page.setViewportSize({width,height:800});
    const palettes=new Set();
    for(const theme of themes){
      const state=await page.evaluate(theme=>{
        const root=document.documentElement;
        root.dataset.theme=theme==='light'?'light':'dark';
        if(theme==='dark'||theme==='light') delete root.dataset.themeVariant;
        else root.dataset.themeVariant=theme;
        const panel=document.querySelector('.media-viewer-video-controls');
        const ctx=document.createElement('canvas').getContext('2d');
        const rgba=color=>{
          ctx.clearRect(0,0,1,1);
          ctx.fillStyle=color;
          ctx.fillRect(0,0,1,1);
          return [...ctx.getImageData(0,0,1,1).data];
        };
        const hint=getComputedStyle(document.querySelector('.empty-conversation'));
        return {
          alpha:rgba(hint.backgroundColor)[3],blur:hint.backdropFilter,
          panel:rgba(getComputedStyle(panel).backgroundColor),
          accent:rgba(getComputedStyle(panel.querySelector('.media-viewer-transport')).color),
          ink:rgba(getComputedStyle(panel.querySelector('time')).color),
        };
      },theme);
      assert.ok(state.alpha>40 && state.alpha<175,theme+JSON.stringify(state));
      assert.match(state.blur,/blur/);
      const brightness=([r,g,b])=>0.213*r+0.715*g+0.072*b;
      assert.ok(Math.abs(brightness(state.panel)-brightness(state.ink))>120,theme);
      assert.ok(Math.abs(brightness(state.panel)-brightness(state.accent))>70,theme);
      palettes.add(JSON.stringify([state.panel,state.accent]));
    }
    assert.equal(palettes.size,themes.length);
  }
});
