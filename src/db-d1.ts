import type { Db, Param, Stmt } from "./db";

// ponytail: the slice of the D1 binding we use, so we don't need @cloudflare/workers-types.
type D1Stmt = {
  bind(...v: Param[]): D1Stmt;
  all<T>(): Promise<{ results: T[] }>;
  first<T>(): Promise<T | null>;
  run(): Promise<{ meta: { changes: number } }>;
};
export type D1Database = { prepare(sql: string): D1Stmt; batch(s: D1Stmt[]): Promise<{ meta: { changes: number } }[]> };

export function d1Db(d1: D1Database): Db {
  const p = (sql: string, params: Param[] = []) => d1.prepare(sql).bind(...params);
  return {
    all: async <T>(sql: string, params?: Param[]) => (await p(sql, params).all<T>()).results,
    first: <T>(sql: string, params?: Param[]) => p(sql, params).first<T>(),
    run: async (sql: string, params?: Param[]) => (await p(sql, params).run()).meta.changes,
    // One db.batch() counts as a single query against the per-invocation limit (50 on Free), however many statements.
    batch: async (stmts: Stmt[]) =>
      stmts.length ? (await d1.batch(stmts.map((s) => p(s.sql, s.params)))).map((r) => r.meta.changes) : [],
  };
}
