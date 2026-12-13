import { createRealtimePoll } from '../worker/realtime-poll.mjs';
import {createAttachmentReads} from '../worker/attachment-reads.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import vm from 'node:vm';
const source=readFileSync(new URL('../worker/index.mjs',import.meta.url),'utf8');
const schema=readFileSync(new URL('../app.py',import.meta.url),'utf8').split('SCHEMA = """')[1].split('"""')[0];
const section=(from,to)=>source.slice(source.indexOf(from),source.indexOf(to,source.indexOf(from)));
function fixture() {
 const sqlite=new DatabaseSync(':memory:'); sqlite.exec(schema);
 sqlite.exec(`INSERT INTO users(id,username,display_name,avatar,created_at) VALUES(1,'one','One','','2026-10-03'),(2,'two','Two','','2026-10-03');
 INSERT INTO chats(id,kind,title,avatar,created_at) VALUES(1,'direct','Chat','','2026-10-03');
 INSERT INTO chat_members(chat_id,user_id) VALUES(1,1),(1,2);
 INSERT INTO messages(id,chat_id,sender_id,body,created_at) VALUES(1,1,2,'private','2026-10-03');`);
 const db={prepare(sql){const statement=sqlite.prepare(sql);return {args:[],bind(...args){this.args=args;return this;},async first(){return statement.get(...this.args)||null;},async all(){return {results:statement.all(...this.args)};},async run(){const r=statement.run(...this.args);return {meta:{changes:Number(r.changes),last_row_id:Number(r.lastInsertRowid)}};}};}};
 return {sqlite,db};
}
const json=(data,status=200,headers={})=>new Response(JSON.stringify(data),{status,headers});
test('Worker revokes queued plaintext without trapping the realtime cursor',async()=>{
 const {sqlite,db}=fixture();try {
 sqlite.exec(`INSERT INTO realtime_events(user_id,chat_id,kind,payload,created_at) VALUES(1,1,'message','{"message_id":1,"body":"secret"}','now');
 DELETE FROM chat_members WHERE chat_id=1 AND user_id=1;`);
 const {realtimeEvents}=createRealtimePoll({json,recordDeliveryLatencyBatch:async()=>{}});
 const page=await(await realtimeEvents(db,new URL('https://takt.test/api/events?wait=0'),{id:1})).json();
 assert.equal(page.events[0].kind,'chat');assert.equal(page.events[0].payload.action,'access-revoked');
 assert.equal(JSON.stringify(page).includes('secret'),false);assert.equal(page.cursor,1);
 assert.equal(sqlite.prepare('SELECT delivered_at FROM messages WHERE id=1').get().delivered_at,null);
 assert.equal((await(await realtimeEvents(db,new URL('https://takt.test/api/events?wait=0&after=1'),{id:1})).json()).events.length,0);
 }finally{sqlite.close();}
});
test('Worker exports exclude removed and trashed membership while preserving active history',async()=>{
 const {sqlite,db}=fixture();try {
 const ctx=vm.createContext({json,messageSql:where=>'SELECT m.* FROM messages m WHERE '+where,messageJson:row=>row});
 vm.runInContext(section('async function exportUserData(','const summaryItem =')+'globalThis.exportData=exportUserData;',ctx);
 assert.equal((await (await ctx.exportData(db,{id:1})).json()).messages.length,1);
 for(const column of ['removed_at','trashed_at']) {sqlite.exec(`UPDATE chat_members SET ${column}='2026-10-03' WHERE user_id=1`);
 const result=await (await ctx.exportData(db,{id:1})).json();assert.equal(result.messages.length,0);assert.equal(result.chats.length,0);sqlite.exec(`UPDATE chat_members SET ${column}=NULL`);}
 }finally{sqlite.close();}
});
test('Worker restricts saved forward origins to the owner with current source access', async () => {
  const { sqlite, db } = fixture();
  try {
    sqlite.exec(`INSERT INTO chats(id,kind,title,avatar,saved_owner_id,created_at) VALUES(2,'direct','Saved','',1,'now');
      INSERT INTO chat_members(chat_id,user_id) VALUES(2,1);`);
    const ctx = vm.createContext({ json, TEST_COMPANION_PLATFORM_ID: 'test', providerMediaFromBody: () => null,
      blockedResponse: async () => null, notifyMembers: async () => {} });
    vm.runInContext(section('const messageSql =', 'async function pinnedMessagesForChat(')
      + section('async function isMember(', 'async function blockState(')
      + section('async function forwardMessage(', 'async function sendProviderMedia(')
      + 'globalThis.api = { messageSql, messageJson, forwardMessage };', ctx);
    const { messageSql, messageJson, forwardMessage } = ctx.api;
    const forward = async (id, chat_id) => {
      const response = await forwardMessage({ json: async () => ({ chat_id }) }, db, id, { id: 1 });
      assert.equal(response.status, 201);
      return (await response.json()).message;
    };
    const attribution = { id: 1, sender: 'Two' };
    assert.deepEqual((await forward(1, 1)).forward, attribution);
    const copy = await forward(1, 2);
    assert.deepEqual((await forward(copy.id, 1)).forward, { id: copy.id, sender: 'One' });
    const query = sqlite.prepare(messageSql('m.chat_id = 2 AND m.id = ?', true));
    const saved = (viewer = 1) => ({ ...messageJson(query.get(copy.id), viewer).forward });
    assert.deepEqual(saved(2), attribution);
    assert.deepEqual(copy.forward, { ...attribution, chat_id: 1 });
    assert.deepEqual(saved(), copy.forward);
    sqlite.exec("UPDATE chats SET feed_key='news',kind='group' WHERE id=1");
    assert.deepEqual(saved(), copy.forward);
    for (const column of ['trashed_at', 'removed_at']) {
      sqlite.exec(`UPDATE chat_members SET ${column}='now' WHERE chat_id=1 AND user_id=1`);
      assert.deepEqual(saved(), attribution);
      sqlite.exec(`UPDATE chat_members SET ${column}=NULL WHERE chat_id=1 AND user_id=1`);
    }
    sqlite.exec("UPDATE messages SET deleted_at='now', body='changed' WHERE id=1");
    assert.deepEqual(saved(), attribution);
    assert.equal(messageJson(query.get(copy.id), 1).body, 'private');
    sqlite.exec('UPDATE messages SET deleted_at=NULL WHERE id=1; DELETE FROM chat_members WHERE chat_id=1 AND user_id=1');
    assert.deepEqual(saved(), attribution);
  } finally { sqlite.close(); }
});
test('Worker stored voice label never overrides the safe inline MIME allowlist',async()=>{
 const {getAttachment}=createAttachmentReads({json});
 for(const [type,expected] of [['text/html','attachment'],['image/svg+xml','attachment'],['audio/webm','inline']]) {
 const row={storage_key:'file',kind:'voice',content_type:type,original_name:'file',size:3};
 const env={DB:{prepare:()=>({bind(){return this;},first:async()=>row})},FILES:{get:async()=>({body:'abc',size:3})}};
 const response=await getAttachment(new Request('https://takt.test/api/attachments/1'),env,1,{id:1});
 assert.ok(response.headers.get('content-disposition').startsWith(expected));assert.equal(response.headers.get('x-content-type-options'),'nosniff');}
});
test('Worker push rejects arbitrary endpoints and never follows redirects',async()=>{
 let options;
 const ctx=vm.createContext({URL,Response,AbortSignal,encryptWebPushPayload:async()=>new Uint8Array(),vapidAuthorization:async()=>'',fetch:async(_url,init)=>{options=init;return new Response();}});
 vm.runInContext(section('function validPushEndpoint(','const validGiphyUrl =')+'globalThis.api={validPushEndpoint,sendWebPush};',ctx);
 for(const value of ['https://127.0.0.1/','https://evil.test/','https://fcm.googleapis.com.evil.test/','https://x@fcm.googleapis.com/','https://fcm.googleapis.com:8443/']) assert.equal(ctx.api.validPushEndpoint(value),false);
 for(const value of ['https://fcm.googleapis.com/push/1','https://updates.push.services.mozilla.com/wpush/1','https://wns.notify.windows.com/1','https://web.push.apple.com/1']) assert.equal(ctx.api.validPushEndpoint(value),true);
 assert.equal((await ctx.api.sendWebPush({}, {endpoint:'https://evil.test/'}, {})).status,410);assert.equal(options,undefined);
 await ctx.api.sendWebPush({}, {endpoint:'https://fcm.googleapis.com/push/1'}, {});assert.equal(options.redirect,'error');assert.ok(options.signal);
});
test('Worker concurrency leases are global to the database and released after success or failure',async()=>{
 const {sqlite,db}=fixture();const finish=[];try {
 const {boundedRealtimeEvents}=createRealtimePoll({json,consumeRateLimit:async()=>({allowed:true}),rateLimitResponse:()=>json({},429)});
 const prepare=db.prepare;
 db.prepare=sql=>sql.includes('FROM realtime_events e')
   ? {bind(){return this;},all:()=>new Promise((resolve,reject)=>finish.push({resolve,reject}))}
   : prepare(sql);
 const poll=()=>boundedRealtimeEvents(db,new URL('https://takt.test/api/events?wait=0'),{id:1});
 const pending=[];for(let i=0;i<16;i++){pending.push(poll());await new Promise(r=>setImmediate(r));}
 assert.equal((await poll()).status,429);
 finish.forEach(item=>item.resolve({results:[]}));await Promise.all(pending);
 assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM realtime_poll_leases').get().n,0);
 const failed=poll();await new Promise(r=>setImmediate(r));
 finish.at(-1).reject(new Error('database unavailable'));await assert.rejects(failed);
 assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM realtime_poll_leases').get().n,0);
 }finally{sqlite.close();}
});
test('D1 migration enforces atomic storage, push, and KeyPackage quotas',()=>{
 const {sqlite}=fixture();try {
 sqlite.exec('CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY,name TEXT,applied_at TEXT)');
 sqlite.exec(readFileSync(new URL('../drizzle/0032_security_quotas.sql',import.meta.url),'utf8'));
 const reserve=sqlite.prepare("INSERT INTO attachment_storage_reservations VALUES(?,?,?,'2026-10-03')");reserve.run('full',1,10737418240);assert.throws(()=>reserve.run('overflow',1,1),/STORAGE_QUOTA/);reserve.run('other-user',2,1);
 const push=sqlite.prepare("INSERT INTO push_subscriptions(user_id,device_id,endpoint,p256dh,auth,created_at,last_used_at) VALUES(1,'dev',?,'key','auth','now','now')");for(let i=0;i<32;i++)push.run('https://fcm.googleapis.com/'+i);assert.throws(()=>push.run('https://fcm.googleapis.com/overflow'),/PUSH_SUBSCRIPTION_LIMIT/);
 sqlite.exec("INSERT INTO e2ee_devices(device_id,user_id,identity_key,credential,cipher_suite,status,approval_challenge,created_at) VALUES('device',1,'key','cred','suite','active','challenge','now')");
 const pkg=sqlite.prepare("INSERT INTO mls_key_packages(reference,user_id,device_id,cipher_suite,key_package,created_at,expires_at) VALUES(?,1,'device','suite','payload','now','later')");for(let i=0;i<100;i++)pkg.run('package-'+i);assert.throws(()=>pkg.run('overflow'),/KEY_PACKAGE_QUOTA/);
 }finally{sqlite.close();}
});

