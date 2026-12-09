import type { Hono } from "hono";
import { z } from "zod";
import { createDevice, DeviceInfo } from "./account";
import type { Deps } from "./deps";
import { body, type Env, ip } from "./http";
import { NEW_USER_THRESHOLDS } from "./users";
import { iso, newId } from "./util";

const Register = z.object({
  username: z.string().regex(/^[a-z0-9._-]{3,32}$/),
  password: z.string().min(10).max(200),
  name: z.string().trim().min(1).max(60),
  email: z.email().optional(),
  device: DeviceInfo,
});
const Login = z.object({ username: z.string().max(32), password: z.string().max(200), device: DeviceInfo });

export function localAuth(app: Hono<Env>, deps: Deps) {
  const pw = deps.password!;

  app.post("/v1/auth/register", async (c) => {
    if (!(await deps.authLimiter.limit(`ip:${ip(c)}`))) return c.json({ error: "rate_limited" }, 429);
    const b = await body(c, Register);
    if (!b) return c.json({ error: "invalid" }, 400);
    // ponytail: count-then-insert race on the very first signup; harmless for a single self-hoster.
    const { n } = (await deps.db.first<{ n: number }>("SELECT COUNT(*) AS n FROM users"))!;
    if (n > 0 && !deps.openSignup) return c.json({ error: "signup_closed" }, 403);
    if (await deps.db.first("SELECT 1 FROM credentials WHERE username = ?", [b.username]))
      return c.json({ error: "username_taken" }, 409);
    const userId = newId();
    await deps.db.batch([
      {
        sql: "INSERT INTO users (id, email, name, threshold_digest, threshold_urgent, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        params: [userId, b.email ?? null, b.name, NEW_USER_THRESHOLDS.digest, NEW_USER_THRESHOLDS.urgent, iso(deps.now())],
      },
      { sql: "INSERT INTO credentials (user_id, username, pw_hash) VALUES (?, ?, ?)", params: [userId, b.username, await pw.hash(b.password)] },
    ]);
    const token = await createDevice(deps, userId, b.device);
    return c.json({ token }, 201);
  });

  app.post("/v1/auth/login", async (c) => {
    if (!(await deps.authLimiter.limit(`ip:${ip(c)}`))) return c.json({ error: "rate_limited" }, 429);
    const b = await body(c, Login);
    if (!b) return c.json({ error: "invalid" }, 400);
    if (!(await deps.authLimiter.limit(`user:${b.username}`))) return c.json({ error: "rate_limited" }, 429);
    const cred = await deps.db.first<{ user_id: string; pw_hash: string }>(
      "SELECT user_id, pw_hash FROM credentials WHERE username = ?", [b.username]);
    if (!cred || !(await pw.verify(b.password, cred.pw_hash))) return c.json({ error: "bad_credentials" }, 401);
    const token = await createDevice(deps, cred.user_id, b.device);
    return c.json({ token });
  });
}
