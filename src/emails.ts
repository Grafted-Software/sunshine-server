import { badge, button, C, esc, FONT, guideCard, h1, halo, label, layout, p, row, rows, shieldUrl, stackRow, sub, tiles } from "./email-layout";

export const fmt = (at: string, tz: string) =>
  new Intl.DateTimeFormat("en-US", {
    timeZone: tz, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  }).format(new Date(at));

export const pct = (score: number) => `${Math.round(score * 100)}%`;

/** A site or app name as the emails show it: a zero-width space after each dot, so mail apps don't turn
 *  "example.com" into a link a partner might tap. Text and HTML both; the app's Reports list gets `where` as is. */
export const unlink = (s: string) => s.replace(/\./g, ".\u200B");

/** A report's tier in words: urgent, or concerning (the "digest" tier, which waits for the next report). */
export const tierName = (tier: string) => (tier === "urgent" ? "urgent" : "concerning");

export const nApps = (n: number) => `${n} app${n === 1 ? "" : "s"}`;
export const APPS_OFF = "App blocking turned off";
export const appsRemovedLine = (m: number, k: number) => `Removed ${nApps(m - k)} from blocking (${m} → ${k})`;

/** The app's sensitivity presets (digest / urgent thresholds). Anything else is Custom. */
const PRESETS: [string, number, number][] = [["Low", 0.75, 0.95], ["Medium", 0.6, 0.9], ["High", 0.45, 0.8]];
const preset = (d: number, u: number) => PRESETS.find(([, pd, pu]) => pd === d && pu === u)?.[0] ?? "Custom";
export const sensitivityLine = (fd: number, fu: number, td: number, tu: number) => {
  const to = preset(td, tu);
  return `Sensitivity changed from ${preset(fd, fu)} to ${to}${to === "Custom" ? ` (alerts at ${pct(td)}, urgent at ${pct(tu)})` : ""}`;
};

/**
 * Change lines a report shows as issues; every other change line (sharing on/off, additions, time zone, digest time,
 * test mode, "Signed in again" after a reinstall) is left out. Returns the line to show, or null. Old "Thresholds changed from 0.60/0.90 to …"
 * lines still waiting in a user's settings_changes are reworded as sensitivity lines, and "Signed out of Soulair" (the name
 * until Nov 16) as "Signed out of Sunshine".
 */
export function issueLine(t: string): string | null {
  const old = /^Thresholds changed from ([\d.]+)\/([\d.]+) to ([\d.]+)\/([\d.]+)$/.exec(t);
  if (old) return sensitivityLine(...(old.slice(1).map(Number) as [number, number, number, number]));
  if (t === "Signed out of Soulair") return "Signed out of Sunshine";
  return t === "Safari monitoring turned off" || t === "Windows monitoring turned off" || t === "Mac monitoring turned off" || t === "Android monitoring turned off" || t === APPS_OFF || t === "Signed out of Sunshine" ||
    /^(Removed \d+ apps? from blocking|Screen Time access revoked|Sensitivity changed|Device removed|Device re-registered)/.test(t) ? t : null;
}

export const footer = (stopUrl: string, replyName: string | null) =>
  [
    replyName ? `Reply to this email to reach ${replyName}.` : "",
    stopUrl ? `Stop receiving these emails: ${stopUrl}` : "",
  ].filter(Boolean).join("\n");

