import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../static/js/messenger.js',import.meta.url),'utf8');
test('read receipts require recent activity and the end of the visible conversation',()=>{
 let active=true;const context=vm.createContext({activeChatId:1,presenceWindowActive:()=>active,conversationFollowsEnd:true,conversationCache:new Map(),document:{querySelector:()=>null},profilePopover:{hidden:true},mobileLayoutPreference:{matches:false}});
 const start=source.indexOf('  const conversationCanMarkRead =');const end=source.indexOf('  const syncMobilePanelAccessibility =',start);vm.runInContext(source.slice(start,end)+'globalThis.canRead=conversationCanMarkRead;',context);
 assert.equal(context.canRead(1),true);active=false;assert.equal(context.canRead(1),false);active=true;context.conversationFollowsEnd=false;assert.equal(context.canRead(1),false);context.conversationFollowsEnd=true;assert.equal(context.canRead(2),false);
});