test('Worker device approval requires an Ed25519 signature bound to the pending identity',async()=>{
 const {sqlite,db}=fixture();try {
 const signer=await crypto.subtle.generateKey('Ed25519',true,['sign','verify']);
 const encode=bytes=>Buffer.from(bytes).toString('base64url');
 const publicKey=encode(await crypto.subtle.exportKey('raw',signer.publicKey));
 const targetKey=encode(new Uint8Array(32).fill(2));
 const insert=sqlite.prepare("INSERT INTO e2ee_devices(device_id,user_id,identity_key,credential,cipher_suite,status,approval_challenge,created_at) VALUES(?,1,?,'cred','suite',?,'challenge','now')");
 insert.run('trusted-device-001',publicKey,'active');insert.run('pending-device-002',targetKey,'pending');
 const ctx=vm.createContext({crypto,json,textEncoder:new TextEncoder(),canonicalBase64Url:(s,min,max)=>{try{const bytes=Buffer.from(s,'base64url');return bytes.length>=min&&bytes.length<=max?{bytes}:null;}catch{return null;}}});
 vm.runInContext(section('async function approveE2eeDevice(','async function revokeE2eeDevice(')+'globalThis.approve=approveE2eeDevice;',ctx);
 const request=payload=>({headers:new Headers({'x-takt-device-id':'trusted-device-001'}),json:async()=>payload});
 assert.equal((await ctx.approve(request({challenge:'challenge'}),db,'pending-device-002',{id:1})).status,403);
 const payload=new TextEncoder().encode(`takt-e2ee-approve-v1\n1\ntrusted-device-001\npending-device-002\n${targetKey}\nchallenge`);
 const approval_signature=encode(await crypto.subtle.sign('Ed25519',signer.privateKey,payload));
 assert.equal((await ctx.approve(request({challenge:'challenge',approval_signature}),db,'pending-device-002',{id:1})).status,200);
 assert.equal(sqlite.prepare("SELECT status FROM e2ee_devices WHERE device_id='pending-device-002'").get().status,'active');
 assert.equal((await ctx.approve(request({challenge:'challenge',approval_signature}),db,'pending-device-002',{id:1})).status,404);
 }finally{sqlite.close();}
});

