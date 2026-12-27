import assert from 'node:assert/strict';
import test from 'node:test';
import { client, deviceFor, freshDatabase, localD1, seedHistory } from '../scripts/sites-fixture.mjs';

function setup(t, messages = 1) {
  const db = freshDatabase();
  t.after(() => db.close());
  seedHistory(db, 1, messages);
  const env = {DB:localD1(db)};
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
  assert.ok((await (await first('/api/session')).json()).authenticated);
  const push = db.prepare("INSERT INTO push_subscriptions(user_id,device_id,endpoint,p256dh,auth,created_at,last_used_at) VALUES(1,?,?,'demo','demo','2026-12-01','2026-12-01')");
  for (const id of [1,3]) push.run(deviceFor(id), 'https://fixture.invalid/' + id);
  const path = '/api/sessions/' + deviceFor(1);
  assert.equal((await client(env,2)(path, {method:'DELETE'})).status, 404);
  assert.equal((await other(path, {method:'DELETE'})).status, 200);
  assert.deepEqual(db.prepare('SELECT device_id FROM push_subscriptions').all().map(row => row.device_id), [deviceFor(3)]);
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
