import {createMessageRecords, messageSql} from '../worker/message-records.mjs';
import {createMessagePublication} from '../worker/message-publication.mjs';
import {createConversationReads} from '../worker/conversation-reads.mjs';
import {createMessageActions} from '../worker/message-actions.mjs';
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
// The factory exercises real D1 statements on SQLite. Stub only network and companion callbacks.
function messageFixture(dependencies = {}) {
  const ctx = vm.createContext({json});
  vm.runInContext(section('async function isMember(', 'async function memberRole('), ctx);
  const {messageJson} = createMessageRecords({TEST_COMPANION_PLATFORM_ID: 'test', providerMediaFromBody: () => null});
  const routes = createMessagePublication({json, messageSql, messageJson,
    isMember:ctx.isMember, blockedResponse:ctx.blockedResponse,
    heroStickerMedia: id => id === 'known', STICKER_PREFIX: 'sticker:', replyQuoteMatches: (source, quote) => source.includes(quote),
    notifyMembers: async () => {}, respondAsTestCompanion: async () => null, repairPendingMessageFanout: async () => {},
    ...dependencies});
  return {...routes, messageJson, blockedResponse:ctx.blockedResponse};
}

test('Worker deliveries retain text, quotes, Unicode limits and idempotency across send and retry', async () => {
  const {sqlite, db} = fixture();
  try {
    const deliveries = [], repairs = [], pushes = [], pending = [];
    const api = messageFixture({
      notifyMembers: async (_db, chat, id, sender) => deliveries.push([chat, id, sender]),
      repairPendingMessageFanout: async (_db, row) => repairs.push([row.chat_id, row.id, row.sender_id]),
      sendPushForMessage: async (_env, chat, id, sender) => pushes.push([chat, id, sender]),
    });
    const runtime = {env: {}, context: {waitUntil: promise => pending.push(promise)}};
    const send = (data, route = api.sendMessage) => route({json: async () => data}, db, 1, {id:1}, runtime);
    const body = '🙂'.repeat(12000);
    assert.equal((await send({body:body+'a'})).status, 400);
    assert.equal((await send({body:'reply', reply_quote:'private'})).status, 400);
    assert.equal((await send({body:'reply', reply_to_id:1, reply_quote:'wrong'})).status, 400);
    const text = {body, client_id:'retry-text', reply_to_id:1, reply_quote:'priv'};
    const created = await send(text);
    assert.equal(created.status, 201);
    const result = await created.json();
    assert.equal(result.message.reply.quote, 'priv');
    assert.equal(result.message.body, body);
    assert.equal(result.reply, null);
    const retry = await send(text);
    assert.equal(retry.status, 200);
    assert.deepEqual(await retry.json(), {...result, duplicate:true});
    const media = {provider:'takt', kind:'sticker', provider_id:'known', client_id:'retry-media'};
    const sent = await send(media, api.sendProviderMedia);
    assert.equal(sent.status, 201);
    const repeated = await send(media, api.sendProviderMedia);
    assert.deepEqual(await repeated.json(), {...await sent.json(), duplicate:true});
    await Promise.all(pending);
    assert.deepEqual(deliveries, [[1,2,1],[1,3,1]]);
    assert.deepEqual(pushes, deliveries);
    assert.deepEqual(repairs, deliveries);
  } finally { sqlite.close(); }
});

test('Worker concurrent publication recovers the stored sender and chat for pending fanout', async () => {
  const {sqlite, db} = fixture();
  try {
    sqlite.exec("CREATE UNIQUE INDEX sender_client ON messages(sender_id,client_id)");
    const repaired = [], notified = [];
    const api = messageFixture({
      repairPendingMessageFanout: async (_db, row) => repaired.push([row.id, row.chat_id, row.sender_id]),
      notifyMembers: async () => notified.push(true),
    });
    const prepare = db.prepare.bind(db);
    db.prepare = sql => {
      if (sql.includes('INSERT OR IGNORE INTO messages')) {
        sqlite.exec("INSERT INTO messages(id,chat_id,sender_id,client_id,body,created_at) VALUES(5,1,1,'race','winner','now')");
      }
      return prepare(sql);
    };
    const response = await api.sendMessage({json: async () => ({body:'race',client_id:'race'})},db,1,{id:1});
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.message.body, 'winner');
    assert.equal(result.duplicate, true);
    assert.deepEqual(notified, []);
    assert.deepEqual(repaired, [[5,1,1]]);
  } finally { sqlite.close(); }
});