export const confirmEmail = (name: string, confirmUrl: string, base: string) => {
  const subject = `${name} asked you to be their accountability partner`;
  const n = esc(name);
  return {
    subject,
    text: [
      `${name} uses Sunshine, an accountability app, and would like you to receive their reports:`,
      "a regular summary, plus an email right away if something serious is flagged.",
      "",
      `Confirm here: ${confirmUrl}`,
      "",
      "If you don't want this, ignore this email and you won't receive anything.",
    ].join("\n"),
    html: layout({
      base, title: subject, preheader: `Confirm to receive ${name}'s Sunshine reports.`,
      // The sun as text (U+2600 with the text variant selector), not the color emoji.
      body: halo("amber", "&#9728;&#65038;") + h1(`${n} asked you to be their accountability partner`) +
        p(`${n} uses Sunshine, an accountability app, and would like you to receive their reports: a regular summary, plus an email right away if something serious is flagged.`, C.ink, "margin:10px 0 4px;text-align:center") +
        button(confirmUrl, "Confirm") +
        p("If you don't want this, ignore this email and you won't receive anything.", C.muted, "margin:14px 0 0;font-size:14px;text-align:center"),
    }),
  };
};

/** A teen's first invite: only a parent or guardian can say yes to it. */
export const guardianEmail = (name: string, confirmUrl: string, base: string) => {
  const subject = `${name} needs a parent or guardian to say yes to Sunshine`;
  const n = esc(name);
  const lead = " is under 18 and wants to use Sunshine, a free accountability app. A parent or guardian needs to agree first and receive the reports: a regular summary, plus an email right away if something serious is flagged.";
  const rest = "If you aren't their parent or guardian, or you don't want this, ignore this email. Nothing is reported until you confirm.";
  return {
    subject,
    text: [`${name}${lead}`, "", `Read more and confirm here: ${confirmUrl}`, "", rest].join("\n"),
    html: layout({
      base, title: subject, preheader: `Confirm that you're ${name}'s parent or guardian.`,
      body: halo("amber", "&#9728;&#65038;") + h1(`${n} needs a parent or guardian to say yes`) +
        p(`${n}${lead}`, C.ink, "margin:10px 0 4px;text-align:center") +
        button(confirmUrl, "Read and confirm") +
        p(rest, C.muted, "margin:14px 0 0;font-size:14px;text-align:center"),
    }),
  };
};

const notice = (base: string, subject: string, lead: string, rest: string) => ({
  subject,
  text: `${lead}\n${rest}`,
  html: layout({
    base, title: subject, preheader: lead,
    body: halo("amber", "i") + h1(esc(subject)) + p(esc(lead), C.ink, "margin:10px 0 8px;text-align:center") +
      p(esc(rest), C.muted, "margin:0;text-align:center;font-size:15px"),
  }),
});

export const removedEmail = (name: string, base: string) =>
  notice(base, `${name} removed you as an accountability partner`, `${name} removed you as an accountability partner in Sunshine.`,
    "You won't receive their reports anymore. If this is unexpected, it may be worth checking in with them.");

export const deletedEmail = (name: string, base: string) =>
  notice(base, `${name} deleted their Sunshine account`, `${name} deleted their Sunshine account, so you won't receive their reports anymore.`,
    "If this is unexpected, it may be worth checking in with them.");

/** The device that saw it, when known: a Windows PC's alerts said "Screen share" until Nov 3. */
type Seen = { source: string; channel?: string; platform?: string | null };
/**
 * The name of an always-on client's screen channel (Windows, Mac from Dec 7, Android from Dec 9); null on an iPhone,
 * whose screen share stops on its own. Android monitors through an accessibility service that stays on, so turning it
 * off is deliberate, as on a computer.
 */
export const computer = (platform?: string | null) =>
  platform === "windows" ? "Windows" : platform === "macos" ? "Mac" : platform === "android" ? "Android" : null;
export const where = (e: Seen) => {
  const pc = computer(e.platform);
  return e.channel === "safari" ? `Safari — ${e.source}` : pc ? `${pc} — ${e.source}` : e.source;
};

/** HTML rows: the site or app, with how it was seen under it. */
const channelName = (e: { channel?: string; platform?: string | null }) =>
  e.channel === "safari" ? "Safari" : computer(e.platform) ?? "Screen share";

