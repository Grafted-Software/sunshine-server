import type { Hono } from "hono";
import type { Deps } from "./deps";
import { confidence, evidence, shieldNote, what, where } from "./emails";
import { getUser } from "./users";
import type { Env } from "./http";

/** Reported alerts are kept this long for the app's Reports list (`alerts`, pruned by the scheduler). */
export const ALERT_RETENTION_DAYS = 30;
const MAX_LISTED = 200;

type AlertRow = {
  id: string; at: string; source: string; category: string; score: number; tier: string; channel: string;
  platform: string | null; cause: string | null; detail: string | null; found: string | null; looks: number | null;
  agreement: string | null; shielded: number | null; emailed_at: string | null; reported_at: string | null;
  false_alarm_at: string | null;
};

/**
 * The user's own alerts, as their partners were sent them (Nov 3): every alert of the last `ALERT_RETENTION_DAYS`,
 * not yet reported or reported, newest first, worded by the same code as the emails so the app and the emails
 * never disagree. `status`: emailed (an urgent alert, sent to partners at once), next_report, reported.
 */
export function alertRoutes(app: Hono<Env>, deps: Deps) {
  app.get("/v1/reports", async (c) => {
    const userId = c.get("device").user_id;
    const since = new Date(deps.now().getTime() - ALERT_RETENTION_DAYS * 86_400_000).toISOString();
    const columns = `e.id, e.at, e.source, e.category, e.score, e.tier, e.channel, e.cause, e.detail, e.found, e.looks,
      e.agreement, e.shielded, e.emailed_at, e.false_alarm_at`;
    const rows = await deps.db.all<AlertRow>(
      `SELECT * FROM (
         SELECT ${columns}, d.platform, NULL AS reported_at FROM pending_events e LEFT JOIN devices d ON d.id = e.device_id
         WHERE e.user_id = ? AND e.category != 'test'
         UNION ALL
         SELECT ${columns}, e.platform, e.reported_at FROM alerts e WHERE e.user_id = ? AND e.at >= ? AND e.category != 'test'
       ) ORDER BY at DESC LIMIT ?`,
      [userId, userId, since, MAX_LISTED],
    );
    const { name } = await getUser(deps, userId);
    const items = rows.map((r) => ({
      id: r.id,
      at: r.at,
      where: where(r),
      what: what(r),
      evidence: evidence(r),
      confidence: confidence(r),
      // The partners' note on a shielded alert, word for word; omitted otherwise.
      ...(r.shielded ? { note: shieldNote(name) } : {}),
      tier: r.tier,
      test: r.category === "test",
      status: r.reported_at ? "reported" : r.tier === "urgent" && r.emailed_at ? "emailed" : "next_report",
      reported_at: r.reported_at,
      false_alarm: r.false_alarm_at != null,
      // Once its report has gone out, an alert can't be marked or unmarked.
      false_alarm_locked: r.reported_at != null,
    }));
    return c.json({ items, days: ALERT_RETENTION_DAYS });
  });

  /**
   * POST /v1/reports/:id/false-alarm {false_alarm: boolean}: the user marks one of their alerts as a false alarm, or
   * takes the mark back, before its report goes out; the report shows the mark to their partners. 404: not the user's
   * alert (or a test event). 409: its report has gone out, so it can't be marked or unmarked any more.
   */
  app.post("/v1/reports/:id/false-alarm", async (c) => {
    const userId = c.get("device").user_id;
    const id = c.req.param("id");
    const body = await c.req.json().catch(() => null) as { false_alarm?: unknown } | null;
    if (typeof body?.false_alarm !== "boolean") return c.json({ error: "invalid" }, 400);
    const at = body.false_alarm ? deps.now().toISOString() : null;
    const changed = await deps.db.run(
      `UPDATE pending_events SET false_alarm_at = CASE WHEN ? IS NULL THEN NULL ELSE COALESCE(false_alarm_at, ?) END
       WHERE id = ? AND user_id = ? AND category != 'test'`, [at, at, id, userId]);
    if (changed) return c.json({ ok: true, false_alarm: body.false_alarm });
    const reported = await deps.db.first<{ id: string }>(
      "SELECT id FROM alerts WHERE id = ? AND user_id = ? AND category != 'test'", [id, userId]);
    return reported ? c.json({ error: "already_reported" }, 409) : c.json({ error: "not_found" }, 404);
  });
}
