import type { Stmt } from "./db";
import type { Deps } from "./deps";
import { iso } from "./util";

/** New accounts start on the app's High preset; the column default (0001) is Medium. The owner kept High on Dec 2, 2026 (Medium was live for an hour). */
export const NEW_USER_THRESHOLDS = { digest: 0.45, urgent: 0.8 };

export type UserRow = {
  id: string;
  external_id: string | null;
  email: string | null;
  name: string;
  tz: string;
  digest_freq: "daily" | "weekly";
  digest_hour: number;
  threshold_digest: number;
  threshold_urgent: number;
  test_until: string | null;
  settings_changes: string;
  monitoring_off_emailed_at: string | null;
  safari_seen_at: string | null;
  safari_enabled: number;
  safari_enabled_at: string | null;
  blocked_apps: number;
  apps_blocking: number;
  /** Migration 0012. Null: an account from before the age question, treated as an adult. */
  age_group: "adult" | "teen" | "teen_region" | null;
  /** From `getUser`: 1 when nothing may be reported for this account (`NOT_HELD`). */
  held?: number;
  created_at: string;
};

/**
 * SQL, true when `u` (a users row) may have reports: an adult, or a teen while a parent or guardian is a confirmed
 * partner. While it's false, events are dropped on arrival and no partner is emailed.
 */
export const NOT_HELD = `(u.age_group IS NULL OR u.age_group = 'adult' OR (u.age_group = 'teen' AND EXISTS (
  SELECT 1 FROM partners g WHERE g.user_id = u.id AND g.status = 'active' AND g.guardian_at IS NOT NULL)))`;

export type Settings = {
  name: string;
  tz: string;
  digest_freq: "daily" | "weekly";
  digest_hour: number;
  thresholds: { digest: number; urgent: number };
  test_until: string | null;
  /** Present (true) only for an account in `DEVELOPER_EMAILS`: the app shows Settings → Developer to it. */
  developer?: true;
  /** Present once the age question is answered. */
  age?: "adult" | "teen";
  /** Present while a teen's reports are held: `needed` until a parent or guardian confirms, `region` where teens can't use Sunshine yet. */
  guardian?: "needed" | "region";
};

export type Change = { at: string; text: string };

export const getUser = async (deps: Deps, id: string) =>
  (await deps.db.first<UserRow>(`SELECT u.*, NOT ${NOT_HELD} AS held FROM users u WHERE u.id = ?`, [id]))!;

export const toSettings = (u: UserRow, now: Date, deps?: Pick<Deps, "developerEmails">): Settings => ({
  name: u.name,
  tz: u.tz,
  digest_freq: u.digest_freq,
  digest_hour: u.digest_hour,
  thresholds: { digest: u.threshold_digest, urgent: u.threshold_urgent },
  test_until: u.test_until && u.test_until > iso(now) ? u.test_until : null,
  ...(isDeveloper(u, deps) ? { developer: true as const } : {}),
  ...(u.age_group ? { age: u.age_group === "adult" ? "adult" as const : "teen" as const } : {}),
  ...(u.held ? { guardian: u.age_group === "teen_region" ? "region" as const : "needed" as const } : {}),
});

/**
 * Settings → Developer is for the owner's accounts only, named by email in `DEVELOPER_EMAILS`. The app used to show it
 * to every TestFlight build, but App Review runs in the same sandbox environment, so reviewers would have seen it too.
 */
export const isDeveloper = (u: Pick<UserRow, "email">, deps?: Pick<Deps, "developerEmails">) =>
  !!u.email && !!deps?.developerEmails?.includes(u.email.trim().toLowerCase());

/** Builds the statement that appends a line to the user's next digest "Changes" section. Batch it with the change it records. */
export const changeStmt = (deps: Deps, userId: string, text: string): Stmt => ({
  sql: "UPDATE users SET settings_changes = json_insert(settings_changes, '$[#]', json(?)) WHERE id = ?",
  params: [JSON.stringify({ at: iso(deps.now()), text } satisfies Change), userId],
});

/** Appends a line to the user's next digest "Changes" section. */
export const addChange = (deps: Deps, userId: string, text: string) => {
  const s = changeStmt(deps, userId, text);
  return deps.db.run(s.sql, s.params);
};