/** What decided an alert (`EventContext`, stored as `cause` … `agreement`; none from older apps). */
type Context = {
  category: string; cause?: string | null; detail?: string | null; found?: string | null; looks?: number | null; agreement?: string | null;
  shielded?: number | null;
};

/** Under an alert that Sunshine Shield covered (the owner's words, Dec 17). */
/** Under a shielded alert: the Shield mark, a title, and the owner's note as one line (Dec 18). */
const shieldBox = (base: string, name: string) =>
  `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 2px;width:100%;border-collapse:separate;background:#E8F2EC;border-radius:14px">` +
  `<tr><td style="padding:12px 0 12px 14px;width:28px;vertical-align:top"><img src="${shieldUrl(base)}" width="28" height="34" alt="" style="display:block;border:0"></td>` +
  `<td style="padding:11px 14px 12px 12px;font-family:${FONT};font-size:13px;line-height:1.45;color:${C.ink}">` +
  `<div style="font-weight:700;font-size:14px">Covered automatically</div><div>${esc(shieldNote(name))}</div></td></tr></table>`;

export const shieldNote = (name: string) =>
  `Sunshine Shield automatically blocked all screens and audio during this event until the content was gone. But we still recommend checking in with ${name}.`;
const SUGGESTIVE: Record<string, string> = { swimwear: "swimwear", underwear: "underwear", revealing: "revealing clothing" };
const FOUND: Record<string, string> = {
  image: "in an image", video: "in a video", page_text: "in the page text", address: "in the site address", screen: "on screen",
  screen_text: "in text on screen", window_title: "in a window title", search: "in a search",
};

/** Plain words for what was flagged, so a false alarm reads as one: a listed word in an article isn't "sexual
 *  content", and swimwear isn't explicit. Older apps send no context: "sexual content", as before. */
export const what = (e: Context) => {
  if (e.category === "test") return "test mode (dog picture)";
  const found = (e.found && FOUND[e.found]) ? ` ${FOUND[e.found]}` : "";
  switch (e.cause) {
    case "explicit": return `explicit content${found}`;
    case "suggestive": return `${SUGGESTIVE[e.detail ?? ""] ?? "suggestive content"}${found}`;
    case "nudity_check": return `possible nudity (Apple's check)${found}`;
    case "keyword": return `${e.detail ? `the listed word "${e.detail.replace(/\*$/, "")}"` : "a listed word"}${found}`;
    default: return "sexual content";
  }
};

/** How strong the evidence was: seen once or confirmed on a second look, and for images whether two independent
 *  models agreed. Empty when the app didn't say. The app's Reports list shows it; the emails don't (Nov 5). */
export const evidence = (e: Context) => [
  e.looks === 2 ? "confirmed on a second look" : e.looks === 1 ? "seen once" : "",
  e.agreement === "two_models" ? "two models agreed" : e.agreement === "one_model" ? "flagged by one model" : "",
].filter(Boolean).join(", ");

/** How sure a score is, in words: the bands follow the sensitivity levels' cut-offs (Medium reports from 60%,
 *  High's urgent is 80%, Low's 95%). */
export const sureness = (score: number) =>
  score >= 0.95 ? "almost certain" : score >= 0.8 ? "very likely" : score >= 0.6 ? "likely" : "possible, not certain";

/** The score as a percentage, with what it means in words, only where it's a model's score; a listed word, Apple's
 *  check and test mode score a fixed number, which would read as a certainty it isn't. */
export const confidence = (e: Context & { score: number }) =>
  e.category !== "test" && (e.cause == null || e.cause === "explicit" || e.cause === "suggestive")
    ? `${sureness(e.score)} (${pct(e.score)} confidence)` : "";

/** Under alerts with a confidence, what the percentage is. */
export const CONFIDENCE_NOTE = "Confidence is how sure Sunshine's detection was that it saw what's described.";

