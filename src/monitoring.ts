import type { Hono } from "hono";
import { z } from "zod";
import type { Deps } from "./deps";
import { APPS_OFF, appsRemovedLine, computer, nApps, offEmail } from "./emails";
import { body, type Env } from "./http";
import { activePartners, emailBase, stopUrl } from "./partners";
import { changeStmt, getUser, type UserRow } from "./users";
import { endOff, OFF_EMAIL_GAP_MINUTES, openOff, scheduleOffCheck } from "./offs";
import { addMinutes, iso } from "./util";

const Count = z.number().int().min(0).max(500);
const Body = z
  .object({ source: z.enum(["screen", "safari", "account", "apps"]), state: z.enum(["off", "on"]), count: Count.optional(), previous: Count.optional() })
  .refine((b) => !(b.source === "account" && b.state === "on"))
  // count/previous belong to apps only, and apps always needs count.
  .refine((b) => (b.source === "apps" ? b.count !== undefined : b.count === undefined && b.previous === undefined));

// Screen sharing on a phone stops on its own (lock, reboot, iOS ending the broadcast), so it's recorded but never
// emailed. A computer (Windows, Mac) sends screen off only for something deliberate: Quit, uninstall, or on the Mac the
// Screen Recording permission taken away. Android (Dec 9) is the same: its accessibility service stays on, so screen
// off means the user turned the service off. Since Dec 15 that off, like a sign-out, is a device off (offs.ts).
const computerLine = (pc: string) => ({ off: `${pc} monitoring turned off`, on: `${pc} monitoring turned on`, what: `turned off ${pc} monitoring` });
const LINE = {
  screen: { off: "Screen sharing turned off", on: "Screen sharing turned on", what: "turned off screen sharing" },
  safari: { off: "Safari monitoring turned off", on: "Safari monitoring turned on", what: "turned off Safari monitoring" },
};

/**
 * Change line, email wording and new row values for an apps report. `off` always turns blocking off. For `on`, the server
 * decides what a removal is: fewer apps than we know are blocked (the larger of the client's `previous` and our stored
 * count, while blocking is on).
 */
function appsReport(u: UserRow, b: { state: "off" | "on"; count?: number; previous?: number }) {
  const k = b.count!, m = b.previous;
  if (b.state === "off") return { text: APPS_OFF, what: "turned off app blocking", subject: "turned off app blocking", blocking: 0, k, email: true };
  const baseline = u.apps_blocking ? Math.max(m ?? 0, u.blocked_apps) : (m ?? 0);
  const blocking = k > 0 ? 1 : 0;
  if (k < baseline)
    return { text: appsRemovedLine(baseline, k), what: `removed ${nApps(baseline - k)} from blocking`, subject: "removed apps from blocking", blocking, k, email: true };
  return { text: m !== undefined && k > m ? `Blocked apps: ${m} → ${k}` : `App blocking turned on (${nApps(k)})`, what: "", subject: undefined, blocking, k, email: false };
}

export function monitoringRoutes(app: Hono<Env>, deps: Deps) {
  app.post("/v1/monitoring", async (c) => {
    const dev = c.get("device");
    const id = dev.user_id;
    if (!(await deps.syncLimiter.limit(`mon:${dev.id}`))) return c.json({ error: "rate_limited" }, 429);
    const b = await body(c, Body);
    if (!b) return c.json({ error: "invalid" }, 400);
    const u = await getUser(deps, id);
    // The app reports Safari "on" at every sign-in. Already on, it's no change: no digest line, and the 3-day
    // staleness clock (`safari_enabled_at`) keeps running from when it really turned on.
    if (b.source === "safari" && b.state === "on" && u.safari_enabled) return c.json({ ok: true, emailed: false });
    const apps = b.source === "apps" ? appsReport(u, b) : null;
    const pc = b.source === "screen"
      ? computer((await deps.db.first<{ platform: string }>("SELECT platform FROM devices WHERE id = ?", [dev.id]))?.platform)
      : null;
    // A sign-out anywhere, or monitoring off on a computer or Android, is a device off (offs.ts): the report lists it
    // with how long it lasted, and partners are emailed only if it's still off after the grace.
    if (b.state === "off" && (b.source === "account" || pc)) {
      const off = await openOff(deps, id, dev.id, b.source === "account" ? "signed_out" : "screen");
      if (off.stmts.length) await deps.db.batch(off.stmts);
      if (off.id) await scheduleOffCheck(deps, off.id);
      return c.json({ ok: true, emailed: false });
    }
    const words = pc ? computerLine(pc) : LINE[b.source as keyof typeof LINE];
    const line = apps ?? { ...words, text: words[b.state], subject: undefined };
    const now = deps.now();
    const nowIso = iso(now);
    let emailed = false;
    if ((apps?.email ?? (b.state === "off" && b.source === "safari")) && (!u.monitoring_off_emailed_at || u.monitoring_off_emailed_at <= iso(addMinutes(now, -OFF_EMAIL_GAP_MINUTES)))) {
      // No retry here: while emailed_at stays null, the next off tries again. The change line is written either way.
      for (const p of await activePartners(deps, id)) {
        const m = offEmail({ name: u.name, subject: line.subject, tz: u.tz, at: nowIso, what: line.what, stopUrl: stopUrl(deps, p.token), replyName: u.email ? u.name : null, base: emailBase(deps) });
        const ok = await deps.mail.send({ ...m, to: p.email, replyTo: u.email ?? undefined, idempotencyKey: `off:${b.source}:${id}:${nowIso.slice(0, 16)}:${p.id}` });
        emailed = ok || emailed;
      }
    }
    await deps.db.batch([
      changeStmt(deps, id, line.text),
      ...(pc && b.state === "on" ? [endOff(deps, dev.id, ["screen"])] : []),
      ...(apps ? [{ sql: "UPDATE users SET blocked_apps = ?, apps_blocking = ? WHERE id = ?", params: [apps.k, apps.blocking, id] }] : []),
      ...(b.source === "safari" ? [{ sql: "UPDATE users SET safari_enabled = ?, safari_enabled_at = ? WHERE id = ?", params: [b.state === "on" ? 1 : 0, b.state === "on" ? nowIso : null, id] }] : []),
      ...(emailed ? [{ sql: "UPDATE users SET monitoring_off_emailed_at = ? WHERE id = ?", params: [nowIso, id] }] : []),
    ]);
    return c.json({ ok: true, emailed });
  });
}
