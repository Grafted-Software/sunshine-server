import type { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { createDevice, DeviceInfo } from "./account";
import type { Deps } from "./deps";
import { body, type Env, ip } from "./http";
import { NEW_USER_THRESHOLDS } from "./users";
import { addMinutes, b64url, iso, newId, randomToken, sha256, sha256hex } from "./util";

const LOGIN_CODE_MINUTES = 5;
const Start = DeviceInfo.extend({ challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });
const State = Start.extend({ nonce: z.string().min(1).max(64) });
const WorkosUser = z.object({
  user: z.object({ id: z.string(), email: z.string(), first_name: z.string().nullable().optional() }),
});
const COOKIE = "sunshine_auth";
const COOKIE_PATH = "/v1/auth/workos";
const Token = z.object({ code: z.string().min(1).max(100), verifier: z.string().min(43).max(128) });

const encodeState = (s: z.infer<typeof State>) => b64url(new TextEncoder().encode(JSON.stringify(s)));
const decodeState = (s: string | undefined) => {
  try {
    const bin = atob((s ?? "").replace(/-/g, "+").replace(/_/g, "/"));
    const json = new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
    const r = State.safeParse(JSON.parse(json));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
};

export function workosAuth(app: Hono<Env>, deps: Deps) {
  const w = deps.workos!;
  const FAILED = "Sign-in failed. Please try again.";

  app.get("/v1/auth/workos/start", async (c) => {
    // Started on an old host name (an app from before the Nov 16 domain move): start again on PUBLIC_URL, so the
    // flow's cookie is set on the host WorkOS returns to. Only listed aliases, so a server behind a proxy can't loop.
    const here = new URL(c.req.url);
    const host = here.hostname.toLowerCase();
    if (deps.publicUrlAliases?.includes(host) && host !== new URL(deps.publicUrl).hostname) {
      return c.redirect(`${deps.publicUrl}/v1/auth/workos/start${here.search}`, 302);
    }
    if (!(await deps.authLimiter.limit(`ip:${ip(c)}`))) return c.text("Too many attempts.", 429);
    const q = Start.safeParse(c.req.query());
    if (!q.success) return c.text(FAILED, 400);
    // Bind the flow to this browser: ASWebAuthenticationSession keeps cookies within its session, so a
    // WorkOS link crafted by someone else (via their own /start) reaches the victim without this cookie.
    const nonce = randomToken();
    setCookie(c, COOKIE, nonce, {
      path: COOKIE_PATH, httpOnly: true, sameSite: "Lax", secure: deps.publicUrl.startsWith("https://"), maxAge: 600,
    });
    const u = new URL("https://api.workos.com/user_management/authorize");
    u.search = new URLSearchParams({
      response_type: "code", client_id: w.clientId, provider: "authkit",
      redirect_uri: `${deps.publicUrl}/v1/auth/workos/callback`, state: encodeState({ ...q.data, nonce }),
    }).toString();
    return c.redirect(u.toString(), 302);
  });

  app.get("/v1/auth/workos/callback", async (c) => {
    if (!(await deps.authLimiter.limit(`ip:${ip(c)}`))) return c.text("Too many attempts.", 429);
    c.header("Cache-Control", "no-store");
    const appUrl = (k: string, v: string) => {
      const u = new URL(w.appRedirect);
      u.searchParams.set(k, v);
      return u.toString();
    };
    const err = c.req.query("error");
    if (err) return c.redirect(appUrl("error", err), 302);
    const code = c.req.query("code");
    const st = decodeState(c.req.query("state"));
    if (!code || !st || getCookie(c, COOKIE) !== st.nonce) return c.text(FAILED, 400);
    deleteCookie(c, COOKIE, { path: COOKIE_PATH });
    let parsed;
    try {
      const r = await w.fetch("https://api.workos.com/user_management/authenticate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ client_id: w.clientId, client_secret: w.apiKey, grant_type: "authorization_code", code }),
      });
      if (!r.ok) return c.text(FAILED, 502);
      parsed = WorkosUser.safeParse(await r.json());
    } catch {
      return c.text(FAILED, 502);
    }
    if (!parsed.success) return c.text(FAILED, 502);
    const { user } = parsed.data;
    let row = await deps.db.first<{ id: string }>("SELECT id FROM users WHERE external_id = ?", [user.id]);
    if (row) await deps.db.run("UPDATE users SET email = ? WHERE id = ?", [user.email, row.id]);
    else {
      row = { id: newId() };
      await deps.db.run(
        "INSERT INTO users (id, external_id, email, name, threshold_digest, threshold_urgent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [row.id, user.id, user.email, user.first_name || user.email.split("@")[0]!, NEW_USER_THRESHOLDS.digest, NEW_USER_THRESHOLDS.urgent, iso(deps.now())],
      );
    }
    const loginCode = randomToken();
    await deps.db.run(
      "INSERT INTO login_codes (code_hash, user_id, challenge, platform, name, expires_at, install_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [await sha256hex(loginCode), row.id, st.challenge, st.platform, st.name, iso(addMinutes(deps.now(), LOGIN_CODE_MINUTES)), st.install_id ?? null],
    );
    return c.redirect(appUrl("code", loginCode), 302);
  });

  app.post("/v1/auth/workos/token", async (c) => {
    if (!(await deps.authLimiter.limit(`ip:${ip(c)}`))) return c.json({ error: "rate_limited" }, 429);
    const b = await body(c, Token);
    if (!b) return c.json({ error: "invalid" }, 400);
    const hash = await sha256hex(b.code);
    const row = await deps.db.first<{ user_id: string; challenge: string; platform: "ios" | "android" | "windows" | "macos"; name: string; expires_at: string; install_id: string | null }>(
      "SELECT * FROM login_codes WHERE code_hash = ?", [hash]);
    if (!row || row.expires_at < iso(deps.now()) || b64url(await sha256(b.verifier)) !== row.challenge)
      return c.json({ error: "invalid_code" }, 400);
    // Atomic single use: of two concurrent requests, only the one that deletes the row gets a device.
    const n = await deps.db.run("DELETE FROM login_codes WHERE code_hash = ?", [hash]);
    if (n !== 1) return c.json({ error: "invalid_code" }, 400);
    c.header("Cache-Control", "no-store");
    const token = await createDevice(deps, row.user_id, { platform: row.platform, name: row.name, install_id: row.install_id ?? undefined });
    return c.json({ token });
  });
}
