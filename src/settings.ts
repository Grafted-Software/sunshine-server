import type { Hono } from "hono";
import { z } from "zod";
import type { Deps } from "./deps";
import { sensitivityLine } from "./emails";
import { body, type Env } from "./http";
import { addChange, changeStmt, getUser, toSettings } from "./users";
import { addMinutes, iso } from "./util";

export const TEST_MODE_MINUTES = 60;

const validTz = (tz: string) => {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; }
};

// Rounded so 0.604 and 0.60 are the same setting and the change text stays readable.
const threshold = z.number().min(0).max(1).transform((x) => Math.round(x * 100) / 100);

const Put = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  tz: z.string().max(64).refine(validTz).optional(),
  digest_freq: z.enum(["daily", "weekly"]).optional(),
  digest_hour: z.number().int().min(0).max(23).optional(),
  thresholds: z
    .object({ digest: threshold, urgent: threshold })
    .refine((t) => t.digest < t.urgent)
    .optional(),
});

export function settingsRoutes(app: Hono<Env>, deps: Deps) {
  app.get("/v1/settings", async (c) => c.json(toSettings(await getUser(deps, c.get("device").user_id), deps.now(), deps)));

  app.put("/v1/settings", async (c) => {
    const id = c.get("device").user_id;
    const b = await body(c, Put);
    if (!b) return c.json({ error: "invalid" }, 400);
    const u = await getUser(deps, id);
    const lines: string[] = [];
    if (b.tz && b.tz !== u.tz) lines.push(`Time zone changed from ${u.tz} to ${b.tz}`);
    if (b.digest_freq && b.digest_freq !== u.digest_freq) lines.push(`Digest changed from ${u.digest_freq} to ${b.digest_freq}`);
    if (b.digest_hour !== undefined && b.digest_hour !== u.digest_hour)
      lines.push(`Digest hour changed from ${u.digest_hour}:00 to ${b.digest_hour}:00`);
    if (b.thresholds && (b.thresholds.digest !== u.threshold_digest || b.thresholds.urgent !== u.threshold_urgent))
      lines.push(sensitivityLine(u.threshold_digest, u.threshold_urgent, b.thresholds.digest, b.thresholds.urgent));
    await deps.db.batch([
      {
        sql: `UPDATE users SET name = ?, tz = ?, digest_freq = ?, digest_hour = ?, threshold_digest = ?, threshold_urgent = ? WHERE id = ?`,
        params: [b.name ?? u.name, b.tz ?? u.tz, b.digest_freq ?? u.digest_freq, b.digest_hour ?? u.digest_hour,
          b.thresholds?.digest ?? u.threshold_digest, b.thresholds?.urgent ?? u.threshold_urgent, id],
      },
      ...lines.map((l) => changeStmt(deps, id, l)),
    ]);
    return c.json(toSettings(await getUser(deps, id), deps.now(), deps));
  });

  app.post("/v1/test-mode", async (c) => {
    const id = c.get("device").user_id;
    const until = iso(addMinutes(deps.now(), TEST_MODE_MINUTES));
    await deps.db.batch([
      { sql: "UPDATE users SET test_until = ? WHERE id = ?", params: [until, id] },
      changeStmt(deps, id, `Test mode turned on for ${TEST_MODE_MINUTES} minutes`),
    ]);
    return c.json({ test_until: until });
  });

  app.delete("/v1/test-mode", async (c) => {
    const id = c.get("device").user_id;
    const now = iso(deps.now());
    const n = await deps.db.run("UPDATE users SET test_until = ? WHERE id = ? AND test_until > ?", [now, id, now]);
    if (n) await addChange(deps, id, "Test mode turned off early");
    return c.json({ test_until: null });
  });
}