test('Worker validates attachment visibility before probing storage and never reads the media body for HEAD', async () => {
 const {sqlite,db}=fixture();
 try {
   sqlite.exec(`INSERT INTO attachments (id,chat_id,uploader_id,storage_key,original_name,content_type,size,kind,created_at)
      VALUES (7,1,2,'object','photo.jpg','image/jpeg',32000,'file','now');
      INSERT INTO message_attachments (message_id,attachment_id,position) VALUES (1,7,0);`);
   const {getAttachment}=createAttachmentReads({json});
   const calls=[];
   const env={DB:db,FILES:{
     async head(key) {
       calls.push(key);
       if (key.endsWith('-thumb')) return null;
       return {size:650,httpMetadata:{contentType:'image/webp'}};
     },
     async get() { assert.fail('HEAD must not open an attachment body'); },
   }};
   const probe=variant => getAttachment(new Request('https://takt.test/api/attachments/7'+variant,{
     method:'HEAD',headers:{range:'bytes=0-5'},
   }),env,7,{id:1});
   const preview=await probe('?preview=display');
   assert.equal(preview.status,200);
   assert.equal(preview.headers.get('content-length'),'650');
   assert.equal(preview.headers.get('content-type'),'image/webp');
   assert.equal(preview.headers.get('vary'),'Cookie');
   assert.equal(await preview.text(),'');
   assert.equal((await probe('?preview=thumb')).status,503);
   const original=await probe('?download=1');
   assert.equal(original.status,200);
   assert.equal(original.headers.get('content-length'),'32000');
   assert.match(original.headers.get('content-disposition'),/^attachment/);
   assert.equal(await original.text(),'');
   sqlite.exec("UPDATE chat_members SET removed_at='now' WHERE user_id=1");
   assert.equal((await probe('?preview=display')).status,404);
   assert.deepEqual(calls,['object.preview-display','object.preview-thumb','object']);
 } finally { sqlite.close(); }
});
