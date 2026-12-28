import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';

const read = path => readFileSync(new URL('../'+path, import.meta.url), 'utf8');
const html=read('templates/messenger.html');
const menu=html.slice(html.indexOf('<div class="message-menu"'),html.indexOf('<input type="file" multiple hidden data-file-input>'));
const symbols=html.match(/<symbol id="icon-[\s\S]*?<\/symbol>/g).join('');

async function fixture(browser,width) {
  const page=await browser.newPage({viewport:{width,height:680},hasTouch:width<800,reducedMotion:'reduce'});
  await page.setContent(`<!doctype html><html lang="ru" data-theme="dark" data-theme-variant="aurora">
  <style>${read('static/css/messenger.css')} .message-area{position:fixed;inset:36px 0 0;padding-top:45px;background:#171c37}
  .message-area .message-body{font-size:20px}</style>
  <svg width="0" height="0">${symbols}</svg><div class="message-area"></div>${menu}</html>`);
  for(const name of ['message-rows','conversation-menus']) await page.addScriptTag({content:read('static/js/'+name+'.js')});
  await page.evaluate(()=>{
    const none=()=>null, tr=ru=>ru, area=document.querySelector('.message-area');
    const messagesById=new Map();
    const {messageRow}=TaktMessageRows({
      make(tag,cls,str){const el=document.createElement(tag); el.className=cls||'';el.textContent=str||'';return el},
      tr, iconMarkup:icon=>'<svg class="ui-icon"><use href="#icon-'+icon+'"/></svg>',getCurrentUser:()=>({id:5}),getLocale:()=> 'ru',
      setAvatar:node=>node,formatTime:()=> '21:30', extractMessageLinks:()=>[],firstMessageUrl:none,
      hasHotsEmoji:none,messageAttachmentAlbum:none,messageAttachment:none,providerMedia:none,
      isGeneratedAlbumBody:none,messageLinkPreview:none,messageReactions:none,canReachServer:()=>true,
      getMessageChat:none,messagesById,
    });
    for(const [index,kind,body] of [[1,'direct','Да'],[2,'group','Да'],[3,'direct','Я сейчас вернусь, подожди минутку'],[4,'group','ОченьДлиннаяСтрокаБезПробелов'.repeat(4)]]){
      const message={id:index,sender_id:9,chat_id:5,body,sender:'Лена',edited_at:'2026-12-25',kind:'text'};
      messagesById.set(String(index),message);
      area.append(messageRow(message,kind));
    }
    const menu=document.querySelector('.message-menu');
    window.controls=TaktConversationMenus({
      app:document.body,messageArea:area,messageMenu:menu,messagesById,pinnedMessageIds:new Set(),
      getState:()=>({chats:[]}),getActiveChatId:()=>5,onMessageMenu:none,showPopover:n=>n.hidden=false,hidePopover:n=>n.hidden=true,
      isEditableOwnMessage:()=>false,canSaveMessage:()=>false,mobileLayoutPreference:matchMedia('(max-width:820px)'),
      clearMobileMessageSelection:none,dismissMobileKeyboard:none,tr
    });
  });
  return page;
}
test('short direct and group messages, edit hint and keyboard menus fit narrow and wide chats',async t=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser()});
  t.after(()=>browser.close());
  for(const width of [320,1280]){
    const page=await fixture(browser,width);
    const rows=page.locator('.message-row');
    if (width === 320) {
      const transforms = await rows.first().evaluate(row => {
        const stack = row.querySelector('.message-bubble-stack');
        const read = () => getComputedStyle(stack).transform;
        const rest = read();
        row.style.setProperty('--message-reply-swipe-x','32px');
        row.classList.add('is-reply-swiping');
        const movement = new DOMMatrix(read()).m41;
        row.classList.remove('is-reply-swiping');
        row.style.removeProperty('--message-reply-swipe-x');
        return [rest, movement, read()];
      });
      assert.deepEqual(transforms, ['none', 32, 'none']);
    }
    assert.equal(await page.locator('.is-direct > .message-author-avatar[data-action="open-peer-profile"]').count(),2);
    assert.equal(await page.locator('.is-direct .message-author').count(),0);
    assert.equal(await page.locator('.message-row:not(.is-direct) .message-author-avatar').count(),2);
    const layout=await rows.evaluateAll(nodes=>nodes.map(n=>{
      const box=cls=>n.querySelector(cls).getBoundingClientRect();
      const b=box('.message-bubble'),m=box('.message-meta'),p=box('.message-body');
      return {fits:b.right<=innerWidth && m.right<=b.right+1 && p.bottom<=b.bottom+1, inline:p.right<=m.left && m.top<p.bottom, height:b.height};
    }));
    assert.ok(layout.every(r=>r.fits),JSON.stringify(layout));
    assert.ok(layout.slice(0,2).every(r=>r.inline && r.height<=46),JSON.stringify(layout));
    if(width===320){
      const session=await page.context().newCDPSession(page);
      const pos=await rows.first().locator('.message-body').boundingBox();
      const point={x:pos.x+4,y:pos.y+6};
      const touch=(type,points)=>session.send('Input.dispatchTouchEvent',{type,touchPoints:points});
      // Keep driver latency out of the long-press interval on busy runners.
      const now=new Date('2026-01-01T00:00:00Z');
      await page.clock.install({time:now});
      await page.clock.pauseAt(new Date(now.getTime()+60000));
      await page.evaluate(()=>{
        window.dragDelivered=false;
        document.addEventListener('pointermove',event=>{
          if(event.pointerType==='touch') window.dragDelivered=true;
        },{once:true});
      });
      await touch('touchStart',[point]);
      await touch('touchMove',[{x:point.x+35,y:point.y}]);
      await page.waitForFunction(()=>window.dragDelivered,null,{timeout:2000});
      await page.clock.runFor(550);
      await touch('touchEnd',[]);
      assert.ok(await page.locator('.message-menu').isHidden());
      await page.evaluate(()=>{
        window.holdClicks=0;
        document.addEventListener('click',()=>window.holdClicks++);
      });
      await touch('touchStart',[point]);
      await page.clock.runFor(680);
      await touch('touchEnd',[]);
      await page.clock.resume();
      await page.waitForTimeout(200);
      assert.ok(await page.locator('.message-menu').isVisible(),'holding a message must keep its menu open after release');
      assert.equal(await page.evaluate(()=>window.holdClicks),0,'lifting a finger must not activate the action now under it');
      await page.locator('[data-action="menu-reply"]').tap();
      assert.equal(await page.evaluate(()=>window.holdClicks),1,'the next real tap should work');
      await page.evaluate(()=>window.controls.closeMessageMenu());
    }
    const edit=rows.first().getByRole('button',{name:'Сообщение изменено'});
    assert.equal(await edit.locator('svg').count(),1);
    if(width<800) await edit.tap(); else await edit.hover();
    const hint=page.getByRole('tooltip');
    await hint.waitFor({timeout:2000});
    assert.equal(await hint.innerText(),'Сообщение изменено');
    await page.keyboard.press('Escape');
    await hint.waitFor({state:'hidden',timeout:1500});
    await edit.focus();
    await page.keyboard.press('Shift+F10');
    const menu=page.locator('.message-menu');
    await menu.waitFor({timeout:2000});
    assert.ok(await menu.evaluate(n=>n.contains(document.activeElement)));
    await page.keyboard.press('End');
    assert.equal(await page.evaluate(()=>document.activeElement.dataset.action),'menu-report');
    await page.keyboard.press('Escape');
    assert.ok(await menu.isHidden());
    assert.ok(await edit.evaluate(n=>document.activeElement===n));
    await page.evaluate(()=>window.controls.openMessageMenu(document.querySelector('.message-row'),{x:innerWidth-1,y:innerHeight-1}));
    const box=await menu.boundingBox();
    if (process.env.TAKT_POLISH_PREVIEW) await page.screenshot({path:process.env.TAKT_POLISH_PREVIEW+width+'.png'});
    assert.ok(box.x>=0 && box.y>=0 && box.x+box.width<=width && box.y+box.height<=680,JSON.stringify({width,box}));
    if(width===320) assert.ok((await menu.locator('[data-message-reaction]').first().boundingBox()).height>=44);
    await page.close();
  }
});
