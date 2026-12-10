// A small D1 stand-in over Node's built-in SQLite, with all migrations applied, for tests
// that need real SQL (auto-publish, suggestions, budgets, middleware).
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

class Stmt {
  db: DatabaseSync; sql: string; args: unknown[];
  constructor(db: DatabaseSync, sql: string, args: unknown[] = []) { this.db = db; this.sql = sql; this.args = args; }
  bind(...args: unknown[]) { return new Stmt(this.db, this.sql, args); }
  returns() { return /^\s*(SELECT|WITH)/i.test(this.sql) || /\bRETURNING\b/i.test(this.sql); }
  async all<T>() { return { results: this.db.prepare(this.sql).all(...(this.args as any[])) as T[], meta: { changes: 0 } }; }
  async first<T>() { return (this.db.prepare(this.sql).get(...(this.args as any[])) ?? null) as T | null; }
  async run() { const r = this.db.prepare(this.sql).run(...(this.args as any[])); return { results: [], meta: { changes: Number(r.changes) } }; }
  exec() {
    if (this.returns()) return { results: this.db.prepare(this.sql).all(...(this.args as any[])), meta: { changes: 0 } };
    const r = this.db.prepare(this.sql).run(...(this.args as any[]));
    return { results: [], meta: { changes: Number(r.changes) } };
  }
}

export function testDb() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  const dir = new URL("../migrations/", import.meta.url);
  for (const f of readdirSync(dir).sort()) db.exec(readFileSync(new URL(f, dir), "utf8"));
  const d1 = {
    prepare: (sql: string) => new Stmt(db, sql),
    batch: async (stmts: Stmt[]) => {
      db.exec("BEGIN");
      try { const out = stmts.map((s) => s.exec()); db.exec("COMMIT"); return out; } catch (e) { db.exec("ROLLBACK"); throw e; }
    },
    exec: async (sql: string) => db.exec(sql),
  };
  return { db, d1: d1 as unknown as D1Database };
}
