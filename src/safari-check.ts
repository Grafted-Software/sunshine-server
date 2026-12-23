import type { Hono } from "hono";
import type { Deps } from "./deps";
import type { Env } from "./http";

/**
 * Public Safari setup page: GET /safari-check (no auth, no JS, no external resources). The app opens it in Safari
 * during onboarding, and it never talks to the app or the server.
 *
 * `?v=2` (the apps from Dec 23) says whether Safari is monitored. Sunshine's Safari extension answers on the page: its
 * content script sets `data-sunshine` on `<html>`, "on", or "private-off" while Allow in Private Browsing is off, and
 * the styles show the line for it. It answers only on the server the device is signed in to. After 8 s without an
 * answer the page says that Sunshine can't see it.
 *
 * Without it, the older apps' page: they also need a page in a Private tab (on a Mac, `?on=mac`, a private window), and
 * this one says to open that next.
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

// Every state is stacked in one place and one is visible, so nothing moves when the answer comes.
const ANSWER_CSS = `
.states{display:grid}
.states>*{grid-area:1/1;visibility:hidden}
.icons>*{justify-self:center;width:64px;height:64px}
.wait{color:var(--amber)}
.on{color:var(--sage)}
.missing,.private-off{color:var(--amber)}
.card .states>*{display:flex;flex-direction:column;justify-content:center;gap:8px;color:var(--ink);text-align:center}
.card p{margin:0;color:var(--muted)}
.back{visibility:hidden;display:block;padding:15px;border-radius:999px;background:var(--amber);color:#1C1A17;font-weight:700;text-align:center;text-decoration:none}
html:not([data-sunshine]) .wait{visibility:visible;animation:hide 0s 8s forwards}
html:not([data-sunshine]) :is(.missing,.back){animation:show 0s 8s forwards}
html[data-sunshine="on"] :is(.on,.back),html[data-sunshine="private-off"] :is(.private-off,.back){visibility:visible}
@keyframes hide{to{visibility:hidden}}
@keyframes show{to{visibility:visible}}`;

const CHECK =
  `<svg class="on" viewBox="0 0 64 64" fill="none" aria-hidden="true"><circle cx="32" cy="32" r="28" fill="currentColor"/>` +
  `<path d="M20 33l8.5 8.5L45 25" stroke="var(--card)" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

const ANSWERS = [
  ["wait", "Checking Safari…", ""],
  ["on", "Safari is monitored", ""],
  ["private-off", "Almost there", "Allow in Private Browsing is still off."],
  ["missing", "Sunshine can’t see this page", "Check the three steps in Sunshine again."],
];

export function safariCheck(app: Hono<Env>, _deps: Deps) {
  const page = (body: string, css = "") =>
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">` +
    `<title>Safari setup</title><style>${CSS}${css}</style><body>${body}<p class="brand">sunshine</p>`;
  const steps = (on: "ios" | "mac") =>
    page(
      `${SUN}<main class="card"><h1>Safari setup</h1><p class="lead">${LEAD[on]}</p>` +
        `<ol>${STEPS[on].map((s) => `<li>${s}</li>`).join("")}</ol></main>`,
    );
  const sun = (state: string) => SUN.replace(`class="sun"`, `class="${state}"`);
  const answer = page(
    `<div class="states icons">${sun("wait")}${CHECK}${sun("private-off")}${sun("missing")}</div>` +
      `<main class="card"><div class="states" role="status">` +
      ANSWERS.map(([state, title, line]) => `<div class="${state}"><h1>${title}</h1>${line && `<p>${line}</p>`}</div>`).join("") +
      `</div><a class="back" href="sunshine://safari-check">Return to Sunshine</a></main>`,
    ANSWER_CSS,
  );
  const older = { ios: steps("ios"), mac: steps("mac") };
  app.get("/safari-check", (c) => {
    c.header("Cache-Control", "no-store");
    c.header("Content-Security-Policy", CSP);
    if (c.req.query("v") === "2") return c.html(answer);
    return c.html(older[c.req.query("on") === "mac" ? "mac" : "ios"]);
  });
}
