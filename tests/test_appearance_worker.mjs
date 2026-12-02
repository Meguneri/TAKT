import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import test from 'node:test';
import vm from 'node:vm';

const source=readFileSync(new URL('../worker/index.mjs',import.meta.url),'utf8');
const schema=readFileSync(new URL('../app.py',import.meta.url),'utf8').split('SCHEMA = """')[1].split('"""')[0];
const fixture=()=>{
  const sqlite=new DatabaseSync(':memory:');sqlite.exec(schema);
  sqlite.exec("INSERT INTO users(id,username,display_name,avatar,created_at) VALUES(1,'one','One','','now');");
  let beforeBatch=()=>{};
  const db={prepare(sql){return {args:[],bind(...args){this.args=args;return this;},
    async first(){return sqlite.prepare(sql).get(...this.args)||null;},
    async run(){const result=sqlite.prepare(sql).run(...this.args);return {meta:{changes:Number(result.changes)}};}};},
    async batch(statements){beforeBatch();beforeBatch=()=>{};sqlite.exec('BEGIN IMMEDIATE');
      try{const result=[];for(const statement of statements)result.push(await statement.run());sqlite.exec('COMMIT');return result;}
      catch(error){sqlite.exec('ROLLBACK');throw error;}}
  };
  const context=vm.createContext({Date,json:(data,status=200)=>({data,status}),eventPayload:JSON.stringify});
  vm.runInContext(source.slice(source.indexOf('const APPEARANCE_THEMES ='),source.indexOf('\n',source.indexOf('const MESSAGE_COLORS =')))
    +source.slice(source.indexOf('async function appearanceForUser('),source.indexOf('async function updateNotificationSettings('))
    +'globalThis.update=updateAppearance;',context);
  return {sqlite,close:()=>sqlite.close(),events:()=>sqlite.prepare('SELECT payload FROM realtime_events').all().map(row=>JSON.parse(row.payload)),
    current:()=>sqlite.prepare('SELECT theme,message_color,updated_at FROM user_appearance_settings WHERE user_id=1').get(),
    write:async value=>JSON.parse(JSON.stringify(await context.update({json:async()=>value},db,{id:1}))),race:callback=>{beforeBatch=callback;}};
};

test('Worker rejects a delayed appearance retry without publishing an event',async()=>{
  const f=fixture();try{
    const old=(await f.write({theme:'cosmos',message_color:'violet',expected_updated_at:null})).data.appearance;
    const latest=(await f.write({theme:'kda-firestar',message_color:'raspberry',expected_updated_at:old.updated_at})).data.appearance;
    const response=await f.write({...old,expected_updated_at:old.updated_at});
    assert.equal(response.status,409);assert.equal(response.data.code,'APPEARANCE_CONFLICT');
    assert.deepEqual({...f.current()},latest);assert.deepEqual(response.data.appearance,latest);
    assert.equal(f.events().length,2);assert.deepEqual(f.events()[1].appearance,latest);
  }finally{f.close();}
});

test('Worker updates only the selected field and retains legacy first-write initialization',async()=>{
  const f=fixture();try{
    const first=(await f.write({theme:'kda-firestar',message_color:'raspberry'})).data.appearance;
    const response=await f.write({theme:'cosmos',message_color:'rose',fields:['message_color'],expected_updated_at:first.updated_at});
    assert.equal(response.status,200);assert.equal(f.current().theme,'kda-firestar');assert.equal(f.current().message_color,'rose');
    assert.ok(Date.parse(response.data.appearance.updated_at)>Date.parse(first.updated_at));
    assert.equal((await f.write({theme:'light',message_color:'blue'})).status,409);
    assert.equal(f.current().theme,'kda-firestar');
    assert.equal((await f.write({theme:'light',message_color:'blue',expected_updated_at:response.data.appearance.updated_at})).status,200);
    assert.equal(f.current().theme,'light');assert.equal(f.events().length,3);
  }finally{f.close();}
});

test('Worker blocks old unversioned cosmos/violet background writes without publishing events',async()=>{
  const f=fixture();try{
    const old=(await f.write({theme:'cosmos',message_color:'violet'})).data.appearance;
    const chosen=(await f.write({theme:'kda-firestar',message_color:'rose',expected_updated_at:old.updated_at})).data.appearance;
    for(const extra of [{},{fields:['theme']},{fields:['message_color']},{expected_updated_at:null}]) {
      const response=await f.write({theme:'cosmos',message_color:'violet',...extra});
      assert.equal(response.status,409);assert.equal(response.data.code,'APPEARANCE_CONFLICT');
      assert.deepEqual(response.data.appearance,chosen);assert.deepEqual({...f.current()},chosen);
    }
    assert.equal(f.events().length,2);
  }finally{f.close();}
});

