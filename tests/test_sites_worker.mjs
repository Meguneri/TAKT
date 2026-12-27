import assert from 'node:assert/strict';
import test from 'node:test';
import { client, deviceFor, freshDatabase, localD1, LocalBucket, seedHistory, uploadFixture, worker } from '../scripts/sites-fixture.mjs';

function setup(t, messages = 1) {
  const db = freshDatabase();
  t.after(() => db.close());
  seedHistory(db, 1, messages);
  const env = {DB:localD1(db), FILES:new LocalBucket()};
  return {db, env, first:client(env, 1), other:client(env, 1, deviceFor(3))};
}

test('site search batches personalized titles, normalizes Unicode and hides revoked history', async t => {
  const {db, env, first} = setup(t, 65);
  const url = '/api/search?q=ОТЧЕТ&chat_id=1&sender=@DEMO2';
  const firstPage = await (await first(url)).json();
  assert.equal(firstPage.results.length, 30);
  assert.ok(firstPage.results.every(item => item.chat_title === 'Участник 2'));
  assert.ok(env.DB.queries <= 12, 'Queries per page ' + env.DB.queries);
  assert.equal(firstPage.next_before, 36);
  const second = await (await first(url + '&before=' + firstPage.next_before)).json();
  assert.deepEqual(second.results.map(item => item.id), Array.from({length:30}, (_, i) => 35 - i));
  for (const bad of ['chat_id=1.0', 'before=2e0', 'kind=', 'before=9007199254740992']) {
    assert.equal((await first('/api/search?q=договор&' + bad)).status, 400);
  }
  db.exec("UPDATE chat_members SET removed_at='2026-12-27' WHERE user_id=1");
  assert.equal((await first(url)).status, 404);
  assert.deepEqual((await (await first('/api/search?q=договор')).json()).results, []);
});

test('app session revocation is permanent for that device and drops only its push registration', async t => {
  const {db, env, first, other} = setup(t);
  const unauthenticated = await worker.fetch(new Request('https://fixture.invalid/api/search?q=1', {
    headers:{'x-takt-device-id':deviceFor(1)},
  }), env);
  assert.equal(unauthenticated.status, 401);
  assert.ok((await (await first('/api/session')).json()).authenticated);
  const push = db.prepare("INSERT INTO push_subscriptions(user_id,device_id,endpoint,p256dh,auth,created_at,last_used_at) VALUES(1,?,?,'demo','demo','2026-12-01','2026-12-01')");
  const native = db.prepare(`INSERT INTO native_push_subscriptions(user_id,device_id,platform,token,refresh_secret_hash,created_at,last_used_at)
    VALUES(1,?,'android',?,'synthetic','now','now')`);
  const registered = db.prepare(`INSERT INTO e2ee_devices(device_id,user_id,identity_key,credential,cipher_suite,status,approval_challenge,created_at)
    VALUES(?,1,'fixture','fixture','fixture','active','fixture','now')`);
  const packages = db.prepare(`INSERT INTO mls_key_packages(reference,user_id,device_id,cipher_suite,key_package,created_at,expires_at,claimed_at)
    VALUES(?,1,?,'fixture','fixture','now','later',?)`);
  for (const id of [1,3]) {
    push.run(deviceFor(id), 'https://fixture.invalid/' + id);
    native.run(deviceFor(id), 'fixture-' + id);
    registered.run(deviceFor(id));
    for (const claimed of [false,true]) packages.run(id + '-' + claimed, deviceFor(id), claimed ? 'now' : null);
  }
  const path = '/api/sessions/' + deviceFor(1);
  assert.equal((await client(env,2)(path, {method:'DELETE'})).status, 404);
  assert.equal((await other(path, {method:'DELETE'})).status, 200);
  assert.deepEqual(db.prepare('SELECT device_id FROM push_subscriptions').all().map(row => row.device_id), [deviceFor(3)]);
  assert.deepEqual(db.prepare('SELECT device_id FROM native_push_subscriptions').all().map(row => row.device_id), [deviceFor(3)]);
  assert.deepEqual(db.prepare('SELECT status FROM e2ee_devices ORDER BY device_id').all().map(row => row.status), ['revoked','active']);
  assert.deepEqual(db.prepare('SELECT reference FROM mls_key_packages ORDER BY reference').all().map(row => row.reference),
    ['1-true','3-false','3-true']);
  assert.ok((await (await first('/api/session')).json()).session_revoked);
  for (const [url, method] of [['/api/search?q=1','GET'], ['/api/sessions/renew','POST']]) {
    const response = await first(url, {method});
    assert.equal(response.status, 401);
    assert.equal((await response.json()).code, 'SESSION_REVOKED');
  }
  assert.ok((await (await other('/api/session')).json()).authenticated);
});

