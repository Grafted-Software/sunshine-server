/**
 * The one HTML shell every Sunshine email uses. Email-client rules: table layout, inline styles (the <style> block is only
 * progressive enhancement), no JS, no SVG, no web fonts, no data: images. Every color is set explicitly, with bgcolor too,
 * so a client that forces dark mode can't leave text the same color as its background.
 * Callers escape user-supplied strings with `esc` before passing HTML in.
 */
export const C = {
  bg: "#FBF7F0", card: "#FFFFFF", line: "#E9E0D2", ink: "#1C1A17", muted: "#6E655A", chip: "#F4ECDD",
  amber: "#E8A33D", amberText: "#9A6312", sage: "#5E8A6C", coral: "#C25A3E", tile: "#F7F1E7", quietLine: "#DCD2C3",
};
export const FONT = `ui-rounded,'SF Pro Rounded',-apple-system,system-ui,'Segoe UI',Roboto,Helvetica,Arial,sans-serif`;

export const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

export const logoUrl = (base: string) => `${base}/email/logo.png?v=2`;
export const shieldUrl = (base: string) => `${base}/email/shield.png?v=2`;

/** Bulletproof button: the table cell carries the color, so it shows even where the link's padding is ignored. Full width. */
export const button = (href: string, label: string) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:16px 0 4px"><tr>` +
  `<td align="center" bgcolor="${C.amber}" style="background:${C.amber};border-radius:999px">` +
  `<a href="${esc(href)}" style="display:block;padding:13px 26px;font-family:${FONT};` +
  `font-size:16px;font-weight:700;line-height:1.2;color:${C.ink};text-decoration:none;border-radius:999px">${esc(label)}</a>` +
  `</td></tr></table>`;

/** The quiet button (white, thin outline), for secondary actions like Stop receiving these emails. */
export const quietButton = (href: string, label: string) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:12px auto 0"><tr>` +
  `<td bgcolor="${C.card}" style="background:${C.card};border:1px solid ${C.quietLine};border-radius:999px">` +
  `<a href="${esc(href)}" style="display:inline-block;padding:8px 18px;font-family:${FONT};font-size:13px;font-weight:700;` +
  `line-height:1.2;color:${C.ink};text-decoration:none;border-radius:999px">${esc(label)}</a></td></tr></table>`;

export type Tone = "amber" | "coral" | "sage";
const TONES: Record<Tone, [ring: string, fill: string, text: string]> = {
  amber: ["#FBEBD2", "#F6D9A9", C.amberText],
  coral: ["#F6DDD6", C.coral, "#FFFFFF"],
  sage: ["#DCE8DF", C.sage, "#FFFFFF"],
};

/**
 * The status halo that opens every email, like the app's page icons: a soft ring around a filled circle holding a
 * text glyph (✓, !, a count). Text, not an image, so it shows with images off.
 */
export const halo = (tone: Tone, glyph: string) => {
  const [ring, fill, text] = TONES[tone];
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 auto 14px"><tr>` +
    `<td align="center" valign="middle" width="68" height="68" bgcolor="${ring}" style="width:68px;height:68px;border-radius:34px;background:${ring}">` +
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 auto"><tr>` +
    `<td align="center" valign="middle" width="48" height="48" bgcolor="${fill}" style="width:48px;height:48px;border-radius:24px;background:${fill};` +
    `font-family:${FONT};font-size:24px;line-height:48px;font-weight:800;color:${text}">${glyph}</td></tr></table></td></tr></table>`;
};

/** Centered title under the halo. */
export const h1 = (html: string) =>
  `<h1 style="margin:0 0 6px;font-family:${FONT};font-size:22px;line-height:1.3;font-weight:800;color:${C.ink};text-align:center">${html}</h1>`;

/** The small muted line under the title (period, time, kind). */
export const sub = (html: string) =>
  `<p style="margin:0 0 16px;font-family:${FONT};font-size:14px;line-height:1.4;color:${C.muted};text-align:center">${html}</p>`;

export const p = (html: string, color = C.ink, extra = "") =>
  `<p style="margin:0 0 12px;font-family:${FONT};font-size:16px;line-height:1.5;color:${color};${extra}">${html}</p>`;

/**
 * A badge, like the app's: sentence case, one minimum width, text centered, at the right end of its row.
 * Uppercase section labels use `label`, not this.
 */
export const badge = (text: string, tone: Tone | "test") => {
  const bg = tone === "coral" ? "#F0CFC5" : tone === "sage" ? "#D4E2D8" : "#F7E3C2";
  return `<span style="display:inline-block;min-width:64px;padding:3px 10px;border-radius:999px;background:${bg};color:${C.ink};` +
    `font-family:${FONT};font-size:12px;font-weight:700;text-align:center;white-space:nowrap">${esc(text)}</span>`;
};

/** A small uppercase section label (Alerts, Issues). */
export const label = (text: string) =>
  `<p style="margin:18px 0 2px;font-family:${FONT};font-size:12px;font-weight:800;letter-spacing:.07em;text-transform:uppercase;color:${C.muted}">${esc(text)}</p>`;

/** One list row: a bold line with a muted line under it on the left, `right` (a badge or a value) at the right end. */
export const row = (main: string, detail: string, right: string) =>
  `<tr><td style="padding:11px 0;border-top:1px solid ${C.line};font-family:${FONT};vertical-align:middle">` +
  (main ? `<div style="font-size:15px;line-height:1.35;font-weight:700;color:${C.ink};word-break:break-word">${main}</div>` : "") +
  (detail ? `<div style="font-size:13px;line-height:1.4;color:${C.muted};margin-top:2px">${detail}</div>` : "") +
  `</td><td align="right" style="padding:11px 0 11px 12px;border-top:1px solid ${C.line};font-family:${FONT};font-size:15px;` +
  `font-weight:700;color:${C.ink};vertical-align:middle;white-space:nowrap;text-align:right">${right}</td></tr>`;

