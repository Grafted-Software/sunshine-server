import type { Deps } from "./deps";
import { digestEmail, issueLine, type Issue } from "./emails";
import { activePartners, emailBase, stopUrl } from "./partners";
import type { EventRow } from "./urgent";
import type { Hono } from "hono";
import type { Env } from "./http";
import { deviceLabels, deviceStatus, offIssue, type DeviceRow, type OffRow } from "./offs";
import { getUser, type Change, type UserRow } from "./users";
import { iso, newId, sha256hex } from "./util";

export function localParts(d: Date, tz: string) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
      .formatToParts(d).map((x) => [x.type, x.value]),
  );
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}

export function isDue(u: Pick<UserRow, "tz" | "digest_freq" | "digest_hour">, lastSentAt: string | null, now: Date) {
  const n = localParts(now, u.tz);
  if (n.hour < u.digest_hour) return false;
  if (!lastSentAt) return true;
  const days = (Date.parse(n.date) - Date.parse(localParts(new Date(lastSentAt), u.tz).date)) / 86_400_000;
  return days >= (u.digest_freq === "daily" ? 1 : 7);
}

/** Rounded minutes across gaps; an open gap counts up to `end`. */
export const gapMinutes = (gaps: { started_at: string; ended_at: string | null }[], end: string) =>
  gaps.reduce((s, g) => s + Math.round((Date.parse(g.ended_at ?? end) - Date.parse(g.started_at)) / 60_000), 0);

const chunks = <T>(a: T[], n = 90) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, (i + 1) * n));
const marks = (a: unknown[]) => a.map(() => "?").join(",");

/**
 * What a report calls an issue: issue change lines (see `issueLine`) with their times, plus a stale-Safari warning.
 * Sharing gaps, additions and routine settings changes are left out; gaps still feed reports.minutes_off.
 */
export function digestIssues(
  changes: Change[], u: Pick<UserRow, "safari_enabled" | "safari_enabled_at" | "safari_seen_at">, start: string, end: string,
  devices = 1,
): Issue[] {
  const out: Issue[] = changes.flatMap((c) => { const t = issueLine(c.text); return t ? [{ at: c.at, text: t }] : []; });
  // With no signed-in device nothing is monitored, so the report can't be all clear.
  if (devices === 0) out.push({ at: null, text: "No signed-in devices" });
  const seen = u.safari_seen_at, day = 86_400_000;
  // A stale line waits until Safari has been on for 3 days, so a new install isn't flagged before its first report.
  if (u.safari_enabled && !(seen && seen >= start && seen <= end) && u.safari_enabled_at &&
      Date.parse(end) - Date.parse(u.safari_enabled_at) >= 3 * day && (!seen || Date.parse(end) - Date.parse(seen) > 3 * day)) {
    const days = seen ? Math.floor((Date.parse(end) - Date.parse(seen)) / day) : null;
    out.push({ at: seen, text: `The Safari extension hasn't reported ${days === null ? "yet" : `in ${days} days`} — it may be turned off in iOS Settings.` });
  }
  return out;
}

/**
 * Sends one digest to every active partner and commits if at least one got it. Returns false (and changes
 * nothing) otherwise. Only the events, gaps and settings changes that were read are cleared afterwards.
 */
