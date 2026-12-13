import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import vm from 'node:vm';
import test from 'node:test';
import {sniffRasterAttachmentType} from '../dist/server/index.js';
import {automaticFeed} from '../worker/feed-sources.mjs';
import {createConversationReads} from '../worker/conversation-reads.mjs';
const source=readFileSync(new URL('../worker/index.mjs',import.meta.url),'utf8');
const section=(from,to)=>source.slice(source.indexOf(from),source.indexOf(to,source.indexOf(from)));

test('a read-only acknowledgement commits delivery without fetching a history page or pins', async () => {
  const sqlite = new DatabaseSync(':memory:');
  try {
    sqlite.exec(readFileSync(new URL('../app.py',import.meta.url),'utf8').split('SCHEMA = """')[1].split('"""')[0]);
    sqlite.exec(`INSERT INTO users(id,username,display_name,avatar,created_at) VALUES
      (1,'one','One','','now'),(2,'two','Two','','now');
      INSERT INTO chats(id,kind,title,avatar,created_at) VALUES(1,'direct','Chat','','now');
      INSERT INTO messages(id,chat_id,sender_id,body,created_at) VALUES(1,1,2,'Visible','now'),(2,1,2,'Newer','now')`);
    const db = {
      prepare(sql) {
        const stmt = sqlite.prepare(sql);
        return {bind: (...args) => ({
          first: () => stmt.get(...args),
          all: () => ({results: stmt.all(...args)}),
          run: () => stmt.run(...args),
        })};
      },
      batch: statements => statements.forEach(stmt => stmt.run()),
    };
    const events = [];
    const {messages} = createConversationReads({
      json: data => data, isMember: () => true,
      chatEventStatements: (_db, _chatId, _kind, payload) => [{run: () => events.push(payload)}],
      recordDeliveryLatencyBatch: () => {},
      messageSql: () => assert.fail('history requested'),
      chatForUser: () => assert.fail('chat profile requested'),
      pinnedMessagesForChat: () => assert.fail('pins requested'),
    });
    const ack = await messages(db, 1, {id: 1}, true, 0, 0, 1, 1, 0, false, true);
    assert.deepEqual(ack, {ok: true});
    assert.deepEqual(events.map(event => event.last_read_message_id), [1]);
    assert.ok(sqlite.prepare('SELECT read_at FROM messages WHERE id=1').get().read_at);
    assert.equal(sqlite.prepare('SELECT read_at FROM messages WHERE id=2').get().read_at, null);
  } finally { sqlite.close(); }
});