test('touching the same device ID for a different user cannot overwrite its session', async t => {
  const {db, env, first} = setup(t);
  await first('/api/session', {headers:{'x-takt-device-label':'Known device'}});
  const row = () => db.prepare('SELECT * FROM app_sessions WHERE id=?').get(deviceFor(1));
  const saved = row();
  const displaced = await client(env,2,deviceFor(1))('/api/session');
  assert.equal((await displaced.json()).authenticated, false);
  assert.deepEqual(row(), saved);
});

test('failed revocation rolls the session marker back with subscription changes', async t => {
  const {db, first, other} = setup(t);
  assert.equal((await first('/api/session')).status, 200);
  db.prepare("INSERT INTO push_subscriptions(user_id,device_id,endpoint,p256dh,auth,created_at,last_used_at) VALUES(1,?,'https://fixture.invalid/demo','demo','demo','2026-12-01','2026-12-01')").run(deviceFor(1));
  db.exec("CREATE TRIGGER fail_delete BEFORE DELETE ON push_subscriptions BEGIN SELECT RAISE(ABORT, 'fixture failure'); END;");
  const log = t.mock.method(console, 'error', () => {});
  const path = '/api/sessions/' + deviceFor(1);
  assert.equal((await other(path, {method:'DELETE'})).status, 500);
  log.mock.restore();
  assert.equal(db.prepare('SELECT revoked_at FROM app_sessions WHERE id=?').get(deviceFor(1)).revoked_at, null);
  assert.equal(db.prepare('SELECT count(*) n FROM push_subscriptions').get().n, 1);
  db.exec('DROP TRIGGER fail_delete');
  assert.equal((await other(path, {method:'DELETE'})).status, 200);
  assert.equal((await first('/api/search?q=1')).status, 401);
});

async function revokeDuringPoll(t, withMessage) {
  const {db, env, first, other} = setup(t);
  await first('/api/session');
  if (withMessage) db.exec("INSERT INTO realtime_events(user_id,chat_id,kind,payload,created_at) VALUES(1,1,'message',json_object('message_id',1),'now')");
  const prepare = env.DB.prepare;
  let revoked = false;
  env.DB.prepare = sql => {
    const stmt = prepare(sql);
    if (revoked || !sql.includes('FROM realtime_events e')) return stmt;
    return { bind: (...args) => ({ async all() {
      const page = await stmt.bind(...args).all();
      assert.equal(page.results.length, withMessage ? 1 : 0);
      const result = await other('/api/sessions/' + deviceFor(1), {method:'DELETE'});
      assert.equal(result.status, 200);
      revoked = true;
      return page;
    } }) };
  };
  const response = await first('/api/events?after=0&wait=10');
  assert.ok(revoked);
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, 'SESSION_REVOKED');
  assert.equal(db.prepare('SELECT delivered_at FROM messages WHERE id=1').get().delivered_at, null);
  assert.equal(db.prepare('SELECT count(*) n FROM realtime_poll_leases').get().n, 0);
  assert.equal(db.prepare("SELECT count(*) n FROM realtime_events WHERE kind='delivery'").get().n, 0);
}

