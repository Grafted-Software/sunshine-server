import { Database } from "bun:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Db, Param, Stmt } from "./db";

const MIGRATIONS = join(import.meta.dir, "..", "migrations");

export function sqliteDb(path: string): Db {
  const db = new Database(path, { create: true });
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  migrate(db);
  const q = (sql: string) => db.query(sql);
  return {
    all: async <T>(sql: string, params: Param[] = []) => q(sql).all(...params) as T[],
    first: async <T>(sql: string, params: Param[] = []) => (q(sql).get(...params) as T | null) ?? null,
    run: async (sql: string, params: Param[] = []) => q(sql).run(...params).changes,
    batch: async (stmts: Stmt[]) =>
      db.transaction(() => stmts.map((s) => q(s.sql).run(...(s.params ?? [])).changes))(),
  };
}

// ponytail: PRAGMA user_version = number of applied files; D1 uses wrangler's own migration table instead.
function migrate(db: Database) {
  const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort();
  const done = (db.query("PRAGMA user_version").get() as { user_version: number }).user_version;
  files.forEach((f, i) => {
    if (i < done) return;
    db.transaction(() => {
      db.exec(readFileSync(join(MIGRATIONS, f), "utf8"));
      db.exec(`PRAGMA user_version = ${i + 1}`);
    })();
  });
}