test('direct block flags remain directional and do not bleed into group messages', async () => {
  const {sqlite, db} = fixture();
  try {
    const {blockedResponse} = messageFixture();
    const prepare = db.prepare.bind(db);
    let reads = 0;
    db.prepare = query => {reads++; return prepare(query);};
    assert.equal(await blockedResponse(db,1,1), null);
    const directReads = reads;
    sqlite.exec("INSERT INTO user_blocks VALUES(1,2,'now')");
    const own = await blockedResponse(db,1,1);
    assert.equal(own.status, 409);
    assert.deepEqual(await own.json(), {error:'Переписка недоступна из-за блокировки', code:'USER_BLOCKED', blocked_by_me:true,blocked_me:false});
    assert.equal((await (await blockedResponse(db,1,2)).json()).blocked_me,true);
    sqlite.exec("INSERT INTO user_blocks VALUES(2,1,'now')");
    assert.equal((await (await blockedResponse(db,1,1)).json()).blocked_me,true);
    sqlite.exec("UPDATE chats SET kind='group'");
    assert.equal(await blockedResponse(db,1,1), null);
    sqlite.exec("UPDATE chats SET kind='direct'; UPDATE chat_members SET removed_at='now' WHERE user_id=2");
    assert.equal(await blockedResponse(db,1,1), null);
    assert.equal(directReads, 1);
  } finally { sqlite.close(); }
});

test('Worker preserves album order, fallback captions and reactions while filtering deleted reply media', () => {
  const {messageJson} = messageFixture();
  const row = {body:'message',sender_id:1,reply_to_id:9,reply_body:'quoted',reply_attachment_id:7,
    attachments_json:JSON.stringify([{id:3,spoiler:1},null,{id:2,width:96}]),
    reactions_json:JSON.stringify([{emoji:'👍',user_id:2},{emoji:'👍',user_id:1},{emoji:'❤️',user_id:3}])};
  const current = messageJson(row,1);
  assert.deepEqual(Array.from(current.attachments, item=>item.id), [3,2]);
  assert.equal(current.attachment.spoiler, true);
  assert.equal(current.reply.attachment.url, '/api/attachments/7');
  assert.equal(current.reply.attachment.name, 'Вложение');
  assert.deepEqual(Array.from(current.reactions, item=>[item.emoji,item.count,item.mine]), [['👍',2,true],['❤️',1,false]]);
  assert.equal(messageJson({...row,reply_deleted_at:'now'},1).reply,null);
  assert.equal(messageJson({...row,deleted_at:'now'},1).attachments.length,0);
});

test('Worker history skips hydration for chats without pins and keeps the public chat shape', async () => {
  const {sqlite, db} = fixture();
  try {
    let requests = 0;
    const {messages} = createConversationReads({
      json, isMember:async()=>true, messageSql, messageJson:row=>row, chatForUser:async(_db,chat)=>chat,
      pinnedMessagesForChat:async()=>{ requests++; return [{id:1}]; },
    });
    const page = async () => (await messages(db,1,{id:1})).json();
    const empty = await page();
    assert.deepEqual(empty.pinned_messages,[]);
    assert.equal('has_pins' in empty.chat,false);
    assert.equal(requests,0);
    sqlite.exec("INSERT INTO chat_pinned_messages VALUES(1,1,1,'now')");
    assert.deepEqual((await page()).pinned_messages,[{id:1}]);
    assert.equal(requests,1);
  } finally { sqlite.close(); }
});

