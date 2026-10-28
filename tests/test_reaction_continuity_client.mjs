import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';
const source=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');
const start=source.indexOf('  const messageReactions =');
const code=source.slice(start,source.indexOf('  const animateReactionRemoval =',start));
test('reaction refresh preserves connected buttons and loaded participant avatars',async()=>{
 const browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
 try {
 const page=await browser.newPage();
 await page.setContent('<main></main>');
 await page.addScriptTag({content:`
 const make=(tag,cls,text='')=>{const node=document.createElement(tag);node.className=cls;node.textContent=text;return node;};
 let loads=0;
 const setAvatar=(node,value,name,id)=>{if(node.dataset.avatarValue!==value){loads++;node.dataset.avatarValue=value;node.replaceChildren(document.createElement('img'));}node.dataset.avatarExpectedUserId=String(id);return node;};
 const animateReactionRemoval=()=>{};
 ${code}
 window.run=()=>{
 const user={id:7,display_name:'User',avatar:'/avatar/7'};
 const message={id:1,reactions:[{emoji:'❤️',mine:true,count:1,users:[user]}]};
 const container=messageReactions(message);document.querySelector('main').append(container);
 const button=container.firstChild,face=button.querySelector('.reaction-face'),image=face.firstChild;
 const observer=new MutationObserver(()=>{});observer.observe(container,{childList:true,subtree:true});
 messageReactions(message,container);
 const unchanged=observer.takeRecords().length===0;
 message.reactions[0].count=2;message.reactions[0].users.push({id:8,display_name:'Other',avatar:'/avatar/8'});
 messageReactions(message,container);
 const result={unchanged,sameButton:container.firstChild===button,sameImage:button.querySelector('.reaction-face').firstChild===image,loads,faces:button.querySelectorAll('.reaction-face').length,pressed:button.getAttribute('aria-pressed')};
 return result;
 };`});
 assert.deepEqual(await page.evaluate(()=>window.run()),{unchanged:true,sameButton:true,sameImage:true,loads:2,faces:2,pressed:'true'});
 } finally {await browser.close();}
});
