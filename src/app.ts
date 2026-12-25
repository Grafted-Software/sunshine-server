import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { accountRoutes, lostSignInRoute } from "./account";
import { ageRoutes, ageRulesRoute } from "./age";
import { alertRoutes } from "./alerts";
import { CAPTURE_MAX_BODY, CAPTURE_PATH, captureRoutes } from "./captures";
import { localAuth } from "./auth-local";
import { workosAuth } from "./auth-workos";
import type { Deps } from "./deps";
import { bearer, type Env } from "./http";
import { reportRoutes } from "./digest";
import { monitoringRoutes } from "./monitoring";
import { partnerLinks, partnerRoutes } from "./partners";
import { EMAIL_LOGO_PNG_B64, EMAIL_SHIELD_PNG_B64 } from "./email-logo";
import { safariCheck } from "./safari-check";
import { siteRoutes } from "./site";
import { modelRoutes } from "./models";
import { settingsRoutes } from "./settings";
import { syncRoutes } from "./sync";

const EMAIL_LOGO = Uint8Array.from(atob(EMAIL_LOGO_PNG_B64), (ch) => ch.charCodeAt(0));
const EMAIL_SHIELD = Uint8Array.from(atob(EMAIL_SHIELD_PNG_B64), (ch) => ch.charCodeAt(0));

export function createApp(deps: Deps) {
  const app = new Hono<Env>();

  const tooLarge = { onError: (c: Context) => c.json({ error: "too_large" }, 413) };
  const small = bodyLimit({ maxSize: 1024 * 1024, ...tooLarge });
  // A developer's flagged capture (`captures.ts`) is a JPEG: the one route allowed a bigger body.
  const capture = bodyLimit({ maxSize: CAPTURE_MAX_BODY, ...tooLarge });
  app.use((c, next) => (c.req.path === CAPTURE_PATH ? capture : small)(c, next));

  app.use(async (c, next) => {
    c.set("clientIp", deps.clientIp(c));
    await next();
  });

  app.use(async (c, next) => {
    const t = Date.now();
    await next();
    deps.log({ route: c.req.routePath, method: c.req.method, status: c.res.status, ms: Date.now() - t });
  });

  app.onError((err, c) => {
    deps.log({ route: c.req.routePath, error: err.name });
    return c.json({ error: "internal" }, 500);
  });

  app.get("/v1/info", (c) =>
    c.json({ mode: deps.mode, auth: deps.mode === "managed" ? "workos" : "local", version: deps.version }));

  if (deps.mode === "self") localAuth(app, deps);
  else workosAuth(app, deps);
  partnerLinks(app, deps);
  safariCheck(app, deps);
  siteRoutes(app, deps);
  // Public: the logo every HTML email loads (PUBLIC_URL + /email/logo.png). Regenerate with `bun run email-logo`.
  app.get("/email/logo.png", (c) =>
    c.body(EMAIL_LOGO, 200, { "Content-Type": "image/png", "Cache-Control": "public, max-age=31536000, immutable" }));
  // The Shield mark beside a shielded alert in the report.
  app.get("/email/shield.png", (c) =>
    c.body(EMAIL_SHIELD, 200, { "Content-Type": "image/png", "Cache-Control": "public, max-age=31536000, immutable" }));

  lostSignInRoute(app, deps); // public: the device has no token left
  ageRulesRoute(app, deps); // public: asked before sign-in
  app.use("/v1/*", bearer(deps));
  accountRoutes(app, deps);
  ageRoutes(app, deps);
  partnerRoutes(app, deps);
  settingsRoutes(app, deps);
  modelRoutes(app, deps);
  syncRoutes(app, deps);
  monitoringRoutes(app, deps);
  reportRoutes(app, deps);
  alertRoutes(app, deps);
  captureRoutes(app, deps);

  return app;
}
