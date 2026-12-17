import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sqliteDb } from "../src/db-sqlite";

test("migrations create every table", async () => {
  const db = sqliteDb(":memory:");
  const rows = await db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name");
  expect(rows.map((r) => r.name)).toEqual([
    "alerts", "credentials", "device_offs", "devices", "gaps", "login_codes", "partners", "pending_events", "reports", "users",
  ]);
});

test("run returns changes, first returns null on miss, batch is one transaction", async () => {
  const db = sqliteDb(":memory:");
  expect(await db.run("INSERT INTO users (id, name, created_at) VALUES (?, ?, ?)", ["u1", "A", "2026-01-01T00:00:00.000Z"])).toBe(1);
  expect(await db.first("SELECT * FROM users WHERE id = ?", ["nope"])).toBeNull();
  await expect(
    db.batch([
      { sql: "INSERT INTO users (id, name, created_at) VALUES (?, ?, ?)", params: ["u2", "B", "x"] },
      { sql: "INSERT INTO users (id, name, created_at) VALUES (?, ?, ?)", params: ["u1", "dup", "x"] },
    ]),
  ).rejects.toThrow();
  expect(await db.first("SELECT id FROM users WHERE id = 'u2'")).toBeNull();
});

test("a file DB at user_version 1 gets 0002 applied, and reopening is a no-op", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sun-"));
  const path = join(dir, "t.db");
  const old = new Database(path);
  old.exec(readFileSync(join(import.meta.dir, "..", "migrations", "0001_init.sql"), "utf8"));
  old.exec("PRAGMA user_version = 1");
  old.close();
  for (let i = 0; i < 2; i++) {
    const db = sqliteDb(path);
    expect(await db.all("SELECT invited_at FROM partners")).toEqual([]);
    expect(await db.first<{ user_version: number }>("PRAGMA user_version")).toEqual({ user_version: 11 });
  }
  rmSync(dir, { recursive: true });
});

test("a file DB at user_version 2 gets 0003 applied", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sun-"));
  const path = join(dir, "t.db");
  const old = new Database(path);
  for (const f of ["0001_init.sql", "0002_partner_invited_at.sql"])
    old.exec(readFileSync(join(import.meta.dir, "..", "migrations", f), "utf8"));
  old.exec("PRAGMA user_version = 2");
  old.exec("INSERT INTO users (id, name, created_at) VALUES ('u1', 'A', 'x')");
  old.close();
  const db = sqliteDb(path);
  expect(await db.first<{ monitoring_off_emailed_at: null }>("SELECT monitoring_off_emailed_at FROM users")).toEqual({ monitoring_off_emailed_at: null });
  expect(await db.first<{ user_version: number }>("PRAGMA user_version")).toEqual({ user_version: 11 });
  rmSync(dir, { recursive: true });
});

test("a file DB at user_version 3 gets 0004 applied", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sun-"));
  const path = join(dir, "t.db");
  const old = new Database(path);
  for (const f of ["0001_init.sql", "0002_partner_invited_at.sql", "0003_monitoring.sql"])
    old.exec(readFileSync(join(import.meta.dir, "..", "migrations", f), "utf8"));
  old.exec("PRAGMA user_version = 3");
  old.exec("INSERT INTO users (id, name, created_at) VALUES ('u1', 'A', 'x')");
  old.exec("INSERT INTO devices (id, user_id, platform, name, token_hash, created_at) VALUES ('d1', 'u1', 'ios', 'p', 'h', 'x')");
  old.exec("INSERT INTO pending_events (id, user_id, device_id, at, source, category, score, tier) VALUES ('e1', 'u1', 'd1', 'x', 's', 'sexual', 0.5, 'digest')");
  old.close();
  const db = sqliteDb(path);
  expect(await db.first<object>("SELECT safari_seen_at, safari_enabled, safari_enabled_at FROM users")).toEqual({ safari_seen_at: null, safari_enabled: 0, safari_enabled_at: null });
  expect(await db.first<object>("SELECT channel FROM pending_events")).toEqual({ channel: "screen" });
  expect(await db.first<{ user_version: number }>("PRAGMA user_version")).toEqual({ user_version: 11 });
  rmSync(dir, { recursive: true });
});

test("a file DB at user_version 4 gets 0005 applied", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sun-"));
  const path = join(dir, "t.db");
  const old = new Database(path);
  for (const f of ["0001_init.sql", "0002_partner_invited_at.sql", "0003_monitoring.sql", "0004_safari.sql"])
    old.exec(readFileSync(join(import.meta.dir, "..", "migrations", f), "utf8"));
  old.exec("PRAGMA user_version = 4");
  old.exec("INSERT INTO users (id, name, created_at) VALUES ('u1', 'A', 'x')");
  old.close();
  const db = sqliteDb(path);
  expect(await db.first<object>("SELECT blocked_apps, apps_blocking FROM users")).toEqual({ blocked_apps: 0, apps_blocking: 0 });
  expect(await db.first<{ user_version: number }>("PRAGMA user_version")).toEqual({ user_version: 11 });
  rmSync(dir, { recursive: true });
});