export const urgentEmail = (x: Context & {
  name: string; tz: string; at: string; source: string; channel?: string; platform?: string | null; score: number; stopUrl: string; replyName: string | null; base: string;
}) => {
  const test = x.category === "test";
  const subject = `${test ? "[TEST] " : ""}Sunshine alert for ${x.name}`;
  const rows_: [string, string][] = [
    ["When", fmt(x.at, x.tz)], ["Where", unlink(where(x))], ["What", what(x)],
    ...(confidence(x) ? [["How sure", confidence(x)] as [string, string]] : []),
  ];
  return {
    subject,
    text: [`Sunshine flagged something on ${x.name}'s device.`, "", ...rows_.map(([k, v]) => `${k}: ${v}`),
      ...(confidence(x) ? ["", CONFIDENCE_NOTE] : []), "", footer(x.stopUrl, x.replyName)].join("\n"),
    html: layout({
      base: x.base, title: subject, preheader: `${unlink(where(x))} · ${fmt(x.at, x.tz)}`, stopUrl: x.stopUrl, replyName: x.replyName,
      body: halo("coral", "!") + h1(`Sunshine flagged something on ${esc(x.name)}'s device`) +
        sub(`Urgent alert · ${esc(fmt(x.at, x.tz))}`) +
        (test ? `<p style="margin:-6px 0 14px;text-align:center">${badge("Test", "test")}</p>` : "") +
        rows(rows_.slice(1).map(([k, v]) => row("", esc(k), esc(v.charAt(0).toUpperCase() + v.slice(1)))).join("")) +
        (confidence(x) ? p(CONFIDENCE_NOTE, C.muted, "margin:12px 0 0;font-size:13px;text-align:center") : ""),
    }),
  };
};

/** Under an all-clear report, one of the app's Home verses (KJV), chosen by the report's end date. */
const VERSES: [string, string][] = [
  ["And the peace of God, which passeth all understanding, shall keep your hearts and minds through Christ Jesus.", "Philippians 4:7"],
  ["Now the God of hope fill you with all joy and peace in believing, that ye may abound in hope, through the power of the Holy Ghost.", "Romans 15:13"],
  ["For God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life.", "John 3:16 (KJV)"],
];

type DigestEvent = Context & {
  at: string; source: string; channel?: string; platform?: string | null; tier: string; score: number;
  /** When the user marked it as a false alarm; null or missing when not marked. */
  false_alarm_at?: string | null;
};
export type Issue = { at: string | null; text: string };

const MAX_LISTED = 50;

export const hm = (min: number) => `${Math.floor(min / 60)}h ${min % 60}m`;

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** "How to interpret this report", at the top of every report: what each badge and the percentage mean.
 *  Text lines and the HTML card say the same. */
export const interpret = (name: string) => ({
  title: "How to interpret this report",
  levels: [
    ["Urgent", "coral", "Very likely explicit. You were emailed right away."],
    ["Concerning", "amber", "Possibly inappropriate, so it's listed here for you to talk through."],
    ["Issue", "amber", "Something was turned off or a setting changed."],
    ["False alarm", "sage", `${name} says Sunshine got this one wrong.`],
  ] as [string, "coral" | "amber" | "sage", string][],
  confidence: "The percentage is how sure Sunshine was. Lower ones can be false alarms.",
  // The user's own copy.
  encourage: `We encourage you to have frequent and open communication with ${name} about anything concerning. It will benefit them to know you are engaged and by their side. It takes courage to expose their phone activity to you, and that trust should be guarded and encouraged.`,
});

/**
 * Alerts and issues only (digest.ts picks the issues), with the user's false-alarm marks: on an alert in this report,
 * made before the report went out. No alerts, test events or issues = an "All clear" report.
 */
