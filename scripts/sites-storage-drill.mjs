// Closed synthetic rehearsal. No arguments, remote adapters or credentials.
// The source is frozen throughout the copy, and the target is never the source.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { client, deviceFor, freshDatabase, localD1, LocalBucket, seedHistory, temporary, uploadFixture } from './sites-fixture.mjs';

const digest = data => createHash('sha256').update(data).digest('hex');
const offlineAge = 48 * 3600 * 1000;

async function snapshot(db, bucket, dir) {
  const file = join(dir, 'database.sqlite');
  await backup(db, file);
  const manifest = {database:digest(readFileSync(file)), objects:[]};
  let cursor;
  do {
    // Force several listing pages even with this small fixture. Never use
    // an object key as a local filesystem path.
    const page = await bucket.list({cursor, limit:2});
    for (const {key} of page.objects) {
      const {body, size, httpMetadata, uploaded} = await bucket.get(key);
      assert.equal(body.length, size);
      writeFileSync(join(dir, 'object-' + manifest.objects.length), body);
      manifest.objects.push({key, size, httpMetadata, uploaded, sha256:digest(body)});
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));
}

function checkObject(bytes, metadata) {
  assert.equal(bytes.length, metadata.size, 'object size changed');
  assert.equal(digest(bytes), metadata.sha256, 'object checksum changed');
}

async function checkReferences(db, bucket) {
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  for (const row of db.prepare(`
    SELECT storage_key,size,content_type FROM attachments
    UNION ALL SELECT storage_key,size,content_type FROM profile_avatars
  `).all()) {
    const object = await bucket.head(row.storage_key);
    assert.ok(object, 'missing referenced object');
    assert.equal(object.size, row.size);
    assert.equal(object.httpMetadata.contentType, row.content_type);
  }
}

async function restore(dir) {
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const source = join(dir, 'database.sqlite'), target = join(dir, 'restored.sqlite');
  assert.equal(digest(readFileSync(source)), manifest.database);
  const frozen = new DatabaseSync(source, {readOnly:true});
  try { await backup(frozen, target); } finally { frozen.close(); }
  const bucket = new LocalBucket();
  for (const [i, item] of manifest.objects.entries()) {
    const bytes = readFileSync(join(dir, 'object-' + i));
    checkObject(bytes, item);
    assert.equal(await bucket.head(item.key), null);
    await bucket.put(item.key, bytes, {httpMetadata:item.httpMetadata, uploaded:new Date(item.uploaded)});
    checkObject((await bucket.get(item.key)).body, item);
  }
  const db = new DatabaseSync(target);
  try { await checkReferences(db, bucket); } catch (error) { db.close(); throw error; }
  return {db, bucket, manifest};
}

// Run only on an idle synthetic copy. A reservation is the evidence of an
// upload attempt. Unknown keys, incomplete albums with an attachments row,
// avatar/feed objects and any new or ambiguous objects must survive.
async function orphanPlan(db, bucket, now) {
  assert.ok(bucket instanceof LocalBucket);
  const cutoff = now - offlineAge;
  const references = db.prepare(`
    SELECT 1 FROM attachments WHERE storage_key = ?
    UNION ALL SELECT 1 FROM profile_avatars WHERE storage_key = ? LIMIT 1
  `);
  const result = [];
  for (const row of db.prepare('SELECT * FROM attachment_storage_reservations ORDER BY storage_key').all()) {
    const key = row.storage_key;
    if (!/^[a-f0-9]{32}(?:\.[a-z0-9]{1,10})?$/.test(key) || !(Date.parse(row.created_at) < cutoff)) continue;
    const family = [key, key + '.preview-thumb', key + '.preview-display'];
    if (family.some(name => references.get(name, name))) continue;
    const metadata = await Promise.all(family.map(name => bucket.head(name)));
    if (metadata.some(item => item && (!item.httpEtag || !(item.uploaded?.getTime() < cutoff)))) continue;
    if (metadata[0] && metadata[0].size !== row.size) continue;
    const objects = metadata.filter(Boolean);
    result.push({row, keys:objects.map(item => item.key), versions:objects.map(item => [item.httpEtag, item.uploaded])});
  }
  return result;
}

async function applyPlan(db, bucket, now, approved) {
  // Require an unchanged plan on the offline copy. There is no atomic
  // transaction spanning D1 and R2, so leave the reservation on any failure.
  assert.deepEqual(await orphanPlan(db, bucket, now), approved, 'inventory changed');
  for (const {row, keys} of approved) {
    if (keys.length) await bucket.delete(keys);
    for (const key of keys) assert.equal(await bucket.head(key), null, 'object still present');
    const removed = db.prepare(`DELETE FROM attachment_storage_reservations
      WHERE storage_key=? AND user_id=? AND size=? AND created_at=?`)
      .run(row.storage_key, row.user_id, row.size, row.created_at);
    assert.equal(removed.changes, 1);
  }
}

