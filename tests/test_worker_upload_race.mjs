import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import vm from 'node:vm';
import test from 'node:test';
import {sniffRasterAttachmentType} from '../dist/server/index.js';

const source=readFileSync(new URL('../worker/index.mjs',import.meta.url),'utf8');
const schema=readFileSync(new URL('../app.py',import.meta.url),'utf8').split('SCHEMA = """')[1].split('"""')[0];
for (const sameBytes of [true,false]) test(`concurrent Worker retry preserves published bytes (identical=${sameBytes})`,async()=>{
  const sqlite=new DatabaseSync(':memory:'); sqlite.exec(schema);
  sqlite.exec('CREATE UNIQUE INDEX attachment_retry ON attachments(uploader_id,client_id); CREATE UNIQUE INDEX message_retry ON messages(sender_id,client_id);');
  sqlite.exec(`INSERT INTO users(id,username,display_name,avatar,created_at) VALUES(1,'one','One','','now');
    INSERT INTO chats(id,kind,title,avatar,created_at) VALUES(1,'direct','Chat','','now');
    INSERT INTO chat_members(chat_id,user_id) VALUES(1,1);`);
  const db={prepare(sql){const statement=sqlite.prepare(sql);return {args:[],bind(...args){this.args=args;return this;},
    async first(){return statement.get(...this.args)||null;},async run(){const result=statement.run(...this.args);
      return {meta:{changes:Number(result.changes),last_row_id:Number(result.lastInsertRowid)}};}};}};
  const ctx=vm.createContext({File,crypto,Date,TextEncoder,sniffRasterAttachmentType,json:(data,status=200)=>({data,status}),isMember:async()=>true,
    blockedResponse:async()=>null,respondAsTestCompanion:async()=>null,notifyMembers:async()=>{},emitChatEvent:async()=>{},
    repairPendingMessageFanout:async()=>{},messageJson:r=>r,
    messageSql:where=>'SELECT m.*,a.storage_key,a.original_name FROM messages m LEFT JOIN attachments a ON a.id=m.attachment_id WHERE '+where});
  vm.runInContext(source.slice(source.indexOf('async function uploadAttachment('),source.indexOf('async function getAttachment('))+'globalThis.upload=uploadAttachment;',ctx);
  const objects=new Map();let calls=0,started,release;
  const both=new Promise(r=>{started=r;}),allowed=new Promise(r=>{release=r;});
  const env={DB:db,FILES:{async put(key,stream){const second=++calls===2;const bytes=Buffer.from(await new Response(stream).arrayBuffer());
    if(second){started();await allowed;}else await both;
    const md5=createHash('md5').update(bytes).digest();const object={bytes,checksums:{md5:new Uint8Array(md5).buffer}};objects.set(key,object);return object;},
    async head(key){return objects.get(key);},async delete(keys){for(const key of keys) objects.delete(key);}}};
  const request=(bytes,name)=>{const form=new FormData();form.set('client_id','same-attempt');form.set('file',new File([bytes],name,{type:'application/octet-stream'}));return {formData:async()=>form};};
  try {
    const a=ctx.upload(request('AAAA','first.bin'),env,1,{id:1});
    const b=ctx.upload(request(sameBytes?'AAAA':'BBBB','second.bin'),env,1,{id:1});
    const first=await a;release();const second=await b;
    assert.equal(first.status,201);assert.equal(objects.get(first.data.message.storage_key).bytes.toString(),'AAAA');
    assert.equal(second.status,sameBytes?200:409);
    if(sameBytes) assert.equal(second.data.duplicate,true);else assert.equal(second.data.code,'UPLOAD_RETRY_CONFLICT');
    assert.equal(objects.size,1);assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM attachments').get().n,1);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM attachment_storage_reservations').get().n,1);
  } finally {release();sqlite.close();}
});