test('a device revoked while a poll is open gets no event payload or delivery receipt', t => revokeDuringPoll(t, true));
test('an empty event stream cannot hide revocation during a long poll', t => revokeDuringPoll(t, false));

test('valid device and per-user high-water mark share one indexed lookup, including empty streams', async t => {
  const {db, env, first} = setup(t, 0);
  const prepare = env.DB.prepare;
  const lookups = [];
  env.DB.prepare = sql => {
    if (sql.includes('MAX(id)') && sql.includes('realtime_events')) lookups.push(sql);
    return prepare(sql);
  };
  const poll = async after => (await first('/api/events?wait=0&after=' + after)).json();
  assert.deepEqual(await poll(0), {events:[],cursor:0,latest_cursor:0,connected:true});
  assert.equal(lookups.length, 1);
  const plan = db.prepare('EXPLAIN QUERY PLAN ' + lookups[0]).all(deviceFor(1), 1);
  assert.ok(plan.some(row => row.detail.includes('idx_realtime_events_user_cursor')));
  assert.ok(plan.some(row => row.detail.includes('SEARCH s USING INDEX')));
  const insert = db.prepare("INSERT INTO realtime_events(user_id,chat_id,kind,created_at) VALUES(?,1,'chat','now')");
  for (let i = 0; i < 101; i++) insert.run(1);
  insert.run(2);
  const page = await poll(0);
  assert.equal(page.events.length, 100);
  assert.equal(page.cursor, 100);
  assert.equal(page.latest_cursor, 101);
  const tail = await poll(page.cursor);
  assert.deepEqual(tail.events.map(event => event.id), [101]);
  assert.equal(tail.cursor, 101);
  assert.equal(tail.latest_cursor, 101);
  assert.deepEqual(await poll(101), {events:[],cursor:101,latest_cursor:101,connected:true});
  assert.equal(lookups.length, 4);
});

test('site search covers scan continuation, mixed scripts, link boundaries and attachment names', async t => {
  const {db, env, first} = setup(t, 501);
  db.exec("UPDATE users SET display_name='Straße ΟΣ' WHERE id=2");
  db.exec("UPDATE messages SET body='😀 Книга Ｆ１ https://fixture.invalid/путь' WHERE id=1");
  const search = async query => (await first('/api/search?' + query)).json();
  const page = await search('q=книга F1&sender=STRASSE');
  assert.deepEqual(page.results, []);
  assert.equal(page.next_before, 2);
  const next = await search('q=книга F1&sender=STRASSE&before=' + page.next_before);
  assert.deepEqual(next.results.map(row => row.id), [1]);
  assert.equal(next.next_before, null);
  const links = await search('q=😀&sender=οσ&kind=links&from=2026-10-14T12:00:00.000Z&until=2026-10-15T00:00:00.000Z');
  assert.deepEqual(links.results.map(row => row.id), [1]);
  assert.deepEqual((await search('q=😀&until=2026-10-14T12:00:00.000Z')).results, []);
  const uploaded = await uploadFixture(env, 'document', 'text/plain', 'Смета.txt', {body:'Обсуждение'});
  assert.deepEqual((await search('q=смета&kind=files')).results.map(row => row.id), [uploaded.id]);
  assert.deepEqual((await search('q=смета&kind=media')).results, []);
  db.exec("UPDATE chat_members SET trashed_at='now' WHERE user_id=1");
  assert.deepEqual((await search('q=смета')).results, []);
});

test('a membership change between the scan and title lookup hides the selected messages', async t => {
  const {db, env, first} = setup(t);
  const prepare = env.DB.prepare;
  let revoked = false;
  env.DB.prepare = sql => {
    if (sql.includes('SELECT c.* FROM chats c JOIN chat_members cm')) {
      db.exec("UPDATE chat_members SET removed_at='now' WHERE user_id=1");
      revoked = true;
    }
    return prepare(sql);
  };
  const response = await first('/api/search?q=договор');
  assert.equal(response.status, 200);
  assert.ok(revoked);
  assert.deepEqual((await response.json()).results, []);
});

