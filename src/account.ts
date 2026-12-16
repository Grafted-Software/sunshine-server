import type { Hono } from "hono";
import { z } from "zod";
import { gapMinutes } from "./digest";
import { deletedEmail, hm } from "./emails";
import type { Deps } from "./deps";
import { body, ip, type Env } from "./http";
import { activePartners, emailBase } from "./partners";
import { endOff, openOff, scheduleOffCheck } from "./offs";
import { changeStmt, getUser } from "./users";
import { iso, newId, randomToken, sha256hex } from "./util";

export const DeviceInfo = z.object({
  platform: z.enum(["ios", "android", "windows", "macos"]),
  name: z.string().trim().min(1).max(60),
  /** Stable per install (iOS keeps it in the keychain, so it survives a reinstall). */
  install_id: z.string().regex(/^[A-Za-z0-9-]{8,64}$/).optional(),
});

/**
 * Creates a device row and returns its plaintext bearer token (only the hash is stored). Accounts have no device limit.
 * A sign-in from an install that already has a row reuses it: new token (the old one stops working), new name.
 */
export async function createDevice(deps: Deps, userId: string, info: z.infer<typeof DeviceInfo>) {
  if (info.install_id) {
    // Only the same platform reuses a row. Rotating its token signs the old copy out, so it's
    // always reported: a plain line for a reinstall, an issue when the device was renamed.
    const existing = await deps.db.first<{ id: string; name: string }>(
      "SELECT id, name FROM devices WHERE user_id = ? AND install_id = ? AND platform = ?",
      [userId, info.install_id, info.platform]);
    if (existing) {
      const token = randomToken();
      const line = existing.name === info.name
        ? `Signed in again on ${info.name}`
        : `Device re-registered: ${existing.name} → ${info.name}`;
      await deps.db.batch([
        { sql: "UPDATE devices SET token_hash = ?, name = ? WHERE id = ?", params: [await sha256hex(token), info.name, existing.id] },
        changeStmt(deps, userId, line),
        endOff(deps, existing.id, ["signed_out"]),
      ]);
      return token;
    }
  }
  const token = randomToken();
  await deps.db.run(
    "INSERT INTO devices (id, user_id, platform, name, token_hash, created_at, install_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [newId(), userId, info.platform, info.name, await sha256hex(token), iso(deps.now()), info.install_id ?? null],
  );
  return token;
}

const LostSignIn = DeviceInfo.pick({ platform: true }).extend({ install_id: z.string().regex(/^[A-Za-z0-9-]{8,64}$/) });

/**
 * Public (no token): a device that lost its sign-in without the user choosing it, a refused token or a wiped keychain
 * (Dec 16), says so by its install ID, the only thing it still has. It's a sign-out like one from Settings: an issue in
 * the report, and partners are emailed if it's still signed out after the 2-minute grace; signing in on that install
 * ends it. The answer is the same whatever happened, so it says nothing about which install IDs exist. A false report
 * can only err toward telling partners.
 */
export function lostSignInRoute(app: Hono<Env>, deps: Deps) {
  app.post("/v1/devices/lost-sign-in", async (c) => {
    if (!(await deps.authLimiter.limit(`ip:${ip(c)}`))) return c.json({ error: "rate_limited" }, 429);
    const b = await body(c, LostSignIn);
    if (!b) return c.json({ error: "invalid" }, 400);
    const d = await deps.db.first<{ id: string; user_id: string; last_sync_at: string | null }>(
      "SELECT id, user_id, last_sync_at FROM devices WHERE install_id = ? AND platform = ? ORDER BY COALESCE(last_sync_at, created_at) DESC LIMIT 1",
      [b.install_id, b.platform]);
    // A device that synced in the last minute has a working token: the refused one was replaced by a sign-in just now.
    const recent = iso(new Date(deps.now().getTime() - 60_000));
    if (d && !(d.last_sync_at && d.last_sync_at > recent)) {
      const off = await openOff(deps, d.user_id, d.id, "signed_out");
      if (off.stmts.length) await deps.db.batch(off.stmts);
      if (off.id) await scheduleOffCheck(deps, off.id);
    }
    return c.json({ ok: true });
  });
}

export function accountRoutes(app: Hono<Env>, deps: Deps) {
  app.get("/v1/devices", async (c) => {
    const items = await deps.db.all(
      "SELECT id, platform, name, sharing, last_sync_at FROM devices WHERE user_id = ? ORDER BY created_at",
      [c.get("device").user_id]);
    return c.json({ items });
  });

  app.delete("/v1/devices/:id", async (c) => {
    const userId = c.get("device").user_id;
    const d = await deps.db.first<{ id: string; name: string }>(
      "SELECT id, name FROM devices WHERE id = ? AND user_id = ?", [c.req.param("id"), userId]);
    if (!d) return c.json({ error: "not_found" }, 404);
    // Removing a device deletes its gaps, so record the off-time in the change line first.
    const gaps = await deps.db.all<{ started_at: string; ended_at: string | null }>(
      "SELECT started_at, ended_at FROM gaps WHERE device_id = ?", [d.id]);
    const off = gapMinutes(gaps, iso(deps.now()));
    await deps.db.batch([
      changeStmt(deps, userId, `Device removed: ${d.name}${off > 0 ? ` (screen sharing off ${hm(off)} since the last report)` : ""}`),
      { sql: "DELETE FROM gaps WHERE device_id = ?", params: [d.id] },
      { sql: "DELETE FROM device_offs WHERE device_id = ?", params: [d.id] },
      { sql: "DELETE FROM devices WHERE id = ?", params: [d.id] },
    ]);
    return c.body(null, 204);
  });

  app.delete("/v1/account", async (c) => {
    const userId = c.get("device").user_id;
    const user = await getUser(deps, userId);
    // Partners must not be able to block deletion (App Store rule), so a failed email is counted, not fatal.
    let partner_failed = 0;
    for (const p of await activePartners(deps, userId))
      if (!(await deps.mail.send({ to: p.email, ...deletedEmail(user.name, emailBase(deps)) }).catch(() => false))) partner_failed++;
    if (partner_failed) deps.log({ route: "/v1/account", partner_failed });
    // The WorkOS user goes too, and with it any Sign in with Apple or Google link it holds (App Store 5.1.1(v)).
    // A failure is logged, not fatal: the account's data is erased below either way.
    if (deps.workos && user.external_id) {
      const w = deps.workos;
      const r = await w.fetch(`https://api.workos.com/user_management/users/${encodeURIComponent(user.external_id)}`, {
        method: "DELETE", headers: { Authorization: `Bearer ${w.apiKey}` },
      }).catch(() => null);
      if (!r || (!r.ok && r.status !== 404)) deps.log({ route: "/v1/account", workos_delete_failed: r?.status ?? "network" });
    }
    const devices = "SELECT id FROM devices WHERE user_id = ?";
    await deps.db.batch([
      { sql: "DELETE FROM pending_events WHERE user_id = ?", params: [userId] },
      { sql: "DELETE FROM alerts WHERE user_id = ?", params: [userId] },
      { sql: `DELETE FROM gaps WHERE device_id IN (${devices})`, params: [userId] },
      ...["device_offs", "devices", "partners", "reports", "credentials", "login_codes"].map((tbl) => ({
        sql: `DELETE FROM ${tbl} WHERE user_id = ?`, params: [userId],
      })),
      { sql: "DELETE FROM users WHERE id = ?", params: [userId] },
    ]);
    return c.body(null, 204);
  });
}
