import type { Deps } from "./deps";
import type { Stmt } from "./db";
import { fmt, offEmail } from "./emails";
import { activePartners, emailBase, stopUrl } from "./partners";
import { getUser } from "./users";
import { addMinutes, iso, newId } from "./util";

/**
 * A deliberate off (sign-out anywhere; monitoring off on a computer or Android) emails partners only when the device is
 * still off this long after (Dec 15). A sign-out and straight back in is an issue in the report, not an email.
 */
export const OFF_GRACE_SECONDS = 120;
/** At most one "turned off" email per user in this window (shared with Safari and app blocking). */
export const OFF_EMAIL_GAP_MINUTES = 30;

export type OffKind = "signed_out" | "screen";
export type OffRow = { id: string; device_id: string; kind: OffKind; started_at: string; ended_at: string | null };
export type DeviceRow = { id: string; platform: string; name: string; sharing: number; last_sync_at: string | null; created_at: string };

/** What a partner sees a device called: its kind, never its own name (names are often personal). */
const KIND: Record<string, string> = { macos: "Mac", windows: "Windows PC", android: "Android" };
const kind = (d: Pick<DeviceRow, "platform" | "name">) =>
  d.platform === "ios" ? (/^iPad/i.test(d.name) ? "iPad" : "iPhone") : (KIND[d.platform] ?? "Device");

/** Labels by device id: "Mac", or "Windows PC 1" and "Windows PC 2" when there are two, numbered oldest first. */
export function deviceLabels(devices: DeviceRow[]) {
  const sorted = [...devices].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const total = new Map<string, number>(), seen = new Map<string, number>(), out = new Map<string, string>();
  for (const d of sorted) total.set(kind(d), (total.get(kind(d)) ?? 0) + 1);
  for (const d of sorted) {
    const k = kind(d), n = (seen.get(k) ?? 0) + 1;
    seen.set(k, n);
    out.set(d.id, total.get(k)! > 1 ? `${k} ${n}` : k);
  }
  return out;
}