test('Worker pin cap is atomic, repeats are silent and the ordered result uses one read', async () => {
  const {sqlite, db} = fixture();
  try {
    sqlite.exec(`WITH RECURSIVE ids(n) AS (SELECT 2 UNION ALL SELECT n+1 FROM ids WHERE n<51)
      INSERT INTO messages(id,chat_id,sender_id,body,created_at) SELECT n,1,1,'text','2026-12-13' FROM ids;
      INSERT INTO chat_pinned_messages SELECT 1,id,1,'2026-01-01' FROM messages WHERE id<50;`);
    const events = [];
    const {pinnedMessagesForChat} = createMessageRecords({providerMediaFromBody: () => null, TEST_COMPANION_PLATFORM_ID:'test'});
    const {updatePinnedMessage} = createMessageActions({json, pinnedMessagesForChat,
      isMember: async () => true, blockedResponse: async () => null, emitChatEvent: async (...event) => events.push(event)});
    const pin = id => updatePinnedMessage({method:'PUT'},db,id,{id:1});
    const [a,b] = await Promise.all([pin(50),pin(51)]);
    assert.deepEqual([a.status,b.status].sort(), [200,409]);
    const saved = (await (a.ok ? a : b).json()).pinned_messages;
    assert.equal(saved.length,50);
    assert.equal(saved[1].id,49);
    assert.equal(saved[0].pinned_by,1);
    assert.equal((await pin(saved[0].id)).status,200);
    assert.equal(events.length,1);
    sqlite.exec("UPDATE messages SET deleted_at='now' WHERE id=49");
    let reads=0;
    const stored = await pinnedMessagesForChat({prepare(sql){reads++; return db.prepare(sql);}},1,1);
    assert.equal(reads,1);
    assert.equal(stored.length,49);
    assert.equal(stored[1].id,48);
  } finally { sqlite.close(); }
});

test('Worker summary preserves the latest four per category, overlaps, transcripts and access checks', async () => {
  const {sqlite, db} = fixture();
  try {
    sqlite.exec(`INSERT INTO attachments(id,chat_id,uploader_id,storage_key,original_name,content_type,size,kind,created_at)
      VALUES(1,1,1,'attachment','notes.txt','text/plain',12,'file','now');
      WITH RECURSIVE ids(n) AS (SELECT 2 UNION ALL SELECT n+1 FROM ids WHERE n<130)
      INSERT INTO messages(id,chat_id,sender_id,body,created_at) SELECT n,1,1,'text','now' FROM ids;
      UPDATE messages SET body='решил?' WHERE id>=124;
      UPDATE messages SET body='', attachment_id=1 WHERE id=124;
      UPDATE messages SET attachment_id=1, transcript='нужно проверить' WHERE id=128;
      UPDATE messages SET deleted_at='now' WHERE id=130;`);
    const {chatSummary} = createConversationReads({json,isMember:async (_db,_chat,id)=>id===1,
      messageSql:()=>assert.fail('summary must not hydrate full albums or reactions')});
    assert.equal((await chatSummary({},1,{id:3})).status,404);
    const data = await (await chatSummary(db,1,{id:1})).json();
    assert.equal(data.source_count,120);
    assert.deepEqual(data.decisions.map(row=>row.message_id),[126,127,128,129]);
    assert.deepEqual(data.actions.map(row=>row.message_id),[126,127,128,129]);
    assert.deepEqual(data.files.map(row=>row.text),['notes.txt','нужно проверить']);
    assert.equal(data.other_count,115);
    assert.equal(data.method,'extractive');
  } finally { sqlite.close(); }
});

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
 vm.runInContext(section('async function exportUserData(','async function createCall(')+'globalThis.exportData=exportUserData;',ctx);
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
    const {messageJson, forwardMessage} = messageFixture();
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