export async function runStorageDrill() {
  const dir = mkdtempSync(join(temporary, 'offline-'));
  const db = freshDatabase(), files = new LocalBucket();
  const old = new Date(Date.now() - 2 * offlineAge), now = Date.now();
  const orphan = 'a'.repeat(32) + '.txt', missing = 'b'.repeat(32);
  const recent = 'c'.repeat(32), changed = 'd'.repeat(32), active = 'e'.repeat(32);
  const staged = 'f'.repeat(32), unknown = '0'.repeat(32);
  const avatar = 'profile-avatars/1/fixture.png';
  const data = 'Синтетический файл';
  let path;
  try {
    seedHistory(db);
    const env = {DB:localD1(db), FILES:files};
    const message = await uploadFixture(env, data, 'text/plain', 'Смета.txt', {body:'Файл'});
    path = '/api/attachments/' + message.attachment.id;
    const revoked = await client(env, 1, deviceFor(3))('/api/sessions/' + deviceFor(1), {method:'DELETE'});
    assert.equal(revoked.status, 200);
    db.prepare('UPDATE attachment_storage_reservations SET created_at=?').run(old.toISOString());
    const reserve = db.prepare('INSERT INTO attachment_storage_reservations(storage_key,user_id,size,created_at) VALUES(?,1,?,?)');
    for (const key of [orphan, missing, recent, changed, active, staged]) {
      reserve.run(key, key === changed ? 99 : 4, (key === recent ? new Date(now) : old).toISOString());
    }
    db.prepare(`INSERT INTO attachments(chat_id,uploader_id,storage_key,original_name,content_type,size,kind,created_at)
      VALUES(1,1,?,'staged.txt','text/plain',4,'file',?)`).run(staged,old.toISOString());
    db.prepare('INSERT INTO profile_avatars(user_id,storage_key,content_type,size,updated_at) VALUES(1,?,?,4,?)')
      .run(avatar,'image/png',old.toISOString());
    for (const key of [orphan,orphan + '.preview-display',orphan + '.preview-thumb',recent,changed,active,
      staged,unknown,avatar,'feeds/memes/fixture']) {
      await files.put(key, 'data', {uploaded:old, httpMetadata:{contentType:key === avatar ? 'image/png' : 'text/plain'}});
    }
    await files.put(active + '.preview-thumb', 'data');
    await snapshot(db, files, dir);
  } finally { db.close(); }

  const restored = await restore(dir);
  const {db:copy, bucket, manifest} = restored;
  try {
    const item = manifest.objects[0];
    const bytes = readFileSync(join(dir, 'object-0'));
    assert.throws(() => checkObject(bytes.subarray(1), item), /size changed/);
    bytes[0] ^= 1;
    assert.throws(() => checkObject(bytes, item), /checksum changed/);
    await assert.rejects(checkReferences(copy, new LocalBucket()), /missing referenced/);
    const env = {DB:localD1(copy), FILES:bucket};
    const peer = client(env, 2);
    assert.equal((await client(env,1)(path)).status, 401);
    assert.equal(await (await peer(path)).text(), data);
    assert.equal((await (await peer('/api/search?q=смета&kind=files')).json()).results.length, 1);

    let plan = await orphanPlan(copy, bucket, now);
    assert.deepEqual(plan.map(entry => entry.row.storage_key), [orphan, missing]);
    assert.deepEqual(plan.map(entry => entry.keys.length), [3, 0]);
    assert.ok(await bucket.head(orphan));
    // A changed object of the same size invalidates approval, even if the
    // replacement is also older than the grace interval.
    await bucket.put(orphan, 'edit', {uploaded:old});
    await assert.rejects(applyPlan(copy, bucket, now, plan), /inventory changed/);
    plan = await orphanPlan(copy, bucket, now);
    const erase = bucket.delete.bind(bucket);
    bucket.delete = async keys => { await erase(keys[0]); throw new Error('simulated interruption'); };
    await assert.rejects(applyPlan(copy, bucket, now, plan), /simulated interruption/);
    assert.ok(copy.prepare('SELECT 1 FROM attachment_storage_reservations WHERE storage_key=?').get(orphan));
    bucket.delete = erase;
    await assert.rejects(applyPlan(copy, bucket, now, plan), /inventory changed/);
    await applyPlan(copy, bucket, now, await orphanPlan(copy, bucket, now));
    assert.deepEqual(await orphanPlan(copy, bucket, now), []);
    await checkReferences(copy, bucket);
    assert.equal(await (await peer(path)).text(), data);
    const removed = new Set(plan.flatMap(entry => entry.keys));
    for (const object of manifest.objects) {
      const saved = await bucket.get(object.key);
      if (removed.has(object.key)) assert.equal(saved, null);
      else checkObject(saved.body, object);
    }
    return {restored:manifest.objects.length, removed:removed.size, released:plan.length};
  } finally { copy.close(); }
}

if (import.meta.main) console.log(JSON.stringify(await runStorageDrill()));
