import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveAuditBrowser} from '../scripts/audit-python.mjs';
const source=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');
const start=source.indexOf('  const messageReactions =');
const code=source.slice(start,source.indexOf('  const animateReactionRemoval =',start));
for (const width of [1280, 390]) test(`reaction continuity and revoked avatar URL recovery at ${width}px`,async()=>{
 const browser=await chromium.launch({executablePath:resolveAuditBrowser(),headless:true});
 try {
 const page=await browser.newPage({viewport:{width,height:844}});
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
 const avatarStart=source.indexOf('  const decodedAvatarCopies =');
 const avatarCode=source.slice(avatarStart,source.indexOf('  let lastImageRecoveryAt =',avatarStart));
 await page.addScriptTag({content:`(()=>{
 const app=document.querySelector('main');let fetched=0,token=0;const crypto={randomUUID:()=>String(++token)};
 const avatarInitials=()=>'?';const isAvatarImage=value=>String(value).startsWith('/api/');
 const avatarUserId=value=>Number(String(value).match(/users\\/(\\d+)/)?.[1]||0);
 const loadImageSource=()=>{fetched++};
 ${avatarCode}
 window.warm=async()=>{
 const cached=document.createElement('span');cached.dataset.avatarValue='/api/users/7/avatar?v=1';
 cached.dataset.avatarState='visible';cached.dataset.avatarExpectedUserId='7';
 const image=new Image();image.src=URL.createObjectURL(new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="red"/></svg>'],{type:'image/svg+xml'}));await image.decode();URL.revokeObjectURL(image.src);
 cached.append(image);app.append(cached);
 const face=document.createElement('span');face.className='reaction-face';
 setAvatar(face,'/api/users/7/avatar?v=1','Me',7);
 await new Promise((resolve,reject)=>{
   const deadline=Date.now()+2000;
   const check=()=>{if(face.dataset.avatarState==='visible')resolve();else if(Date.now()>deadline)reject(new Error('Reaction avatar never loaded'));else setTimeout(check,10)};check();
 });
 await face.querySelector('img').decode();
 if (!face.querySelector('img').naturalWidth) throw new Error('Broken reaction image');
 const wrong=document.createElement('span');wrong.className='reaction-face';setAvatar(wrong,'/api/users/7/avatar?v=1','Other',8);
 return {fetched,state:face.dataset.avatarState,hasImage:!!face.querySelector('img'),source:cached.firstChild===image,wrong:wrong.dataset.avatarState};
 };
 })();`});
 assert.deepEqual(await page.evaluate(()=>window.warm()),{fetched:0,state:'visible',hasImage:true,source:true,wrong:'mismatch'});
 } finally {await browser.close();}
});
