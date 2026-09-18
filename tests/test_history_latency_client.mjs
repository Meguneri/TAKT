import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const source=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');
const section=(start,end)=>source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));

test('a recent page never leaves an invisible gap behind an older cached page',()=>{
  const context=vm.createContext({compareMessagesChronologically:(left,right)=>left.id-right.id,Map,Number});
  vm.runInContext(section('  const mergeHistoryPage =','  const mergeLatestChatSummary =')+'globalThis.merge=mergeHistoryPage;',context);
  const page=(ids,next_before)=>({chat:{id:1},messages:ids.map(id=>({id})),next_before,focus_message_id:0});
  const old=page([1,2,3],1),recent=page([100,101,102],100);
  assert.deepEqual(Array.from(context.merge(old,recent).messages,message=>message.id),[100,101,102]);
  assert.equal(context.merge(old,recent).next_before,100);
  const overlapping=context.merge(page([98,99,100],98),recent);
  assert.deepEqual(Array.from(overlapping.messages,message=>message.id),[98,99,100,101,102]);
  assert.equal(overlapping.next_before,98);
  const older=context.merge(recent,page([97,98,99],97));
  assert.deepEqual(Array.from(older.messages,message=>message.id),[97,98,99,100,101,102]);
  assert.equal(older.next_before,97);
  const withPreview={...old,messages:[...old.messages,{id:200,provisional:true}]};
  assert.deepEqual(Array.from(context.merge(withPreview,recent).messages,message=>message.id),[100,101,102]);
});

test('open, warm and older-history reads request bounded message pages',()=>{
  const open=section('  const openChat =','  const syncCurrentUserUI =');
  assert.match(open,/const requestBase = `\/api\/chats\/\$\{chatId\}\/messages\$\{markRead \? '\?read=1' : '\?peek=1'\}`/);
  assert.match(open,/requestStartupJson\(`\$\{requestBase\}&limit=80/);
  assert.match(open,/requestStartupJson\(`\$\{requestBase\}&after=\$\{deltaStartId\}&limit=80&complete=1/);
  assert.match(section('  const warmConversation =','  const warmConversationCache ='),/messages\?peek=1&limit=80/);
  assert.match(section('  const loadEarlierHistory =','  const revealEarlierMessages ='),/messages\?peek=1&before=\$\{initial\.next_before\}&limit=80/);
});

test('an overnight delta joins cached history only if it reaches the newest messages',()=>{
  const context=vm.createContext({compareMessagesChronologically:(left,right)=>left.id-right.id,Map,Number});
  vm.runInContext(section('  const mergeHistoryDelta =','  const mergeLatestChatSummary =')+'globalThis.merge=mergeHistoryDelta;',context);
  const old={chat:{id:1},messages:[{id:1},{id:2},{id:100,provisional:true}],next_before:1,focus_message_id:0};
  const complete={chat:{id:1,last_message_id:100},messages:[{id:3},{id:100}],next_after:null};
  const merged=context.merge(old,complete,2);
  assert.deepEqual(Array.from(merged.messages,message=>message.id),[1,2,3,100]);
  assert.equal(merged.next_before,1);
  assert.equal(context.merge(old,{...complete,next_after:3},2),null);
  const refreshed=context.merge({...old,messages:[{id:1},{id:2,body:'deleted on PC'},{id:3,body:'old edit'}]},
    {...complete,messages:[{id:3,body:'new edit'},{id:100}]},1);
  assert.deepEqual(Array.from(refreshed.messages,message=>message.id),[1,3,100]);
  assert.equal(refreshed.messages[1].body,'new edit');
});

test('background warming does not compete with an active history request',()=>{
  const warm=section('  const warmConversationCache =','  const syncActiveConversationCard =');
  assert.match(warm,/if \(foregroundHistoryRequests > 0\) return/);
  assert.match(warm,/Math\.min\(1, candidates\.length\)/);
  assert.match(section('  const openChat =','  const navigateToChat ='),/conversationWarmControllers\.forEach\(\(controller\) => controller\.abort\(\)\)/);
});
