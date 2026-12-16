import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';
const source=readFileSync(new URL('../static/js/conversation-menus.js',import.meta.url),'utf8');
const formatting=readFileSync(new URL('../static/js/text-formatting.js',import.meta.url),'utf8');
test('native reply follows the live message selection and rejects stale owner, chat, body and collapsed ranges',async()=>{
  const browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
  try{
    const page=await browser.newPage();
    await page.setContent('<html data-app-shell="native" data-native-platform="android"><main><article class="message-row" data-message-id="42"><p class="message-body">До <strong>слово</strong> после</p></article></main><div id="editor" contenteditable="true" tabindex="0">abc</div>');
    await page.addScriptTag({content:formatting});
    await page.addScriptTag({content:`var app=document.querySelector('main'),messageArea=app,messageInput=document.querySelector('#editor');messageInput.disabled=false;
      var activeChatId=7,serverState={current_user:{id:1},chats:[{id:7}]},messagesById=new Map([['42',{id:42,body:'До **слово** после'}]]),saved=0,replies=[];
      var showReplyTarget=message=>replies.push(message),scheduleDraftSave=()=>saved++,hasSelectedTextWithin=()=>false;
      ${source}
      TaktConversationMenus({
        app,messageArea,messageInput,messagesById,showReplyTarget,scheduleDraftSave,hasSelectedTextWithin,
        getState:()=>serverState,getActiveChatId:()=>activeChatId,
      });
      window.selectMessage=(whole=false)=>{const body=document.querySelector('.message-body'),range=document.createRange();range.setStart(body.querySelector('strong').firstChild,0);range.setEnd(whole?body.lastChild:body.querySelector('strong').firstChild,whole?body.lastChild.length:5);getSelection().removeAllRanges();getSelection().addRange(range);};`});
    assert.equal(await page.evaluate(()=>{
      const row=document.querySelector('.message-row');
      const change=()=>document.dispatchEvent(new Event('selectionchange'));
      selectMessage();change();
      if(!row.classList.contains('is-text-selected'))return false;
      row.remove();getSelection().removeAllRanges();change();app.append(row);
      return !row.classList.contains('is-text-selected');
    }),true,'Reopening a cached row must not restore a collapsed selection');
    const result=await page.evaluate(()=>{
      selectMessage();const available=TaktMessageSelection.nativeSelectionAvailable();
      selectMessage(true);const applied=TaktMessageSelection.applyNativeReply();
      const rejected=[];
      for(const change of ['owner','chat','body','collapsed','reset']){
        activeChatId=7;serverState.current_user.id=1;messagesById.get('42').body='До **слово** после';selectMessage();
        if(!TaktMessageSelection.nativeSelectionAvailable())throw Error('Selection must be valid before invalidation');
        if(change==='owner')serverState.current_user.id=2;
        if(change==='chat')activeChatId=8;
        if(change==='body')messagesById.get('42').body='изменилось';
        if(change==='collapsed')getSelection().collapseToEnd();
        if(change==='reset')TaktMessageSelection.reset();
        rejected.push(TaktMessageSelection.applyNativeReply());
      }
      return {available,applied,quote:replies[0]?.quote,saved,count:replies.length,rejected};
    });
    assert.deepEqual(result,{available:true,applied:true,quote:'слово после',saved:1,count:1,rejected:[false,false,false,false,false]});
    const readerMode=await page.evaluate(()=>{
      messageInput.isRich=true;messageInput.value='abc';messageInput.selectionStart=0;messageInput.selectionEnd=3;
      TaktTextFormatting.bind(messageInput);messageInput.focus();selectMessage();
      return TaktTextFormatting.nativeSelectionAvailable();
    });
    assert.equal(readerMode,false,'A selected message must not expose formatting for an old composer range');
    await page.close();
  }finally{await browser.close();}
});
