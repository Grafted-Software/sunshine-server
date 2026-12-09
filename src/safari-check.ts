import type { Hono } from "hono";
import type { Deps } from "./deps";
import type { Env } from "./http";

/**
 * Public Safari setup page: GET /safari-check (no auth, no JS, no external resources).
 * The app opens it in Safari during onboarding. Loading it in a regular tab is
 * the regular-tab half of the setup proof (the extension pings from any page);
 * it tells the user to open a Private tab (or on a Mac, `?on=mac`, a private window) next. It never talks to the app.
 */
const CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

// Sunshine's app palette: cream and amber, sage for done; dark mode mirrors the app's dark tokens.
const CSS = `
:root{--bg:#FBF7F0;--card:#FFFFFF;--ink:#1C1A17;--muted:#6E655A;--line:#E9E0D2;--amber:#E8A33D;--amber-text:#9A6312;--sage:#5E8A6C;--chip:#F4ECDD;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--bg:#1C1A17;--card:#26231F;--ink:#F3EDE3;--muted:#A99F92;--line:#3A352F;--amber:#F0B457;--amber-text:#F0B457;--sage:#7FA58B;--chip:#332E28;color-scheme:dark}}
*{box-sizing:border-box}
html{background:var(--bg)}
body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:20px;
  padding:48px max(20px,env(safe-area-inset-right)) 48px max(20px,env(safe-area-inset-left));
  font:17px/1.5 ui-rounded,"SF Pro Rounded",-apple-system,system-ui,sans-serif;color:var(--ink);background:var(--bg);-webkit-font-smoothing:antialiased}
.sun{width:64px;height:64px;color:var(--amber)}
.card{width:100%;max-width:440px;background:var(--card);border:1px solid var(--line);border-radius:22px;padding:28px 24px;display:flex;flex-direction:column;gap:16px;box-shadow:0 1px 2px rgba(28,26,23,.04),0 8px 24px rgba(28,26,23,.06)}
h1{margin:0;font-size:28px;font-weight:700;letter-spacing:-.01em;text-align:center}
.lead{margin:0;font-size:20px;font-weight:700;text-align:center;color:var(--amber-text)}
ol{margin:0;padding:0;list-style:none;display:flex;flex-direction:column;gap:10px;counter-reset:step}
ol li{counter-increment:step;display:flex;align-items:center;gap:12px;padding:14px 16px;border-radius:14px;background:var(--chip);font-weight:600}
ol li::before{content:counter(step);flex:none;width:26px;height:26px;border-radius:50%;background:var(--amber);color:#1C1A17;font-size:14px;font-weight:800;display:grid;place-items:center}
.brand{margin:0;font-size:15px;font-weight:600;letter-spacing:.02em;color:var(--amber-text)}`;

const SUN =
  `<svg class="sun" viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" aria-hidden="true">` +
  `<circle cx="32" cy="32" r="11" fill="currentColor" stroke="none"/>` +
  `<path d="M32 6v7M32 51v7M6 32h7M51 32h7M13.6 13.6l5 5M45.4 45.4l5 5M13.6 50.4l5-5M45.4 18.6l5-5"/></svg>`;

// iOS by default; the Mac app opens `?on=mac` (Dec 7), where a private window is Shift-Command-N.
const STEPS = {
  ios: ["Tap the tabs button", "Tap Private, then load any page", "Return to Sunshine"],
  mac: ["Press Shift-Command-N", "Load any page in the private window", "Return to Sunshine"],
};
const LEAD = { ios: "Open a private tab next", mac: "Open a private window next" };

export function safariCheck(app: Hono<Env>, _deps: Deps) {
  const page = (on: "ios" | "mac") =>
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">` +
    `<title>Safari setup</title><style>${CSS}</style><body>${SUN}<main class="card"><h1>Safari setup</h1>` +
    `<p class="lead">${LEAD[on]}</p>` +
    `<ol>${STEPS[on].map((s) => `<li>${s}</li>`).join("")}</ol>` +
    `</main><p class="brand">sunshine</p>`;
  const html = { ios: page("ios"), mac: page("mac") };
  app.get("/safari-check", (c) => {
    c.header("Cache-Control", "no-store");
    c.header("Content-Security-Policy", CSP);
    return c.html(html[c.req.query("on") === "mac" ? "mac" : "ios"]);
  });
}