export const digestEmail = (x: {
  name: string; tz: string; freq: string; start: string; end: string;
  events: DigestEvent[]; issues: Issue[]; stopUrl: string; replyName: string | null; base: string;
  /** Every device by kind with its monitoring status (offs.ts `deviceStatus`). Shown in every report, all clear too. */
  devices?: { label: string; status: string }[];
}) => {
  const real = x.events.filter((e) => e.category !== "test");
  const tests = x.events.filter((e) => e.category === "test");
  const urgent = real.filter((e) => e.tier === "urgent").length;
  const falseAlarms = real.filter((e) => e.false_alarm_at).length;
  const period = `${fmt(x.start, x.tz)} – ${fmt(x.end, x.tz)}`;
  const clear = !x.events.length && !x.issues.length;
  const parts = [real.length && plural(real.length, "alert"), x.issues.length && plural(x.issues.length, "issue"), tests.length && plural(tests.length, "test event")]
    .filter(Boolean).join(", ");
  const markedBy = `marked as a false alarm by ${x.name}`;
  const subject = clear ? `${x.name}'s report: all clear` : `${x.name}'s ${x.freq} report: ${parts || "no alerts"}`;
  const more = (n: number) => (n > MAX_LISTED ? `…and ${n - MAX_LISTED} more` : "");
  const line = (e: DigestEvent) => {
    const score = confidence(e) ? `, ${confidence(e)}` : "";
    // An older app's alert has no context: its line stays as it was.
    const said = e.cause ? `  ${what(e)}` : "";
    return `  ${fmt(e.at, x.tz)}  ${unlink(where(e))}${said}  ${tierName(e.tier)}${score}${e.false_alarm_at ? ` — ${markedBy}` : ""}` +
      (e.shielded ? `\n    Shielded: ${shieldNote(x.name)}` : "");
  };
  const issue = (i: Issue) => (i.at ? `${fmt(i.at, x.tz)}: ${i.text}` : i.text);
  const list = <T>(a: T[], f: (v: T) => string) => [...a.slice(0, MAX_LISTED).map(f), ...(more(a.length) ? [`  ${more(a.length)}`] : [])];

  const guide = interpret(x.name);
  const out = [`${x.name}'s Sunshine report`, period, "",
    `${guide.title}:`, ...guide.levels.map(([l, , t]) => `  ${l}: ${t}`), `  ${guide.confidence}`, "", `  ${guide.encourage}`, ""];
  const clearLines = ["All clear", `No alerts or issues for ${x.name} ${x.freq === "weekly" ? "this week" : "today"}.`, "Let them know they're doing a good job."];
  if (clear) out.push(`✓ ${clearLines[0]}`, clearLines[1]!, clearLines[2]!);
  else {
    out.push(real.length ? `Alerts: ${urgent} urgent, ${real.length - urgent} concerning${falseAlarms ? `, ${falseAlarms} marked as ${falseAlarms === 1 ? "a false alarm" : "false alarms"}` : ""}` : "No alerts.",
      ...list(real, line));
    if (tests.length) out.push("", `Test mode events: ${tests.length}`, ...list(tests, line));
    if (x.issues.length) out.push("", "Issues:", ...list(x.issues, (i) => `  ${issue(i)}`));
  }
  if (x.devices?.length) out.push("", "Devices:", ...x.devices.map((d) => `  ${d.label}: ${d.status}`));
  out.push("", footer(x.stopUrl, x.replyName));

  // HTML mirrors the text: a status halo and title, count tiles, then one row per alert or issue with its badge.
  const moreRow = (n: number) => (more(n) ? row("", esc(more(n)), "") : "");
  // Each alert stacked in one column (badges, site, what, where and when, how sure, the mark), so it reads on a phone.
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  const events = (a: DigestEvent[]) =>
    rows(a.slice(0, MAX_LISTED).map((e) => stackRow({
      badges: [
        e.category === "test" ? badge("Test", "test") : e.tier === "urgent" ? badge("Urgent", "coral") : badge("Concerning", "amber"),
        e.shielded ? badge("Shielded", "sage") : "",
        e.false_alarm_at ? badge("False alarm", "sage") : "",
      ].filter(Boolean),
      title: esc(unlink(e.source)),
      lines: [
        e.cause ? esc(cap(what(e))) : "",
        esc(`${channelName(e)} · ${fmt(e.at, x.tz)}`),
        confidence(e) ? esc(cap(confidence(e))) : "",
        e.shielded ? shieldBox(x.base, x.name) : "",
        e.false_alarm_at ? `<span style="color:${C.ink};font-weight:700">${esc(cap(markedBy))}</span>` : "",
      ].filter(Boolean),
    })).join("") + moreRow(a.length));
  const title = `${esc(x.name)}'s ${esc(x.freq)} report`;
  let body: string;
  let below: string | undefined;
  if (clear) {
    body = halo("sage", "&#10003;") + h1(clearLines[0]!) + sub(`${title} · ${esc(period)}`) +
      p(esc(clearLines[1]!), C.ink, "margin:0 0 6px;text-align:center") + p(clearLines[2]!, C.muted, "margin:0;text-align:center");
    const [verse, ref] = VERSES[Math.floor(Date.parse(x.end) / 86_400_000) % VERSES.length]!;
    below = `<p style="margin:0;font-family:Georgia,'Times New Roman',serif;font-style:italic;font-size:14px;line-height:1.5;color:${C.muted}">${verse}</p>` +
      `<p style="margin:4px 0 0;font-family:${FONT};font-size:12px;color:${C.muted}">~ ${ref}</p>`;
  } else {
    body = halo("amber", String(real.length + x.issues.length || tests.length)) + h1(title) + sub(esc(period)) +
      tiles([[urgent, "Urgent"], [real.length - urgent, "Concerning"], [x.issues.length, x.issues.length === 1 ? "Issue" : "Issues"]]);
    body += label("Alerts") + (real.length ? events(real) : p("No alerts.", C.muted, "margin:6px 0 0;font-size:15px"));
    if (tests.length) body += label("Test mode events") + events(tests);
    if (x.issues.length)
      body += label("Issues") + rows(x.issues.slice(0, MAX_LISTED).map((i) =>
        stackRow({ badges: [badge("Issue", "amber")], title: esc(i.text), lines: i.at ? [esc(fmt(i.at, x.tz))] : [], lead: false })).join("") +
        moreRow(x.issues.length));
  }
  if (x.devices?.length)
    body += label("Devices") + rows(x.devices.map((d) => stackRow({ badges: [], title: esc(d.label), lines: [esc(d.status)], lead: false })).join(""));
  return {
    subject, text: out.join("\n"),
    html: layout({
      base: x.base, title: subject, preheader: clear ? clearLines[1]! : parts, body, below,
      above: guideCard(guide.title, "", [
        ...guide.levels.map(([l, tone, t]) => [badge(l, tone), esc(t)] as [string, string]),
        [`<span style="display:inline-block;min-width:64px;font-family:${FONT};font-size:13px;font-weight:800;color:${C.ink};text-align:center">%</span>`, esc(guide.confidence)],
      ], esc(guide.encourage)), stopUrl: x.stopUrl, replyName: x.replyName }),
  };
};

export const offEmail = (x: {
  name: string; tz: string; at: string; what: string; subject?: string; stopUrl: string; replyName: string | null; base: string;
}) => {
  const subject = `${x.name} ${x.subject ?? "turned off monitoring"}`;
  const lead = `${x.name} ${x.what} on ${fmt(x.at, x.tz)}.`;
  return {
    subject,
    text: [lead, "", footer(x.stopUrl, x.replyName)].join("\n"),
    html: layout({
      base: x.base, title: subject, preheader: lead, stopUrl: x.stopUrl, replyName: x.replyName,
      body: halo("coral", "!") + h1(esc(subject)) + sub(`Monitoring change · ${esc(fmt(x.at, x.tz))}`) +
        p(esc(lead), C.ink, "margin:0;text-align:center"),
    }),
  };
};
