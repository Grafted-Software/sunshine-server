import type { Hono } from "hono";
import { z } from "zod";
import type { Deps } from "./deps";
import { C, esc, FONT, h1, halo, logoUrl, type Tone } from "./email-layout";
import { confirmEmail, removedEmail } from "./emails";
import { body, type Env } from "./http";
import { getUser } from "./users";
import { iso, newId, randomToken } from "./util";

const MAX_PARTNERS = 5;
const INVITE_THROTTLE_MS = 24 * 3_600_000;
const Add = z.object({ email: z.email().max(254) });

export type Partner = { id: string; email: string; token: string };

export const activePartners = (deps: Deps, userId: string) =>
  deps.db.all<Partner>("SELECT id, email, token FROM partners WHERE user_id = ? AND status = 'active'", [userId]);

/** Base of every link in an email: `emailUrl`, else `publicUrl`. */
export const emailBase = (deps: Deps) => deps.emailUrl ?? deps.publicUrl;
export const stopUrl = (deps: Deps, token: string) => `${emailBase(deps)}/p/stop/${token}`;

export function partnerRoutes(app: Hono<Env>, deps: Deps) {
  app.get("/v1/partners", async (c) => {
    const items = await deps.db.all("SELECT id, email, status FROM partners WHERE user_id = ? ORDER BY email", [
      c.get("device").user_id,
    ]);
    return c.json({ items });
  });

  app.post("/v1/partners", async (c) => {
    const userId = c.get("device").user_id;
    const b = await body(c, Add);
    if (!b) return c.json({ error: "invalid" }, 400);
    const email = b.email.toLowerCase();
    const existing = await deps.db.first<{ id: string; status: string; invited_at: string | null }>(
      "SELECT id, status, invited_at FROM partners WHERE user_id = ? AND email = ?", [userId, email]);
    if (existing?.status === "active") return c.json({ id: existing.id, email, status: "active" }, 200);
    // One invite email per address per 24h, so the invite endpoint can't be used to spam someone.
    if (existing?.invited_at && deps.now().getTime() - Date.parse(existing.invited_at) < INVITE_THROTTLE_MS)
      return c.json({ error: "invite_throttled" }, 429);
    if (!existing) {
      const { n } = (await deps.db.first<{ n: number }>("SELECT COUNT(*) AS n FROM partners WHERE user_id = ?", [userId]))!;
      if (n >= MAX_PARTNERS) return c.json({ error: "too_many_partners" }, 409);
    }
    const id = existing?.id ?? newId();
    const token = randomToken();
    const at = iso(deps.now());
    if (existing) await deps.db.run("UPDATE partners SET status = 'pending', token = ?, invited_at = ? WHERE id = ?", [token, at, id]);
    else await deps.db.run("INSERT INTO partners (id, user_id, email, token, invited_at) VALUES (?, ?, ?, ?, ?)", [id, userId, email, token, at]);
    const user = await getUser(deps, userId);
    const ok = await deps.mail.send({ to: email, ...confirmEmail(user.name, `${emailBase(deps)}/p/confirm/${token}`, emailBase(deps)) });
    if (!ok) {
      // The invite never reached them, so don't start the 24h throttle. Put back the previous invited_at (NULL for a new row).
      await deps.db.run("UPDATE partners SET invited_at = ? WHERE id = ?", [existing?.invited_at ?? null, id]);
      return c.json({ error: "email_failed" }, 502);
    }
    return c.json({ id, email, status: "pending" }, 201);
  });

  app.delete("/v1/partners/:id", async (c) => {
    const userId = c.get("device").user_id;
    const p = await deps.db.first<Partner & { status: string }>(
      "SELECT id, email, token, status FROM partners WHERE id = ? AND user_id = ?", [c.req.param("id"), userId]);
    if (!p) return c.json({ error: "not_found" }, 404);
    if (p.status === "active") {
      const user = await getUser(deps, userId);
      const ok = await deps.mail.send({ to: p.email, ...removedEmail(user.name, emailBase(deps)) });
      if (!ok) return c.json({ error: "email_failed" }, 502);
    }
    await deps.db.run("DELETE FROM partners WHERE id = ?", [p.id]);
    return c.body(null, 204);
  });
}

