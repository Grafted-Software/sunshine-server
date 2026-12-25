import type { Hono } from "hono";
import { SyncBody } from "./contract";
import type { Deps } from "./deps";
import { body, type Env } from "./http";
import { sendUrgent } from "./urgent";
import { getUser, toSettings } from "./users";
import { endOff } from "./offs";
import { iso, newId } from "./util";
import type { Stmt } from "./db";

/** The rest are picked up by the scheduler's retry within 15 min; this keeps requests inside Workers subrequest limits. */
const INLINE_URGENT = 3;

/** Per-user cap on unreported events, so a stuck digest can't grow the table without bound. */
export const MAX_PENDING = 5000;

/** Device clocks can't push times into the future. */
const clamp = (at: string, now: Date) => iso(new Date(Math.min(Date.parse(at), now.getTime())));

/** Opening a gap uses the device's (clamped) time; closing one uses server time so a set-back device clock can't shorten it. */
export async function recordHeartbeat(deps: Deps, deviceId: string, sharing: boolean, at: string) {
  const open = await deps.db.first<{ id: string }>("SELECT id FROM gaps WHERE device_id = ? AND ended_at IS NULL", [deviceId]);
  const stmts: Stmt[] = [
    { sql: "UPDATE devices SET sharing = ?, last_sync_at = ? WHERE id = ?", params: [sharing ? 1 : 0, iso(deps.now()), deviceId] },
  ];
  if (!open && !sharing) stmts.push({ sql: "INSERT INTO gaps (id, device_id, started_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING", params: [newId(), deviceId, at] });
  if (open && sharing) stmts.push({ sql: "UPDATE gaps SET ended_at = ? WHERE id = ?", params: [iso(deps.now()), open.id] });
  // Sharing again is monitoring back on: it ends a quit (a sign-out waits for the sign-in).
  if (sharing) stmts.push(endOff(deps, deviceId, ["screen"]));
  await deps.db.batch(stmts);
}

export function syncRoutes(app: Hono<Env>, deps: Deps) {
  app.post("/v1/sync", async (c) => {
    const d = c.get("device");
    if (!(await deps.syncLimiter.limit(`dev:${d.id}`))) return c.json({ error: "rate_limited" }, 429);
    const b = await body(c, SyncBody);
    if (!b) return c.json({ error: "invalid" }, 400);
    const now = deps.now();
    try {
      const user = await getUser(deps, d.user_id);
      // No heartbeat (the Safari extension) means no device or gap changes at all.
      if (b.heartbeat) await recordHeartbeat(deps, d.id, b.heartbeat.sharing, clamp(b.heartbeat.at, now));
      // Nothing about a teen is kept until a parent or guardian confirms, so their events stop here.
      if (user.held) return c.json({ settings: toSettings(user, now, deps) });
      if (b.safari_seen_at)
        await deps.db.run("UPDATE users SET safari_seen_at = ? WHERE id = ? AND (safari_seen_at IS NULL OR safari_seen_at < ?)", [
          clamp(b.safari_seen_at, now), d.user_id, clamp(b.safari_seen_at, now),
        ]);
      const { n: pending } = (await deps.db.first<{ n: number }>("SELECT COUNT(*) AS n FROM pending_events WHERE user_id = ?", [d.user_id]))!;
      // Test events count only while test mode was on; late ones from an offline queue are dropped.
      const keep = b.events
        .map((e) => ({ ...e, at: clamp(e.at, now) }))
        .filter((e) => !(e.category === "test" && !(user.test_until && e.at <= user.test_until)));
      // ponytail: a resent event (id already stored) still takes a slot here, so near the cap a few new ones can be
      // dropped that the old per-row loop would have kept. Only matters within one sync of MAX_PENDING.
      const take = keep.slice(0, Math.max(0, MAX_PENDING - pending));
      const dropped = keep.length - take.length;
      // One batch, not one INSERT per event: D1 counts a batch as a single query, so a 500-event sync stays far
      // under the Free plan's 50 queries per invocation.
      const changed = await deps.db.batch(take.map((e) => ({
        sql: `INSERT INTO pending_events (id, user_id, device_id, at, source, category, score, tier, channel,
                cause, detail, found, looks, agreement, shielded)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING`,
        // A shielded alert is never urgent: Shield already took it off every screen (the owner, Dec 17).
        params: [e.id, d.user_id, d.id, e.at, e.source, e.category, e.score, e.shielded ? "digest" : e.tier, e.channel ?? "screen",
          e.trigger ?? null, e.detail ?? null, e.found ?? null, e.looks ?? null, e.agreement ?? null, e.shielded ? 1 : null],
      })));
      const urgent = take.filter((e, i) => changed[i] && e.tier === "urgent" && !e.shielded).map((e) => e.id);
      if (dropped) deps.log({ route: "/v1/sync", dropped });
      for (const id of urgent.slice(0, INLINE_URGENT)) await sendUrgent(deps, id);
      return c.json({ settings: toSettings(user, now, deps) });
    } catch (err) {
      deps.log({ route: "/v1/sync", error: err instanceof Error ? err.name : "unknown" });
      return c.json({ error: "unavailable" }, 503);
    }
  });
}
