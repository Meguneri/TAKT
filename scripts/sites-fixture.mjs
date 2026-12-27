// Local Worker contract tests. No service credentials, platform storage, or network.
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

const root = new URL('../', import.meta.url);
const source = name => readFileSync(new URL(name, root), 'utf8');
export const temporary = mkdtempSync(join(tmpdir(), 'takt-sites-'));
const entry = join(temporary, 'worker.mjs');
const formatting = source('static/js/text-formatting.js');
const parser = formatting.slice(formatting.indexOf('  const marks ='), formatting.indexOf('  const render ='));
// Reuse the Worker routes and formatter. Omit the large, unrelated static assets.
const moduleText = source('worker/index.mjs')
  .replace(/from '\.\/([a-z-]+\.mjs)'/g, (_, path) => 'from ' + JSON.stringify(new URL('worker/' + path, root).href))
  .replace('__FORMATTED_MESSAGE_PLAIN__', () => '(() => {' + parser + '\nreturn value => plain(parse(value));})()')
  .replace('__HOTS_CATALOG_JSON__', '{"heroes":[],"emotions":[]}')
  .replace('__TAKT_EMOJI_CATALOG_JSON__', '[]').replace('__UNICODE_EMOJIS_JSON__', '[]')
  .replace(/__[A-Z0-9_]+_JSON__/g, '{}');
writeFileSync(entry, "const fetch = () => { throw new Error('Unexpected external request'); };\n" + moduleText);
export const worker = (await import(pathToFileURL(entry))).default;

export function freshDatabase() {
  const db = new DatabaseSync(':memory:');
  for (const name of readdirSync(new URL('drizzle/', root)).filter(name => /^\d+.*\.sql$/.test(name)).sort()) {
    db.exec(source('drizzle/' + name));
  }
  db.exec('PRAGMA foreign_keys=ON');
  return db;
}

export function localD1(db) {
  const statements = new Map();
  const binding = {
    queries: 0,
    prepare(sql) {
      if (!statements.has(sql)) statements.set(sql, db.prepare(sql));
      const statement = statements.get(sql);
      const bound = (args = []) => ({
        bind(...values) {
          if (values.length > 100) throw new Error('D1 bound parameter limit exceeded');
          return bound(values);
        },
        execute() {
          binding.queries++;
          if (statement.columns().length) return {results:statement.all(...args), success:true, meta:{}};
          const run = statement.run(...args);
          return {results:[], success:true, meta:{changes:run.changes, last_row_id:run.lastInsertRowid}};
        },
        async run() { return this.execute(); },
        async all() { return this.execute(); },
        async first(key) {
          binding.queries++;
          const row = statement.get(...args);
          return key ? row?.[key] ?? null : row ?? null;
        },
      });
      return bound();
    },
    async batch(items) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const rows = items.map(item => item.execute());
        db.exec('COMMIT');
        return rows;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return binding;
}

export const deviceFor = id => 'synthetic-browser-' + id;
export const identityFor = id => 'fixture-user-' + id;
export function client(env, id, device = deviceFor(id)) {
  return async (path, options = {}) => {
    if (!path.startsWith('/api/')) throw new Error('Local API routes only');
    const headers = new Headers(options.headers);
    headers.set('oai-authenticated-user-id', identityFor(id));
    if (device) headers.set('x-takt-device-id', device);
    if (typeof options.body === 'string') headers.set('content-type', 'application/json');
    const request = new Request('https://fixture.invalid' + path, {...options, headers});
    return worker.fetch(request, env);
  };
}

export function seedHistory(db, clients = 1, messages = 1) {
  const stamp = '2026-10-14T12:00:00.000Z';
  const user = db.prepare('INSERT INTO users(id,username,display_name,avatar,platform_user_id,created_at) VALUES(?,?,?,\'\',?,?)');
  const chat = db.prepare("INSERT INTO chats(id,kind,title,avatar,created_at) VALUES(?,'direct','Demo','',?)");
  const member = db.prepare('INSERT INTO chat_members(user_id,chat_id) VALUES(?,?)');
  const message = db.prepare('INSERT INTO messages(chat_id,sender_id,body,created_at) VALUES(?,?,?,?)');
  db.exec('BEGIN IMMEDIATE');
  for (let i = 1; i <= clients; i++) {
    chat.run(i, stamp);
    for (const id of [2*i-1, 2*i]) {
      user.run(id, 'demo' + id, 'Участник ' + id, identityFor(id), stamp);
      member.run(id, i);
    }
    for (let j = 0; j < messages; j++) message.run(i, 2*i, 'Отчёт и договор ' + j, stamp);
  }
  db.exec('COMMIT');
}

// In-memory subset of R2 used by the upload, playback and recovery exercises.
// No network endpoint or path on the local filesystem is accepted as a key.
export class LocalBucket {
  #objects = new Map();
  async put(key, body, {httpMetadata = {}, uploaded = new Date()} = {}) {
    const bytes = new Uint8Array(await new Response(body).arrayBuffer());
    const httpEtag = '"' + createHash('sha256').update(bytes).digest('hex') + '"';
    this.#objects.set(key, {bytes, metadata:{key, size:bytes.length, httpMetadata, uploaded, httpEtag}});
    return this.head(key);
  }
  async head(key) { return structuredClone(this.#objects.get(key)?.metadata || null); }
  async get(key, {range} = {}) {
    const stored = this.#objects.get(key);
    if (!stored) return null;
    const {bytes, metadata} = stored;
    const body = range ? bytes.slice(range.offset, range.offset + range.length) : bytes.slice();
    return {...structuredClone(metadata), body, range:range && {offset:range.offset, length:body.length}};
  }
  async list({cursor = '', limit = 1000} = {}) {
    const keys = [...this.#objects.keys()].sort().filter(key => key > cursor);
    const objects = await Promise.all(keys.slice(0, limit).map(key => this.head(key)));
    return {objects, truncated:keys.length > limit, cursor:objects.at(-1)?.key};
  }
  async delete(keys) {
    for (const key of Array.isArray(keys) ? keys : [keys]) this.#objects.delete(key);
  }
}

export async function uploadFixture(env, bytes, type, name, fields = {}) {
  const form = new FormData();
  form.set('file', new File([bytes], name, {type}));
  form.set('client_id', crypto.randomUUID());
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  const response = await client(env, 1)('/api/chats/1/attachments', {method:'POST', body:form});
  const result = await response.json();
  if (!response.ok || !result.message?.attachment?.id) {
    throw new Error('Synthetic upload failed ' + response.status + ' ' + result.error);
  }
  return result.message;
}