test('Worker accepts identical legacy retries without a new revision or event',async()=>{
  const f=fixture();try{
    const chosen=(await f.write({theme:'kda-firestar',message_color:'rose'})).data.appearance;
    for(const payload of [{theme:'kda-firestar',message_color:'rose'},
      {theme:'cosmos',message_color:'rose',fields:['message_color']}]) {
      const response=await f.write(payload);assert.equal(response.status,200);
      assert.deepEqual(response.data.appearance,chosen);
    }
    assert.equal(f.events().length,1);
  }finally{f.close();}
});

test('Worker legacy initialization cannot race past a modern first choice',async()=>{
  const f=fixture();try{
    const chosen={theme:'kda-firestar',message_color:'rose',updated_at:'2099-01-01T00:00:00.000Z'};
    f.race(()=>f.sqlite.prepare('INSERT INTO user_appearance_settings(user_id,theme,message_color,updated_at) VALUES(1,?,?,?)')
      .run(chosen.theme,chosen.message_color,chosen.updated_at));
    const response=await f.write({theme:'cosmos',message_color:'violet'});
    assert.equal(response.status,409);assert.deepEqual(response.data.appearance,chosen);
    assert.deepEqual({...f.current()},chosen);assert.equal(f.events().length,0);
  }finally{f.close();}
});

test('Worker compares appearance again atomically if another device writes after the read',async()=>{
  const f=fixture();try{
    const old=(await f.write({theme:'cosmos',message_color:'violet'})).data.appearance;
    const latest={theme:'kda-firestar',message_color:'raspberry',updated_at:'2099-01-01T00:00:00.000Z'};
    f.race(()=>{f.sqlite.prepare('UPDATE user_appearance_settings SET theme=?,message_color=?,updated_at=? WHERE user_id=1')
      .run(latest.theme,latest.message_color,latest.updated_at);});
    const response=await f.write({...old,expected_updated_at:old.updated_at});
    assert.equal(response.status,409);assert.deepEqual({...response.data.appearance},latest);
    assert.deepEqual({...f.current()},latest);assert.equal(f.events().length,1,'Rejected write cannot emit a stale appearance');
  }finally{f.close();}
});

test('Worker rejects invalid field masks without changing account preferences',async()=>{
  const f=fixture();try{
    for(const fields of [[],null,'theme',['unknown']]){
      assert.equal((await f.write({theme:'kda-firestar',message_color:'rose',fields})).status,400);
    }
    assert.equal(f.current(),undefined);assert.equal(f.events().length,0);
  }finally{f.close();}
});

test('Aestryon only serves approved safe artwork of the requested orientation', async () => {
  const cdn = 'https://w.wallhaven.cc/';
  const valid = {source: 'wallhaven', rating: 'g', width: 750, height: 1000, image: cdn + 'portrait.jpg', original: cdn + 'full.png'};
  const requests = [];
  const jpeg = Uint8Array.of(255, 216, 255, 1);
  const context = vm.createContext({
    URL, AbortSignal, TextDecoder, btoa,
    json: (data, status = 200) => ({data, status}),
    async fetch(url, options) {
      requests.push(url);
      assert.equal(options.redirect, 'error');
      if (requests.length === 1) return Response.json({nsfw: false, items: [
        {...valid, rating: 's', image: cdn + 'suggestive.jpg'},
        {...valid, nsfw: true, image: cdn + 'explicit.jpg'},
        {...valid, image: 'https://elsewhere.test/avatar.jpg'},
        {...valid, width: 1920, height: 1080, image: cdn + 'wide.jpg'},
        valid,
      ]});
      return new Response(jpeg, {headers: {'content-type': 'image/jpeg'}});
    },
  });
  const start = source.indexOf('const aestryonSources =');
  vm.runInContext(source.slice(start, source.indexOf('async function spotifyLinkPreview', start)) +
    '\nglobalThis.wallpaper = aestryonWallpaper;', context);
  assert.equal((await context.wallpaper('other')).status, 400);
  const result = await context.wallpaper('mobile');
  assert.equal(result.status, 200);
  assert.equal(result.data.original, valid.original);
  assert.deepEqual(Buffer.from(result.data.image, 'base64'), Buffer.from(jpeg));
  await context.wallpaper('mobile');
  assert.deepEqual(requests, ['https://aestryon.com/api/discovery-feed?nsfw=false&limit=48', valid.original]);
});