test('D1 metric migration keeps existing counters and admits UI samples',()=>{
  const db=new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT,applied_at TEXT);
      CREATE TABLE operational_metrics(bucket_start INTEGER,metric TEXT CHECK(metric IN ('upload_error')),dimension TEXT,sample_count INTEGER,value_total INTEGER,value_max INTEGER,PRIMARY KEY(bucket_start,metric,dimension));
      INSERT INTO operational_metrics VALUES(100,'upload_error','network',3,3,1);`);
    db.exec(readFileSync(new URL('../drizzle/0025_ui_performance_metrics.sql',import.meta.url),'utf8'));
    db.exec("INSERT INTO operational_metrics VALUES(100,'ui_render_ms','mobile',1,125,125)");
    assert.equal(db.prepare("SELECT sample_count FROM operational_metrics WHERE metric='upload_error'").get().sample_count,3);
    assert.equal(db.prepare('PRAGMA user_version').get().user_version,25);
  } finally {db.close();}
});

test('D1 summaries preserve every direct/group field while batching queries', async()=>{
  const sqlite=new DatabaseSync(':memory:');
  try {
    const schema=readFileSync(new URL('../app.py',import.meta.url),'utf8').split('SCHEMA = """')[1].split('"""')[0];
    sqlite.exec(schema);
    sqlite.exec(`INSERT INTO users(id,username,display_name,avatar,created_at) VALUES(1,'one','One','','2026-09-07'),(2,'two','Two','','2026-09-07');
      INSERT INTO user_blocks(blocker_id,blocked_id,created_at) VALUES(1,2,'2026-09-07');`);
    for(let id=1;id<=170;id++) {
      sqlite.prepare("INSERT INTO chats(id,kind,title,avatar,created_at) VALUES(?,?,?,'','2026-09-07')").run(id,id===1?'direct':'group',`Chat ${id}`);
      sqlite.prepare('INSERT INTO chat_members(chat_id,user_id) VALUES(?,1),(?,2)').run(id,id);
      sqlite.prepare("INSERT INTO messages(id,chat_id,sender_id,body,created_at) VALUES(?,?,1,'Message','2026-09-07')").run(id,id);
    }
    sqlite.exec("INSERT INTO chat_notification_settings(user_id,chat_id,mode,updated_at) VALUES(1,1,'mentions','now'),(1,81,'muted','now'),(2,81,'all','now')");
    const rows=sqlite.prepare('SELECT c.*, c.id AS last_message_id FROM chats c').all();
    let queries=0;
    const db={prepare(sql){queries++;const statement=sqlite.prepare(sql);return {args:[],bind(...args){assert.ok(args.length<=100);this.args=args;return this;},
      async first(){return statement.get(...this.args);},async all(){return {results:statement.all(...this.args)};}};}};
    const context=vm.createContext({automaticFeed,systemEventLabel:()=>null,providerMediaFromBody:()=>null,presenceNow:()=>1800000000,TEST_COMPANION_PLATFORM_ID:'test'});
    vm.runInContext(section('async function chatSummaryBatch(', 'const messageSql =')+section('async function blockState(', 'async function directChatBlock(')
      +'globalThis.api={chatSummaryBatch,chatForUser};',context);
    const old=await Promise.all(rows.map(row=>context.api.chatForUser(db,row,1)));
    queries=0;
    const summaries=await context.api.chatSummaryBatch(db,rows,1);
    const batched=await Promise.all(rows.map(row=>context.api.chatForUser(db,row,1,summaries)));
    assert.deepEqual(batched,old);
    assert.ok(queries<=9,queries);
    assert.equal(batched[0].blocked_by_me,true);
    assert.equal(batched[0].notification_mode,'mentions');
    assert.equal(batched[80].notification_mode,'muted');
    assert.equal(batched[169].notification_mode,'all');
  } finally {sqlite.close();}
});

test('Worker preview validation rejects spoofed types and oversized dimensions',async()=>{
  const context=vm.createContext({File,Uint8Array,DataView});
  vm.runInContext(section('async function validatedPreview(', 'async function uploadAttachment(')+'globalThis.validate=validatedPreview;',context);
  const png=Buffer.alloc(32);Buffer.from([137,80,78,71,13,10,26,10]).copy(png);png.write('IHDR',12);png.writeUInt32BE(96,16);png.writeUInt32BE(54,20);
  assert.equal((await context.validate(new File([png],'preview.svg',{type:'image/svg+xml'}))).contentType,'image/png');
  png.writeUInt32BE(50000,16);
  assert.equal(await context.validate(new File([png],'bomb.png')),null);
  assert.equal(await context.validate(new File(['<svg>'+'.'.repeat(60)],'spoof.webp')),null);
  assert.equal(await context.validate(new File([Buffer.alloc(600000)],'large.webp')),null);
});

test('an unavailable optional preview never fails the original upload or duplicates its message on retry',async()=>{
  const sqlite=new DatabaseSync(':memory:');
  try {
    sqlite.exec(readFileSync(new URL('../app.py',import.meta.url),'utf8').split('SCHEMA = """')[1].split('"""')[0]);
    sqlite.exec(`INSERT INTO users(id,username,display_name,avatar,created_at) VALUES(1,'one','One','','2026-09-07');
      INSERT INTO chats(id,kind,title,avatar,created_at) VALUES(1,'group','Chat','','2026-09-07');
      INSERT INTO chat_members(chat_id,user_id) VALUES(1,1);`);
    const db={prepare(sql){const statement=sqlite.prepare(sql);return {args:[],bind(...args){this.args=args;return this;},
      async run(){const r=statement.run(...this.args);return {meta:{changes:Number(r.changes),last_row_id:Number(r.lastInsertRowid)}};},
      async first(){return statement.get(...this.args)||null;}};}};
    const notifications=[],puts=[],stored=new Map();
    const env={DB:db,FILES:{async put(key,body){
      puts.push(key);if(key.endsWith('.preview-display'))throw new Error('storage temporarily unavailable');
      stored.set(key,new Uint8Array(await new Response(body).arrayBuffer()));
    }}};
    const context=vm.createContext({File,Uint8Array,DataView,crypto,TextEncoder,sniffRasterAttachmentType,
      json:(data,status=200)=>({data,status}),isMember:async()=>true,blockedResponse:async()=>null,
      messageJson:row=>row,respondAsTestCompanion:async()=>null,notifyMembers:async()=>notifications.push('new'),
      repairPendingMessageFanout:async()=>false,
      emitChatEvent:async()=>notifications.push('update')});
    vm.runInContext(section('const messageSql =','const messageJson =')+section('async function validatedPreview(','const { getAttachment, updateAttachmentDimensions } =')+'globalThis.upload=uploadAttachment;',context);
    const png=Buffer.alloc(32);Buffer.from([137,80,78,71,13,10,26,10]).copy(png);png.write('IHDR',12);png.writeUInt32BE(96,16);png.writeUInt32BE(54,20);
    const original=Buffer.from('original file bytes stay unchanged');
    const form=new FormData();form.set('file',new File([original],'photo.png',{type:'image/png'}));
    form.set('client_id','one-upload');form.set('preview',new File([png],'display.png'));form.set('thumbnail',new File([png],'thumb.png'));
    const request={formData:async()=>form};
    const first=await context.upload(request,env,1,{id:1});
    assert.equal(first.status,201);assert.equal(first.data.duplicate,false);
    const attachment=sqlite.prepare('SELECT * FROM attachments').get();
    assert.deepEqual(Buffer.from(stored.get(attachment.storage_key)),original);
    assert.ok(stored.has(`${attachment.storage_key}.preview-thumb`),'one failed variant must not suppress the other');
    const second=await context.upload(request,env,1,{id:1});
    assert.equal(second.status,200);assert.equal(second.data.duplicate,true);
    assert.equal(puts.length,3);assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM messages').get().n,1);
    assert.deepEqual(notifications,['new']);
  } finally {sqlite.close();}
});