test('Sites original video supports bounded, suffix and open ranges without claiming a transcoder', async t => {
  const {db, env} = setup(t);
  const original = '0123456789';
  const file = await uploadFixture(env, original, 'video/mp4', 'demo.mp4', {width:'160',height:'96'});
  const path = '/api/attachments/' + file.attachment.id;
  const api = client(env, 2);
  const read = range => api(path, {headers:{range}});
  assert.deepEqual((await (await api(path + '?playback_options=1')).json()).qualities, [{id:'original',width:160,height:96}]);
  for (const mode of ['1','compat','full']) {
    const status = await api(path + '?playback=' + mode + '&playback_status=1');
    assert.equal((await status.json()).state, 'unavailable');
    assert.equal((await api(path + '?playback=' + mode)).status, 415);
  }
  const download = await api(path + '?download=1&playback=compat');
  assert.equal(await download.text(), original);
  assert.match(download.headers.get('content-disposition'), /^attachment/);
  const get = t.mock.method(env.FILES, 'get');
  const head = await api(path, {method:'HEAD',headers:{range:'bytes=3-5'}});
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), '10');
  assert.equal(await head.text(), '');
  for (const range of ['bytes=0-1,4-5','bytes=10-','bytes=3-1','bytes=-0','bytes=-','bytes=x-','items=0-','bytes=-9007199254740992']) {
    const response = await read(range);
    assert.equal(response.status, 416);
    assert.equal(response.headers.get('content-range'), 'bytes */10');
  }
  assert.equal(get.mock.callCount(), 0);
  for (const [range,start,end] of [['3-5',3,5],['7-',7,9],['0-0',0,0],['8-999',8,9],['-2',8,9],['-20',0,9]]) {
    const response = await read('bytes=' + range);
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('content-type'), 'video/mp4');
    assert.equal(response.headers.get('accept-ranges'), 'bytes');
    assert.equal(response.headers.get('content-range'), 'bytes ' + start + '-' + end + '/10');
    assert.equal(response.headers.get('content-length'), String(end + 1 - start));
    assert.equal(await response.text(), original.slice(start, end + 1));
  }
  get.mock.mockImplementationOnce(async () => { throw new Error('Storage offline'); });
  assert.equal((await read('bytes=0-2')).status, 503);
  get.mock.mockImplementationOnce(async () => ({size:10, range:{offset:4,length:3}}));
  assert.equal((await read('bytes=0-2')).status, 503);
  get.mock.mockImplementationOnce(async () => null);
  assert.equal((await read('bytes=0-2')).status, 404);
  const calls = get.mock.callCount();
  db.exec("UPDATE chat_members SET removed_at='now' WHERE user_id=2");
  assert.equal((await read('bytes=0-2')).status, 404);
  assert.equal(get.mock.callCount(), calls);
});

test('closed Sites backup and cleanup drill handles a partial deletion and preserves unrelated objects', async () => {
  const { runStorageDrill } = await import('../scripts/sites-storage-drill.mjs');
  assert.deepEqual(await runStorageDrill(), {restored:12, removed:3, released:2});
});