/**
 * The partner's link pages, themed like the emails: cream page, white card with a status halo, the amber pill button,
 * then the logo and wordmark. The logo loads from this host, so a link on an alias host works too.
 */
const page = (tone: Tone, glyph: string, title: string, msg: string, button?: string) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
  `<meta name="color-scheme" content="light"><title>${esc(title)} · Sunshine</title>` +
  `<style>:root{color-scheme:light}body{margin:0;background:${C.bg};color:${C.ink};font-family:${FONT}}` +
  `.wrap{max-width:440px;margin:0 auto;padding:48px 16px}` +
  `.card{background:${C.card};border:1px solid ${C.line};border-radius:22px;padding:32px 28px;text-align:center}` +
  `.card p{margin:0;font-size:16px;line-height:1.5;color:${C.muted}}` +
  `button{display:block;width:100%;margin:24px 0 0;padding:13px 26px;border:0;border-radius:999px;background:${C.amber};` +
  `color:${C.ink};font:700 16px/1.2 ${FONT};cursor:pointer}button:active{opacity:.85}` +
  `.mark{display:flex;align-items:center;justify-content:center;gap:8px;margin-top:22px;font-size:15px;font-weight:700;` +
  `letter-spacing:.02em;color:${C.amberText}}.mark img{width:28px;height:28px;border-radius:7px}` +
  `@media (max-width:480px){.wrap{padding:28px 12px}.card{padding:28px 20px}}</style></head>` +
  `<body><div class="wrap"><div class="card">${halo(tone, glyph)}${h1(esc(title))}<p>${msg}</p>` +
  (button ? `<form method="post"><button type="submit">${esc(button)}</button></form>` : "") +
  `</div><div class="mark"><img src="${logoUrl("")}" alt="">sunshine</div></div></body></html>`;

const notFound = () => page("coral", "!", "Link not found", "This link is no longer valid.");

/** Public pages. GET shows a button, POST acts, so link scanners can't confirm or stop. */
export function partnerLinks(app: Hono<Env>, deps: Deps) {
  const find = async (token: string) =>
    deps.db.first<{ id: string; name: string }>(
      "SELECT p.id, u.name FROM partners p JOIN users u ON u.id = p.user_id WHERE p.token = ?", [token]);

  app.get("/p/confirm/:token", async (c) => {
    const p = await find(c.req.param("token"));
    if (!p) return c.html(notFound(), 404);
    return c.html(page("amber", "✓", "Accountability partner", `Confirm that you'll receive Sunshine reports for ${esc(p.name)}.`, "Confirm"));
  });
  app.post("/p/confirm/:token", async (c) => {
    const p = await find(c.req.param("token"));
    if (!p) return c.html(notFound(), 404);
    // Only a pending invite can be confirmed. A stopped partner's old link must not reactivate them.
    const n = await deps.db.run("UPDATE partners SET status = 'active' WHERE id = ? AND status = 'pending'", [p.id]);
    if (n === 0) return c.html(notFound(), 404);
    return c.html(page("sage", "✓", "Confirmed", `You'll now receive Sunshine reports for ${esc(p.name)}.`));
  });
  app.get("/p/stop/:token", async (c) => {
    const p = await find(c.req.param("token"));
    if (!p) return c.html(notFound(), 404);
    return c.html(page("amber", "!", "Stop reports", `Stop receiving Sunshine reports for ${esc(p.name)}?`, "Stop"));
  });
  app.post("/p/stop/:token", async (c) => {
    const p = await find(c.req.param("token"));
    if (!p) return c.html(notFound(), 404);
    await deps.db.run("UPDATE partners SET status = 'stopped' WHERE id = ?", [p.id]);
    return c.html(page("sage", "✓", "Stopped", `You won't receive Sunshine reports for ${esc(p.name)} anymore.`));
  });
}