/** "40 s", "3 min", "2h 14m". */
export function span(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

const turnedOff = (k: OffKind) => (k === "signed_out" ? "signed out of Sunshine" : "monitoring turned off");

/** The report's issue for one off: always listed, with how long it lasted or that it hasn't ended. */
export const offIssue = (o: OffRow, label: string) => ({
  at: o.started_at,
  text: o.ended_at
    ? `${label}: ${turnedOff(o.kind)} for ${span(Date.parse(o.ended_at) - Date.parse(o.started_at))}`
    : `${label}: ${turnedOff(o.kind)}, ${o.kind === "signed_out" ? "still signed out" : "still off"}`,
});

/** A device whose computer screen channel is always on (Windows, Mac, Android); an iPhone's share stops on its own. */
const alwaysOn = (platform: string) => platform !== "ios";

/**
 * The report's Devices list: every device by kind, with where its monitoring stands at the end of the period. A computer
 * that was monitoring when it last checked in and then went quiet is powered off, asleep or without internet: a shutdown
 * or sleep sends nothing, so it isn't "Not monitoring" (Dec 16). That label is for a device that said it wasn't.
 */
export function deviceStatus(devices: DeviceRow[], open: OffRow[], end: string, tz: string) {
  const labels = deviceLabels(devices);
  const recent = iso(addMinutes(new Date(end), -30));
  return [...devices].sort((a, b) => labels.get(a.id)!.localeCompare(labels.get(b.id)!)).map((d) => {
    const off = open.find((o) => o.device_id === d.id);
    const last = d.last_sync_at ? `last checked in ${fmt(d.last_sync_at, tz)}` : "hasn't checked in yet";
    const status = off
      ? `${off.kind === "signed_out" ? "Signed out" : "Monitoring off"} since ${fmt(off.started_at, tz)}`
      : alwaysOn(d.platform)
        ? !d.last_sync_at || !d.sharing
          ? `Not monitoring, ${last}`
          : d.last_sync_at >= recent ? "Monitoring" : `Off, asleep or offline, ${last}`
        : `Signed in, ${last}`;
    return { label: labels.get(d.id)!, status };
  });
}

/**
 * Records a deliberate off. A device already off keeps its first start (a sign-out after a quit becomes a sign-out,
 * which only a sign-in ends). Returns the statements to batch and the id to check after the grace, if it's new.
 */
export async function openOff(deps: Deps, userId: string, deviceId: string, k: OffKind): Promise<{ stmts: Stmt[]; id?: string }> {
  const open = await deps.db.first<{ id: string; kind: OffKind }>(
    "SELECT id, kind FROM device_offs WHERE device_id = ? AND ended_at IS NULL", [deviceId]);
  if (open)
    return { stmts: open.kind === k || k === "screen" ? [] : [{ sql: "UPDATE device_offs SET kind = ? WHERE id = ?", params: [k, open.id] }] };
  const id = newId();
  return {
    id,
    stmts: [{ sql: "INSERT INTO device_offs (id, user_id, device_id, kind, started_at) VALUES (?, ?, ?, ?, ?)", params: [id, userId, deviceId, k, iso(deps.now())] }],
  };
}

/** Ends the device's open off of the given kinds (monitoring back on ends a quit; only a sign-in ends a sign-out). */
export const endOff = (deps: Deps, deviceId: string, kinds: OffKind[]): Stmt => ({
  sql: `UPDATE device_offs SET ended_at = ? WHERE device_id = ? AND ended_at IS NULL AND kind IN (${kinds.map(() => "?").join(",")})`,
  params: [iso(deps.now()), deviceId, ...kinds],
});

/** Queues the grace check; the scheduler's backstop (`dueOffChecks`) catches any the queue drops. */
export async function scheduleOffCheck(deps: Deps, id: string) {
  try { await deps.offCheck?.(id, OFF_GRACE_SECONDS); } catch (err) { deps.log({ off_check: "schedule", error: err instanceof Error ? err.name : "unknown" }); }
}

/**
 * After the grace: if the device is still off, email every active partner (at most once per user per 30 minutes).
 * Runs once per off: the claim on `notified_at` stops the queue and the scheduler from both sending.
 */
export async function checkOff(deps: Deps, id: string) {
  const now = deps.now();
  const o = await deps.db.first<OffRow & { user_id: string; platform: string }>(
    `SELECT o.*, d.platform FROM device_offs o JOIN devices d ON d.id = o.device_id WHERE o.id = ?`, [id]);
  if (!o || o.ended_at || now.getTime() - Date.parse(o.started_at) < OFF_GRACE_SECONDS * 1000) return false;
  const [claimed] = await deps.db.batch([{
    sql: "UPDATE device_offs SET notified_at = ? WHERE id = ? AND notified_at IS NULL AND ended_at IS NULL", params: [iso(now), id],
  }]);
  if (!claimed) return false;
  const u = await getUser(deps, o.user_id);
  if (u.monitoring_off_emailed_at && u.monitoring_off_emailed_at > iso(addMinutes(now, -OFF_EMAIL_GAP_MINUTES))) return false;
  const pc = KIND[o.platform] === "Windows PC" ? "Windows" : KIND[o.platform];
  const what = o.kind === "signed_out" ? "signed out of Sunshine" : `turned off ${pc ?? "device"} monitoring`;
  // No retry: a failed send leaves emailed_at null, and the off is in the next report either way.
  let emailed = false;
  for (const p of await activePartners(deps, o.user_id)) {
    const m = offEmail({ name: u.name, tz: u.tz, at: o.started_at, what, stopUrl: stopUrl(deps, p.token), replyName: u.email ? u.name : null, base: emailBase(deps) });
    emailed = (await deps.mail.send({ ...m, to: p.email, replyTo: u.email ?? undefined, idempotencyKey: `off:${id}:${p.id}` })) || emailed;
  }
  if (emailed)
    await deps.db.batch([
      { sql: "UPDATE device_offs SET emailed_at = ? WHERE id = ?", params: [iso(now), id] },
      { sql: "UPDATE users SET monitoring_off_emailed_at = ? WHERE id = ?", params: [iso(now), o.user_id] },
    ]);
  return emailed;
}

/** Offs past their grace whose check hasn't run (a dropped queue message, or a restart on Docker). */
export const dueOffChecks = (deps: Deps, limit: number) =>
  deps.db.all<{ id: string }>(
    "SELECT id FROM device_offs WHERE ended_at IS NULL AND notified_at IS NULL AND started_at <= ? ORDER BY started_at LIMIT ?",
    [iso(new Date(deps.now().getTime() - OFF_GRACE_SECONDS * 1000)), limit]);
