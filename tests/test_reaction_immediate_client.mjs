import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
const queueSource=readFileSync(new URL('../static/js/outbox-queue.js',import.meta.url),'utf8');
const outboxMessagesSource = readFileSync(new URL('../static/js/outbox-messages.js', import.meta.url), 'utf8');
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}};
const user={id:7,display_name:'Me',avatar:'/api/users/7/avatar?v=1'};
function harness(){
 const storage=new Map(),operations=new Map();let serial=0;
 const context=vm.createContext({window:{clearTimeout() {}, setTimeout: () => 1},serverState:{current_user:user},outboxOperationsByChat:operations,
 crypto:{randomUUID:()=>String(++serial)},listOutboxItems:async()=>[...storage.values()],
 putOutboxItem:async item=>{storage.set(item.clientId,{...item});return item},
 deleteOutboxItem:async item=>storage.delete(item.clientId),scheduleOutboxFlush(){}});
 vm.runInContext(outboxMessagesSource + queueSource + `
 const { registerOutboxOperation, removeOutboxOperation, applyOutboxOperations, withReactionState } =
   window.TaktOutboxMessages({ getState: () => serverState, outboxOperationsByChat });
 const { enqueueOutboxOperation } = window.TaktOutboxQueue({
   ...globalThis, isPaused: () => true, getState: () => serverState, registerOutboxOperation, removeOutboxOperation,
   listOutboxItems: (...args) => listOutboxItems(...args), putOutboxItem: (...args) => putOutboxItem(...args),
 });
 globalThis.api = { enqueueOutboxOperation, applyOutboxOperations, withReactionState };
 `,context);
 return {context,storage,operations,...context.api};
}
const operation=active=>({key:'reaction-9-heart',chatId:1,method:'PUT',url:'/api/messages/9/reactions',payload:{emoji:'heart',active},operation:'reaction'});
test('reaction includes own avatar immediately and idempotently preserves peers',()=>{
 const h=harness(),peer={id:8,display_name:'Peer',avatar:'/api/users/8/avatar'};
 const base={id:9,reactions:[{emoji:'heart',count:1,mine:false,users:[peer]}]};
 const added=h.withReactionState(base,'heart',true,user);
 assert.equal(added.reactions[0].count,2);assert.equal(added.reactions[0].users[0].avatar,user.avatar);
 assert.equal(h.withReactionState(added,'heart',true,user).reactions[0].count,2);
 const removed=h.withReactionState(added,'heart',false,user);
 assert.equal(removed.reactions[0].count,1);assert.deepEqual(Array.from(removed.reactions[0].users,x=>x.id),[8]);
 assert.equal(base.reactions[0].mine,false);assert.equal(base.reactions[0].users.length,1);
});
test('history cannot undo taps while storage is blocked; rapid taps persist in user order',async()=>{
 const h=harness(),read=deferred();h.context.listOutboxItems=()=>read.promise;
 const first=h.enqueueOutboxOperation(operation(true));
 assert.equal(h.applyOutboxOperations({id:9,reactions:[]},1).reactions[0].users[0].id,7);
 const second=h.enqueueOutboxOperation(operation(false));
 assert.equal(h.applyOutboxOperations({id:9,reactions:[]},1).reactions.length,0);
 h.context.listOutboxItems=async()=>[...h.storage.values()];read.resolve([]);
 await Promise.all([first,second]);
 assert.equal(h.storage.size,1);assert.equal([...h.storage.values()][0].payload.active,false);
 assert.equal(h.applyOutboxOperations({id:9,reactions:[]},1).reactions.length,0);
});
test('failed persistence releases the overlay and does not poison the next tap',async()=>{
 const h=harness();h.context.putOutboxItem=async()=>{throw Error('disk')};
 await assert.rejects(h.enqueueOutboxOperation(operation(true)),/disk/);
 assert.equal(h.applyOutboxOperations({id:9,reactions:[]},1).reactions.length,0);
 h.context.putOutboxItem=async item=>{h.storage.set(item.clientId,item);return item};
 await h.enqueueOutboxOperation(operation(true));assert.equal(h.storage.size,1);
});