test('Worker keeps a single private bookmark across two devices and guards undo by copy ID', async () => {
  const {sqlite, db} = fixture();
  db.batch = statements => Promise.all(statements.map(s => s.run()));
  try {
    sqlite.exec(`INSERT INTO chats(id,kind,title,avatar,saved_owner_id,created_at) VALUES(2,'direct','Saved','',1,'now');
      INSERT INTO chat_members(chat_id,user_id) VALUES(2,1);`);
    const events = [];
    const { forwardMessage } = messageFixture({notifyMembers: async (...args) => events.push(args[2])});
    const { savedMessage } = createMessageActions({json});
    const save = client_id => forwardMessage({json: async () => ({chat_id:2, client_id})}, db, 1, {id:1});
    const responses = await Promise.all([save('desk'), save('phone')]);
    assert.deepEqual(responses.map(r=>r.status).sort(), [200,201]);
    const copies = await Promise.all(responses.map(r=>r.json()));
    const id = copies[0].message.id;
    assert.equal(copies[1].message.id, id);
    assert.deepEqual(events, [id]);
    const status = async uid => (await savedMessage(db, 1, {id:uid})).json();
    assert.deepEqual(await status(2), {copy_id:null});
    assert.deepEqual(await status(1), {copy_id:id});
    assert.equal((await savedMessage(db, 1, {id:1}, 1)).status, 409);
    await savedMessage(db, 1, {id:1}, id);
    assert.deepEqual(await status(1), {copy_id:null});
    const changes = sqlite.prepare('SELECT user_id, chat_id, kind, payload FROM realtime_events').all();
    assert.deepEqual(changes.map(e=>[e.user_id,e.chat_id,e.kind,JSON.parse(e.payload)]),
      [[1,2,'chat',{action:'message-deleted',message_id:id}]]);
    assert.equal(sqlite.prepare('SELECT body FROM messages WHERE id=1').get().body, 'private');
    assert.equal((await save('again')).status, 201);
    assert.equal((await savedMessage(db, 1, {id:1}, id)).status, 409);
  } finally { sqlite.close(); }
});

test('Worker preserves edited notes and removes even large sets of old private duplicates in one batch', async () => {
  const {sqlite, db} = fixture();
  try {
    sqlite.exec(`INSERT INTO chats(id,kind,title,avatar,saved_owner_id,created_at) VALUES(2,'direct','Saved','',1,'now');
      INSERT INTO chat_members(chat_id,user_id) VALUES(2,1);
      INSERT INTO messages(id, chat_id, sender_id, forwarded_from_id, body, created_at, edited_at)
      VALUES(2,2,1,1,'My own note','now','later');`);
    const {savedMessage} = createMessageActions({json});
    const {forwardMessage} = messageFixture();
    assert.equal((await (await savedMessage(db,1,{id:1})).json()).copy_id, null);
    const response = await forwardMessage({json:async()=>({chat_id:2,client_id:'new'})}, db, 1, {id:1});
    assert.equal(response.status,201);
    const insert = sqlite.prepare("INSERT INTO messages(chat_id,sender_id,body,forwarded_from_id,created_at) VALUES(2,1,'private',1,'now')");
    for (let i=0;i<180;i++) insert.run();
    const copy = (await (await savedMessage(db,1,{id:1})).json()).copy_id;
    let writes = 0;
    db.batch = statements => { writes+=statements.length; return Promise.all(statements.map(s=>s.run())); };
    assert.equal((await savedMessage(db, 1, {id:1},copy)).status, 200);
    assert.ok(writes <= 6);
    assert.deepEqual(sqlite.prepare('SELECT body FROM messages WHERE chat_id=2 AND deleted_at IS NULL').all().map(m=>m.body), ['My own note']);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM realtime_events WHERE user_id=1 AND chat_id=2 AND json_extract(payload,'$.action')='message-deleted'").get().n,181);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM realtime_events WHERE user_id=2').get().n,0);
  } finally { sqlite.close(); }
});