test('Worker revalidates private originals and previews after a visibility check and honors If-Range', async t => {
  const {db, env} = setup(t);
  const message = await uploadFixture(env, '0123456789', 'video/mp4', 'sample.mp4');
  const path = message.attachment.url;
  const key = db.prepare('SELECT storage_key FROM attachments WHERE id=?').get(message.attachment.id).storage_key;
  await env.FILES.put(key + '.preview-thumb', 'thumb', {httpMetadata:{contentType:'image/webp'}});
  const api = client(env, 2);
  const original = await api(path), preview = await api(path + '?preview=thumb');
  for (const response of [original, preview]) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'private, no-cache, max-age=0, must-revalidate');
    assert.equal(response.headers.get('vary'), 'Cookie');
    assert.ok(response.headers.has('etag'));
  }
  assert.notEqual(original.headers.get('etag'), preview.headers.get('etag'));
  const get = t.mock.method(env.FILES, 'get');
  const revalidate = async expected => {
    for (const [url,stored] of [[path, original],[path + '?preview=thumb',preview]]) {
      const tag = stored.headers.get('etag');
      const response = await api(url, {headers:{'if-none-match':'"different", W/' + tag}});
      assert.equal(response.status, expected);
      if (expected === 304) {
        assert.equal(response.headers.get('etag'), tag);
        assert.equal(response.headers.get('cache-control'), stored.headers.get('cache-control'));
        assert.equal(await response.text(), '');
      } else assert.equal(response.headers.has('etag'), false);
    }
  };
  await revalidate(304);
  assert.equal(get.mock.callCount(), 0);
  const matching = await api(path, {headers:{range:'bytes=2-3','if-range':original.headers.get('etag')}});
  assert.equal(matching.status, 206);
  assert.equal(await matching.text(), '23');
  const changed = await api(path, {headers:{range:'bytes=2-3','if-range':'"different"'}});
  assert.equal(changed.status, 200);
  assert.equal(await changed.text(), '0123456789');
  db.exec("UPDATE chat_members SET removed_at='now' WHERE user_id=2");
  const head = t.mock.method(env.FILES, 'head');
  await revalidate(404);
  assert.equal(head.mock.callCount(), 0);
  assert.equal(get.mock.callCount(), 2);
});

test('a delayed web push refresh cannot recreate a subscription after device revocation', async t => {
  const {db,env,first,other} = setup(t);
  const subscription = {
    endpoint:'https://fcm.googleapis.com/push/synthetic-never-sent',
    keys:{p256dh:'dummy',auth:'dummy'},
  };
  const refresh = () => first('/api/push/subscription', {method:'PUT', body:JSON.stringify(subscription)});
  assert.equal((await refresh()).status, 200);
  const prepare = env.DB.prepare;
  let revoked = false;
  env.DB.prepare = sql => {
    const statement = prepare(sql);
    if (!sql.includes('INSERT INTO push_subscriptions')) return statement;
    return {bind: (...args) => ({async run() {
      const response = await other('/api/sessions/' + deviceFor(1), {method:'DELETE'});
      assert.equal(response.status, 200);
      revoked = true;
      return statement.bind(...args).run();
    }})};
  };
  const response = await refresh();
  assert.ok(revoked);
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, 'SESSION_REVOKED');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM push_subscriptions').get().n, 0);
});

test('removing a group member advances their cursor even when their queued events have the highest ids', async t => {
  const {db, env, first} = setup(t);
  db.exec("UPDATE chats SET kind='group'; UPDATE chat_members SET role='admin' WHERE user_id=1");
  const insert = db.prepare("INSERT INTO realtime_events(user_id,chat_id,kind,payload,created_at) VALUES(?,1,'chat',?,'now')");
  insert.run(1, '{}');
  for (let index = 0; index < 5; index++) insert.run(2, JSON.stringify({body:'old group data'}));
  const other = client(env, 2);
  const before = await (await other('/api/events?after=0&wait=0')).json();
  assert.equal(before.events.length, 5);
  assert.equal(before.cursor, 6);
  const remove = await first('/api/chats/1/members/2', {method:'DELETE'});
  assert.equal(remove.status, 200);
  const after = await (await other('/api/events?after=' + before.cursor + '&wait=0')).json();
  assert.equal(after.events.length, 1);
  assert.ok(after.cursor > before.cursor);
  assert.equal(after.latest_cursor, after.cursor);
  assert.deepEqual(after.events[0].payload, {action:'access-revoked'});
  const retained = db.prepare('SELECT user_id,payload FROM realtime_events ORDER BY id').all();
  assert.deepEqual(retained.map(row => row.user_id), [1,2]);
  assert.equal(JSON.stringify(retained).includes('old group data'), false);
});