export async function sendDigest(deps: Deps, u: UserRow, periodStart: string) {
  const who = u.id.slice(0, 8);
  const partners = await activePartners(deps, u.id);
  if (!partners.length) return false; // events and gaps wait until a partner confirms

  const end = iso(deps.now());
  const events = await deps.db.all<EventRow>(
    `SELECT e.*, d.platform FROM pending_events e LEFT JOIN devices d ON d.id = e.device_id
     WHERE e.user_id = ? AND e.at <= ? ORDER BY e.at`, [u.id, end]);
  const gapRows = await deps.db.all<{ id: string; started_at: string; ended_at: string | null }>(
    `SELECT g.id, g.started_at, g.ended_at FROM gaps g JOIN devices d ON d.id = g.device_id
     WHERE d.user_id = ? ORDER BY g.started_at`, [u.id]);
  // ponytail: overlapping gaps on two devices both count toward minutes_off.
  const minutesOff = gapMinutes(gapRows, end);
  const changes = JSON.parse(u.settings_changes) as Change[];
  const urgent = events.filter((e) => e.category !== "test" && e.tier === "urgent");
  const devices = await deps.db.all<DeviceRow>(
    "SELECT id, platform, name, sharing, last_sync_at, created_at FROM devices WHERE user_id = ?", [u.id]);
  const offs = await deps.db.all<OffRow>(
    "SELECT id, device_id, kind, started_at, ended_at FROM device_offs WHERE user_id = ? AND started_at <= ? ORDER BY started_at", [u.id, end]);
  const open = offs.filter((o) => !o.ended_at);
  const signedOut = new Set(open.filter((o) => o.kind === "signed_out").map((o) => o.device_id));
  const labels = deviceLabels(devices);
  // Every device off is an issue, however short (the owner, Dec 15), in time order with the change lines.
  const timed = [
    ...digestIssues(changes, u, periodStart, end, devices.length - signedOut.size),
    ...offs.flatMap((o) => (labels.has(o.device_id) ? [offIssue(o, labels.get(o.device_id)!)] : [])),
  ];
  const issues = [...timed.filter((i) => i.at).sort((a, b) => a.at!.localeCompare(b.at!)), ...timed.filter((i) => !i.at)];
  const deviceList = deviceStatus(devices, open, end, u.tz);

  // The key covers exactly what this report says, so a retry of the same report dedupes but a concurrent send with
  // more in it (scheduler vs send-now) is never dropped as a duplicate while its extra events get deleted.
  const content = (await sha256hex([...events.map((e) => `${e.id}${e.false_alarm_at ? "!" : ""}`), u.settings_changes, ...offs.map((o) => `${o.id}${o.ended_at ?? ""}`), String(issues.length)].join("|"))).slice(0, 16);
  let delivered = 0;
  for (const p of partners) {
    const m = digestEmail({
      // Test-mode events never reach partners: the test email went to the user alone (the owner, Dec 17).
      name: u.name, tz: u.tz, freq: u.digest_freq, start: periodStart, end, events: events.filter((e) => e.category !== "test"),
      issues, devices: deviceList,
      stopUrl: stopUrl(deps, p.token), replyName: u.email ? u.name : null, base: emailBase(deps),
    });
    if (await deps.mail.send({ ...m, to: p.email, replyTo: u.email ?? undefined, idempotencyKey: `digest:${u.id}:${periodStart}:${content}:${p.id}` }))
      delivered++;
    else deps.log({ scheduler: "digest", user: who, partner_failed: true });
  }
  if (!delivered) {
    deps.log({ scheduler: "digest", user: who, sent: false });
    return false;
  }

  // Delete only what was reported; anything that landed during the sends stays for the next digest.
  await deps.db.batch([
    {
      sql: `INSERT INTO reports (id, user_id, period_start, period_end, sent_at, flags_digest, flags_urgent, flags_test,
              minutes_off, emails_ok, emails_failed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [newId(), u.id, periodStart, end, end,
        events.filter((e) => e.category !== "test" && e.tier === "digest").length, urgent.length,
        events.filter((e) => e.category === "test").length, minutesOff,
        urgent.filter((e) => e.emailed_at).length, urgent.filter((e) => !e.emailed_at).length],
    },
    // Kept for the app's Reports list before they go (alerts, pruned after ALERT_RETENTION_DAYS).
    ...chunks(events.map((e) => e.id)).map((ids) => ({
      sql: `INSERT INTO alerts (id, user_id, at, source, category, score, tier, channel, platform, cause, detail, found, looks,
              agreement, shielded, emailed_at, reported_at)
            SELECT e.id, e.user_id, e.at, e.source, e.category, e.score, e.tier, e.channel, d.platform, e.cause, e.detail,
              e.found, e.looks, e.agreement, e.shielded, e.emailed_at, ?
            FROM pending_events e LEFT JOIN devices d ON d.id = e.device_id WHERE e.id IN (${marks(ids)})
            ON CONFLICT (id) DO NOTHING`,
      params: [end, ...ids],
    })),
    // The marks exactly as this report showed them (one made during the sends isn't kept: the partners never saw it).
    ...events.filter((e) => e.false_alarm_at).map((e) => ({
      sql: "UPDATE alerts SET false_alarm_at = ? WHERE id = ?", params: [e.false_alarm_at!, e.id],
    })),
    ...chunks(events.map((e) => e.id)).map((ids) => ({ sql: `DELETE FROM pending_events WHERE id IN (${marks(ids)})`, params: ids })),
    ...chunks(gapRows.filter((g) => g.ended_at).map((g) => g.id)).map((ids) => ({ sql: `DELETE FROM gaps WHERE id IN (${marks(ids)})`, params: ids })),
    ...chunks(gapRows.filter((g) => !g.ended_at).map((g) => g.id)).map((ids) => ({
      sql: `UPDATE gaps SET started_at = ? WHERE ended_at IS NULL AND id IN (${marks(ids)})`, params: [end, ...ids],
    })),
    // An off that ended is reported once; one still open is reported again ("still off") until it ends.
    ...chunks(offs.filter((o) => o.ended_at).map((o) => o.id)).map((ids) => ({ sql: `DELETE FROM device_offs WHERE id IN (${marks(ids)})`, params: ids })),
    { sql: "UPDATE users SET settings_changes = '[]' WHERE id = ? AND settings_changes = ?", params: [u.id, u.settings_changes] },
  ]);
  return true;
}

/** How soon after the last report "send now" may run again, so it can't be used to flood partners. */
export const SEND_NOW_MINUTES = 10;

/**
 * POST /v1/reports/send-now (signed in): sends the next report right away, covering everything since the last one,
 * exactly as the scheduler would. 409 without a confirmed partner, 502 if no email went out, 429 within SEND_NOW_MINUTES of the last report.
 */
export function reportRoutes(app: Hono<Env>, deps: Deps) {
  app.post("/v1/reports/send-now", async (c) => {
    const u = await getUser(deps, c.get("device").user_id);
    const last = await deps.db.first<{ end: string | null }>("SELECT MAX(period_end) AS end FROM reports WHERE user_id = ?", [u.id]);
    if (last?.end && deps.now().getTime() - Date.parse(last.end) < SEND_NOW_MINUTES * 60_000)
      return c.json({ error: "too_soon" }, 429);
    if (!(await activePartners(deps, u.id)).length) return c.json({ error: "no_partner" }, 409);
    const sent = await sendDigest(deps, u, last?.end ?? u.created_at);
    return sent ? c.json({ ok: true }) : c.json({ error: "mail_failed" }, 502);
  });
}
