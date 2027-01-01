// Minimal Cloudflare D1 stand-in backed by node:sqlite (in-memory).
// Applies migrations/*.sql and supports prepare().bind().run()/first()/all()
// plus atomic transactional batch(stmts).

import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'migrations');

export function createSqliteD1() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  for (const f of readdirSync(MIGRATIONS_DIR).filter((n) => n.endsWith('.sql')).sort()) {
    sqlite.exec(readFileSync(join(MIGRATIONS_DIR, f), 'utf8'));
  }

  function makeStatement(sql, args = []) {
    const stmt = {
      _sql: sql,
      _args: args,
      bind(...values) {
        return makeStatement(sql, values);
      },
      async run() {
        const info = sqlite.prepare(sql).run(...args);
        return {
          success: true,
          meta: {
            changes: Number(info.changes),
            last_row_id: Number(info.lastInsertRowid),
          },
        };
      },
      async first() {
        return sqlite.prepare(sql).get(...args) ?? null;
      },
      async all() {
        return {
          success: true,
          results: sqlite.prepare(sql).all(...args),
        };
      },
    };
    return stmt;
  }

  return {
    sqlite,
    prepare(sql) {
      return makeStatement(sql, []);
    },
    async batch(stmts) {
      const results = [];
      sqlite.exec('BEGIN IMMEDIATE;');
      try {
        for (const s of stmts) {
          const info = sqlite.prepare(s._sql).run(...s._args);
          results.push({
            success: true,
            meta: {
              changes: Number(info.changes),
              last_row_id: Number(info.lastInsertRowid),
            },
          });
        }
        sqlite.exec('COMMIT;');
        return results;
      } catch (err) {
        sqlite.exec('ROLLBACK;');
        throw err;
      }
    },
  };
}