/**
 * One list item stacked in a single column, so nothing wraps beside anything else on a phone: its badges, a bold
 * title, then lines under it (the first in ink, the rest muted). HTML in, escaped by the caller.
 */
export const stackRow = (x: { badges: string[]; title: string; lines: string[]; lead?: boolean }) =>
  `<tr><td style="padding:14px 0;border-top:1px solid ${C.line};font-family:${FONT}">` +
  (x.badges.length ? `<div style="margin:0 0 6px;line-height:1">${x.badges.join(`<span style="display:inline-block;width:6px"></span>`)}</div>` : "") +
  `<div style="font-size:16px;line-height:1.35;font-weight:700;color:${C.ink};word-break:break-word">${x.title}</div>` +
  x.lines.map((l, i) => {
    const lead = i === 0 && x.lead !== false;
    return `<div style="margin-top:${lead ? 3 : 2}px;font-size:${lead ? 15 : 13}px;line-height:1.4;color:${lead ? C.ink : C.muted}">${l}</div>`;
  }).join("") +
  `</td></tr>`;

export const rows = (html: string) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse">${html}</table>`;

/** Count tiles: [number, label] side by side. */
export const tiles = (items: [number, string][]) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 4px"><tr>` +
  items.map(([n, t], i) =>
    `<td align="center" width="${Math.floor(100 / items.length)}%" style="padding:0 ${i < items.length - 1 ? 6 : 0}px 0 0">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" bgcolor="${C.tile}" ` +
    `style="background:${C.tile};border-radius:14px;padding:10px 4px;font-family:${FONT}">` +
    `<div style="font-size:22px;line-height:1.2;font-weight:800;color:${C.ink}">${n}</div>` +
    `<div style="font-size:12px;line-height:1.3;font-weight:700;color:${C.muted}">${esc(t)}</div></td></tr></table></td>`).join("") +
  `</tr></table>`;

/**
 * A small themed card (cream tile, amber title) for `layout`'s `above` slot: a title, an optional line of HTML, then
 * rows of [badge, what it means].
 */
export const guideCard = (title: string, intro: string, items: [string, string][], outro?: string) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>` +
  `<td bgcolor="${C.tile}" style="background:${C.tile};border:1px solid ${C.line};border-radius:18px;padding:16px 20px;font-family:${FONT}">` +
  `<p style="margin:0 0 6px;font-family:${FONT};font-size:15px;font-weight:800;color:${C.amberText}">${esc(title)}</p>` +
  (intro ? `<p style="margin:0 0 8px;font-family:${FONT};font-size:14px;line-height:1.45;color:${C.ink}">${intro}</p>` : "") +
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">` +
  items.map(([b, t]) =>
    `<tr><td valign="top" width="1%" style="padding:5px 10px 0 0;white-space:nowrap">${b}</td>` +
    `<td valign="top" style="padding:6px 0 0;font-family:${FONT};font-size:13px;line-height:1.4;color:${C.muted}">${t}</td></tr>`).join("") +
  `</table>` +
  (outro ? `<p style="margin:12px 0 0;padding-top:10px;border-top:1px solid ${C.line};font-family:${FONT};font-size:14px;line-height:1.45;color:${C.ink}">${outro}</p>` : "") +
  `</td></tr></table>`;

export function layout(x: {
  base: string; title: string; preheader: string; body: string; stopUrl?: string; replyName?: string | null; below?: string;
  /** A card above the main one (`guideCard`). */
  above?: string;
}) {
  const small = `font-family:${FONT};font-size:13px;line-height:1.5;color:${C.muted}`;
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light">` +
    `<title>${esc(x.title)}</title>` +
    `<style>:root{color-scheme:light}@media (max-width:600px){.sl-card{padding:24px 20px!important}.sl-outer{padding:20px 12px!important}}</style>` +
    `</head><body style="margin:0;padding:0;background:${C.bg};color:${C.ink}" bgcolor="${C.bg}">` +
    `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${C.bg}">${esc(x.preheader)}</div>` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${C.bg}" style="background:${C.bg}">` +
    `<tr><td align="center" class="sl-outer" style="padding:32px 16px">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px">` +
    (x.above ? `<tr><td style="padding:0 0 14px">${x.above}</td></tr>` : "") +
    `<tr><td class="sl-card" bgcolor="${C.card}" style="background:${C.card};border:1px solid ${C.line};border-radius:22px;padding:28px">${x.body}</td></tr>` +
    (x.below ? `<tr><td align="center" style="padding:20px 24px 0">${x.below}</td></tr>` : "") +
    `<tr><td align="center" style="padding:20px 12px 0;${small}">` +
    (x.replyName ? `<p style="margin:0;${small}">Reply to this email to reach ${esc(x.replyName)}.</p>` : "") +
    (x.stopUrl ? quietButton(x.stopUrl, "Stop receiving these emails") : "") +
    // The logo sits with the wordmark at the bottom, so the email opens on its status.
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:18px auto 0"><tr>` +
    `<td valign="middle" style="padding:0 8px 0 0"><img src="${esc(logoUrl(x.base))}" width="28" height="28" alt="" ` +
    `style="display:block;width:28px;height:28px;border:0;border-radius:7px"></td>` +
    `<td valign="middle" style="font-family:${FONT};font-size:15px;font-weight:700;letter-spacing:.02em;color:${C.amberText}">sunshine</td>` +
    `</tr></table>` +
    `</td></tr></table></td></tr></table></body></html>`
  );
}
