export type Param = string | number | null;
export type Stmt = { sql: string; params?: Param[] };

export interface Db {
  all<T>(sql: string, params?: Param[]): Promise<T[]>;
  first<T>(sql: string, params?: Param[]): Promise<T | null>;
  /** Returns the number of rows changed. */
  run(sql: string, params?: Param[]): Promise<number>;
  /** Runs all statements in one transaction. Returns the rows changed by each statement, in order. */
  batch(stmts: Stmt[]): Promise<number[]>;
}