test('Worker accepts every visible reaction and concurrent repeats keep one vote', async () => {
  const {sqlite,db} = fixture();
  try {
    const allowed = vm.runInNewContext(section('const ALLOWED_REACTIONS = ', 'const APPEARANCE_THEMES') + 'ALLOWED_REACTIONS');
    const {messageJson} = messageFixture();
    const {toggleReaction} = createMessageActions({json,messageSql,messageJson,
      isMember:async()=>true,blockedResponse:async()=>null,ALLOWED_REACTIONS:allowed,emitChatEvent:async()=>{}});
    const choose = (emoji, active) => toggleReaction({json:async()=>({emoji,active})},db,1,{id:1});
    const template = readFileSync(new URL('../templates/messenger.html',import.meta.url),'utf8');
    const buttons = [...template.matchAll(/data-message-reaction="([^"]+)"/g)].map(m=>m[1]);
    assert.deepEqual(buttons,['❤️','👎','👍','🌚','🔥','🥰','👏','😂','😮','😢','🙏','🎯','🙌','🤝','🗑️']);
    assert.equal(allowed.size,buttons.length);
    for (const emoji of buttons) {
      const responses = await Promise.all([choose(emoji,true),choose(emoji,true)]);
      assert.deepEqual(responses.map(response=>response.status),[200,200],emoji);
      assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM message_reactions WHERE message_id=1 AND emoji=?').get(emoji).n,1);
      assert.equal((await choose(emoji,false)).status,200);
      assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM message_reactions').get().n,0);
    }
    assert.equal((await choose('not-a-reaction',true)).status,400);
    assert.equal((await choose('👎👎',true)).status,400);
    assert.equal(sqlite.prepare('SELECT body FROM messages WHERE id=1').get().body,'private');
  } finally {sqlite.close();}
});

test('D1 delivers every overdue or manually restored reminder alongside a new message in the same chat', async () => {
  const {sqlite, db} = fixture();
  try {
    sqlite.exec(`
      CREATE UNIQUE INDEX idx_inbox_one_active_chat ON inbox_items(user_id, chat_id) WHERE status = 'active';
      INSERT INTO messages(id, chat_id, sender_id, body, created_at) VALUES
        (2,1,1,'first','then'),(3,1,2,'second','then'),(4,1,1,'third','then'),(5,1,1,'fourth','then');
      INSERT INTO inbox_items(id,user_id,chat_id,message_id,kind,status,note,remind_at,created_at) VALUES
        (1,1,1,1,'reply','active','',NULL,'2026-01-01'),
        (2,1,1,2,'reply','later','two','2025-01-01','2026-01-01'),
        (3,1,1,3,'reply','later','three','2025-01-02','2026-01-01'),
        (4,1,1,4,'reply','later','four','next-session:then','2026-01-01'),
        (5,1,1,5,'reply','later','five','2099-01-01','2026-01-01');
    `);
    sqlite.exec(readFileSync(new URL('../drizzle/0044_inbox_reminders.sql',import.meta.url),'utf8'));
    const ctx = vm.createContext({json, NEXT_SESSION_REMINDER_PREFIX:'next-session:'});
    vm.runInContext(section('async function reactivateDueInbox(', 'const state = createStateRoute(')
      + section('async function updateInbox(', 'const { updateMessage, updatePinnedMessage'),ctx);
    db.batch = statements => Promise.all(statements.map(statement => statement.run()));
    const query = sqlite.prepare("SELECT message_id, note FROM inbox_items WHERE status='active' ORDER BY message_id");
    const entries = () => query.all().map(row => [row.message_id, row.note]);
    await ctx.reactivateDueInbox(db,1);
    assert.deepEqual(entries(),[[1,''], [2,'two'], [3,'three']]);
    await ctx.reactivateNextSessionInbox(db,1);
    const restored = await ctx.updateInbox({json:async()=>({status:'active',note:''})},db,5,{id:1});
    assert.equal((await restored.json()).id,5);
    assert.deepEqual(entries(),[[1,''], [2,'two'], [3,'three'], [4,'four'], [5,'five']]);
    assert.throws(() => sqlite.exec("INSERT INTO inbox_items(user_id,chat_id,message_id,status,created_at) VALUES(1,1,3,'active','now')"), /UNIQUE/);
    const {postponeMessage} = createMessageActions({json,normalizeReminder:v=>v,isMember:async()=>true});
    const reschedule = () => postponeMessage({json:async()=>({remind_at:'2099-12-12',note:'revised'})},db,4,{id:1});
    const [a,b] = await Promise.all([reschedule(),reschedule()]);
    assert.equal((await a.json()).id,4);
    assert.equal((await b.json()).id,4);
    assert.deepEqual(entries(),[[1,''], [2,'two'], [3,'three'], [5,'five']]);
    assert.equal(sqlite.prepare("SELECT count(*) AS n FROM inbox_items WHERE message_id=4 AND status='later'").get().n,1);
  } finally { sqlite.close(); }
});

