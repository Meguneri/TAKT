// Bind the same SQL and migration sequence as the isolated Worker. No network,
// auth cookie, persistent database, or production credential is needed.
import {readFileSync, readdirSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';

const migrations = new URL('../private-relay/drizzle/', import.meta.url);
export const relayMigrations = readdirSync(migrations).filter(name => /^\d+_\w+\.sql$/.test(name)).sort()
  .map(name => readFileSync(new URL(name,migrations), 'utf8'));

export function relayFixture() {
  const database = new DatabaseSync(':memory:');
  database.exec('PRAGMA foreign_keys = ON');
  for (const sql of relayMigrations) database.exec(sql);
  const allow = {limit:async() => ({success:true})};
  const env = {
    REGISTRATION_POW_BITS:'12', REGISTRATION_RATE_LIMITER:allow, TRAFFIC_RATE_LIMITER:allow,
    DB:{prepare(sql) {
      const query = database.prepare(sql);
      return {bind(...args) {
        return {
          first:async() => query.get(...args),
          all:async() => ({results:query.all(...args)}),
          run:async() => ({meta:query.run(...args)}),
        };
      }};
    }},
  };
  return {database,env};
}
