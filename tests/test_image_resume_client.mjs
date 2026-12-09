import { clientRefreshSource, workflowStateBindings } from './helpers/client-workflows.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import { avatars as avatarSource } from './helpers/image-context.mjs';
const source=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');
function setup(withYoutube=false){
 const calls=[];let now=10000;
 const node=(kind,visible=true,spoiler=false)=>({dataset:{avatarRetryValue:'/api/users/7/avatar?v=one',avatarExpectedUserId:'7'},
  textContent:'AB',getBoundingClientRect:()=>visible?{top:20,bottom:50,left:0,right:30,width:30,height:30}:{top:1200,bottom:1230,left:0,right:30,width:30,height:30},
  closest:()=>spoiler?{}:null,click:()=>calls.push(kind)});
 const avatars=[node('avatar'),node('offscreen-avatar',false)];
 const media=[node('media'),node('offscreen-media',false),node('spoiler',true,true)];
 const youtube=withYoutube?[node('youtube'),node('offscreen-youtube',false)]:[];
 const context=vm.createContext({Date:{now:()=>now},document:{hidden:false},navigator:{onLine:true},
  window:{innerWidth:1280,innerHeight:800},app:{querySelectorAll:s=>s.includes('avatar')?avatars:s.includes('youtube')?youtube:media},
  loadYoutubePreview:()=>calls.push('youtube'),
  setAvatar:(_node,url,fallback,id)=>calls.push({url,fallback,id}),
  canReachServer:()=>context.navigator.onLine||context.provenConnection});
 const start=avatarSource.indexOf('  let lastImageRecoveryAt =');
 assert.ok(start>=0,'Missing reconnect image recovery');
 vm.runInContext(avatarSource.slice(start,avatarSource.indexOf('  const makeAvatar =',start))+'globalThis.retry=retryVisibleImages;',context);
 return {context,calls,tick:()=>now+=1001};
}
test('reconnecting retries only visible failed media and avatars, preserving concealed spoilers',()=>{
 const {context,calls}=setup();context.retry();
 assert.deepEqual(calls,[{url:'/api/users/7/avatar?v=one',fallback:'AB',id:'7'},'media']);
 context.retry();assert.equal(calls.length,2,'Simultaneous focus/online events must not duplicate retry work');
});
test('image recovery stays idle offline and hidden, then retries immediately when foregrounded',()=>{
 const {context,calls}=setup();context.navigator.onLine=false;context.retry();assert.equal(calls.length,0);
 context.navigator.onLine=true;context.document.hidden=true;context.retry();assert.equal(calls.length,0);
 context.document.hidden=false;context.retry();assert.equal(calls.length,2);
});
test('image recovery trusts a successful server probe over a stale offline flag',()=>{
 const {context,calls}=setup();context.navigator.onLine=false;context.provenConnection=true;
 context.retry();assert.equal(calls.length,2);
});
test('visible failed YouTube covers join recovery without loading offscreen cards',()=>{
 const {context,calls}=setup(true);context.retry();
 assert.equal(calls.filter(call=>call==='youtube').length,1);
 context.retry();assert.equal(calls.filter(call=>call==='youtube').length,1);
});
test('foreground image recovery starts even when a previous state refresh is still pending',()=>{
 let retries=0;const pending=new Promise(()=>{});
 const context=vm.createContext({cachedStartupPending:false,serverState:{current_user:{id:1}},presenceSurfaceActive:()=>true,
  retryVisibleImages:()=>retries++,restartRealtime(){},schedulePoll(){},scheduleOutboxFlush(){},activeChatId:0,
  loadState:()=>pending,checkConnection(){}});
 const start=clientRefreshSource.indexOf('  let foregroundSyncTask =');
 vm.runInContext(workflowStateBindings + clientRefreshSource.slice(start,clientRefreshSource.indexOf('  return { poll',start))+'globalThis.resume=resumeForegroundSync;',context);
 context.resume();context.resume();assert.equal(retries,2);
});