test('D1 bulk inbox dismissal applies only to the active message the user saw, with safe retries', async () => {
  const {sqlite,db} = fixture();
  try {
    sqlite.exec("INSERT INTO inbox_items(id,user_id,chat_id,message_id,kind,status,note,remind_at,created_at) VALUES(7,1,1,1,'reply','active','note',NULL,'today')");
    const ctx = vm.createContext({json,normalizeReminder:v=>v});
    vm.runInContext(section('async function updateInbox(', 'const { updateMessage, updatePinnedMessage'),ctx);
    const snapshot = {status:'done', expected_status:'active', expected_message_id:1};
    const update = (patch={}, owner=1) => ctx.updateInbox({json:async()=>({...snapshot,...patch})},db,7,{id:owner});
    const current = () => Array.from(sqlite.prepare('SELECT status,note,remind_at FROM inbox_items WHERE id=7').iterate(),row=>[row.status,row.note,row.remind_at])[0];
    assert.equal((await update({},2)).status,404);
    for (const invalid of [{status:'later'},{expected_status:'later'},{expected_status:null},
      {expected_message_id:0},{expected_message_id:-1},{expected_message_id:1.5},
      {expected_message_id:'1'},{expected_message_id:false},{expected_message_id:2**63}]) {
      assert.equal((await update(invalid)).status,400);
    }
    assert.equal((await ctx.updateInbox({json:async()=>({status:'done',expected_message_id:1})},db,7,{id:1})).status,400);
    for (const id of [null,2]) {
      const changed = await update({expected_message_id:id});
      assert.equal(changed.status,409);
      assert.equal((await changed.json()).code,'INBOX_STATUS_CHANGED');
    }
    assert.deepEqual(current(),['active','note',null]);
    sqlite.exec("UPDATE inbox_items SET status='later',note='moved',remind_at='2099-01-01'");
    const moved = await update();
    assert.equal(moved.status,409);
    assert.equal((await moved.json()).status,'later');
    assert.deepEqual(current(),['later','moved','2099-01-01']);
    sqlite.exec("UPDATE inbox_items SET status='active',remind_at=NULL");
    assert.equal((await update()).status,200);
    assert.deepEqual(current(),['done','',null]);
    sqlite.exec("UPDATE inbox_items SET note='retained'");
    assert.equal((await update()).status,200);
    assert.deepEqual(current(),['done','retained',null]);
    sqlite.exec("UPDATE inbox_items SET status='active',message_id=NULL");
    assert.equal((await update()).status,409);
    assert.equal((await update({expected_message_id:null})).status,200);
    sqlite.exec("UPDATE inbox_items SET status='active'");
    assert.equal((await ctx.updateInbox({json:async()=>({status:'done',expected_status:'active'})},db,7,{id:1})).status,200);
    sqlite.exec("UPDATE inbox_items SET status='later'");
    assert.equal((await ctx.updateInbox({json:async()=>({status:'done'})},db,7,{id:1})).status,200);
    assert.equal(sqlite.prepare("SELECT body FROM messages WHERE id=1").get().body,'private');
  } finally { sqlite.close(); }
});
