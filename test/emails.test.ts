import { expect, test } from "bun:test";
import { CONFIDENCE_NOTE, confirmEmail, deletedEmail, digestEmail, issueLine, offEmail, removedEmail, sensitivityLine, urgentEmail } from "../src/emails";
import { setup } from "./helpers";

const base = "https://sun.test";
const common = { tz: "UTC", stopUrl: `${base}/p/stop/tok`, replyName: null, base };
const at = "2026-10-20T12:00:00.000Z";
const ev = { at, source: "evil.com", channel: "safari", tier: "urgent", score: 0.87, category: "sexual" };
const all = (name: string) => ({
  confirm: confirmEmail(name, `${base}/p/confirm/tok`, base),
  removed: removedEmail(name, base),
  deleted: deletedEmail(name, base),
  urgent: urgentEmail({ ...common, ...ev, name }),
  urgentTest: urgentEmail({ ...common, ...ev, category: "test", name }),
  digest: digestEmail({ ...common, name, freq: "daily", start: at, end: at, events: [ev], issues: [{ at, text: "App blocking turned off" }] }),
  digestClear: digestEmail({ ...common, name, freq: "weekly", start: at, end: at, events: [], issues: [] }),
  off: offEmail({ ...common, name, at, what: "turned off screen sharing" }),
});

test("every email has an on-brand HTML part: status halo first, logo with the wordmark at the bottom, escaped name", () => {
  for (const [k, m] of Object.entries(all("Ann & Bo"))) {
    expect(m.text, k).toBeTruthy();
    expect(m.html, k).toContain("Ann &#38; Bo");
    expect(m.html, k).not.toContain("Ann & Bo");
    expect(m.html, k).toContain(`src="${base}/email/logo.png?v=2" width="28" height="28"`);
    expect(m.html, k).toContain(">sunshine</td>");
    // The halo opens the card; the logo comes after it, beside the wordmark.
    expect(m.html.indexOf('width="68" height="68"'), k).toBeGreaterThan(0);
    expect(m.html.indexOf("/email/logo.png"), k).toBeGreaterThan(m.html.indexOf('width="68" height="68"'));
    expect(m.html, k).toContain('<meta name="color-scheme" content="light">');
    expect(m.html, k).not.toMatch(/<script|<svg|data:/i);
  }
});

test("no email mentions screenshots", () => {
  for (const [k, m] of Object.entries(all("Ann"))) {
    expect(m.text, k).not.toMatch(/screenshot/i);
    expect(m.html, k).not.toMatch(/screenshot/i);
  }
});

test("malicious names and sources are escaped in HTML", () => {
  const ms = all(`<img src=x onerror=alert(1)>"`);
  for (const [k, m] of Object.entries(ms)) {
    expect(m.html, k).not.toContain("<img src=x");
    expect(m.html, k).toContain("&#60;img src=x onerror=alert(1)&#62;&#34;");
  }
  const d = digestEmail({ ...common, name: "A", freq: "daily", start: at, end: at, events: [{ ...ev, source: "<b>x</b>" }], issues: [{ at, text: "<i>y</i>" }] });
  expect(d.html).not.toMatch(/<b>x|<i>y/);
});

test("confidence is a percentage in text and HTML", () => {
  const { urgent, digest } = all("A");
  expect(urgent.text).toContain("How sure: very likely (87% confidence)");
  expect(urgent.text).toContain(CONFIDENCE_NOTE);
  expect(urgent.html).toContain(">Very likely (87% confidence)<");
  expect(digest.text).toContain("Safari — evil.\u200Bcom  urgent, very likely (87% confidence)");
  expect(digest.html).toContain(">Very likely (87% confidence)</div>");
  expect(all("A").urgentTest.subject).toStartWith("[TEST] ");
  expect(all("A").urgentTest.html).toContain(">Test</span>");
});

test("primary actions are amber buttons, Stop is quiet; all-clear digest is weekly-worded", () => {
  const { confirm, digestClear, digest } = all("A");
  expect(confirm.html).toContain(`<td align="center" bgcolor="#E8A33D"`);
  expect(digest.html).toMatch(/<td bgcolor="#FFFFFF" style="background:#FFFFFF;border:1px solid #DCD2C3;border-radius:999px"><a href="[^"]+p\/stop\/tok"/);
  expect(digest.html).not.toMatch(/bgcolor="#E8A33D"[^]*Stop receiving/);
  expect(confirm.html).toContain(`href="${base}/p/confirm/tok"`);
  expect(digestClear.subject).toBe("A's report: all clear");
  expect(digestClear.text).toContain("No alerts or issues for A this week.");
  expect(digestClear.html).toContain("&#10003;");
  expect(digestClear.html).toMatch(/~ (Philippians 4:7|Romans 15:13|John 3:16 \(KJV\))/);
});

test("badges are sentence case: Urgent / Concerning / Issue, no capitalised pills", () => {
  const { digest, urgent } = all("A");
  expect(digest.html).toContain(">Urgent</span>");
  expect(digest.html).toContain(">Issue</span>");
  expect(digestEmail({ ...common, name: "A", freq: "daily", start: at, end: at, events: [{ ...ev, tier: "digest" }], issues: [] }).html).toContain(">Concerning</span>");
  for (const m of [digest, urgent]) expect(m.html).not.toContain("URGENT");
});

test("sensitivity lines use the app's presets, Custom shows the numbers", () => {
  expect(sensitivityLine(0.45, 0.8, 0.75, 0.95)).toBe("Sensitivity changed from High to Low");
  expect(sensitivityLine(0.75, 0.95, 0.6, 0.9)).toBe("Sensitivity changed from Low to Medium");
  expect(sensitivityLine(0.6, 0.9, 0.7, 0.92)).toBe("Sensitivity changed from Medium to Custom (alerts at 70%, urgent at 92%)");
  expect(issueLine("Thresholds changed from 0.60/0.90 to 0.45/0.80")).toBe("Sensitivity changed from Medium to High");
});

test("issue lines: offs, removals, sign-out, sensitivity; not additions or routine changes", () => {
  for (const t of ["Safari monitoring turned off", "App blocking turned off", "Removed 2 apps from blocking (5 → 3)", "Signed out of Sunshine",
    "Screen Time access revoked", "Sensitivity changed from High to Low", "Device removed: X"]) expect(issueLine(t)).toBe(t);
  for (const t of ["Safari monitoring turned on", "App blocking turned on (3 apps)", "Blocked apps: 3 → 5", "Screen sharing turned off",
    "Time zone changed from UTC to America/Chicago", "Digest hour changed from 21:00 to 22:00", "Test mode turned on for 60 minutes", "Signed in again on iPhone"])
    expect(issueLine(t)).toBeNull();
});

test("a sign-out line stored under the old name reads with the new one", () => {
  expect(issueLine("Signed out of Soulair")).toBe("Signed out of Sunshine");
});

test("GET /email/logo.png serves the PNG, public and immutable", async () => {
  const r = await setup().app.request("/email/logo.png");
  expect(r.status).toBe(200);
  expect(r.headers.get("content-type")).toBe("image/png");
  expect(r.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  const b = new Uint8Array(await r.arrayBuffer());
  expect([...b.slice(1, 4)].map((c) => String.fromCharCode(c)).join("")).toBe("PNG");
  expect(new DataView(b.buffer).getUint32(16)).toBe(128); // IHDR width
});

test("device removal, re-registration and no devices are issues; a reinstall sign-in is not", async () => {
  const { issueLine } = await import("../src/emails");
  const { digestIssues } = await import("../src/digest");
  expect(issueLine("Device removed: iPhone")).toBe("Device removed: iPhone");
  expect(issueLine("Device re-registered: iPhone → Other")).not.toBeNull();
  expect(issueLine("Signed in again on iPhone")).toBeNull();
  const u = { safari_enabled: 0, safari_enabled_at: null, safari_seen_at: null };
  expect(digestIssues([], u as never, "2026-10-20T00:00:00.000Z", "2026-10-21T00:00:00.000Z", 0).map((i) => i.text)).toEqual(["No signed-in devices"]);
  expect(digestIssues([], u as never, "2026-10-20T00:00:00.000Z", "2026-10-21T00:00:00.000Z", 1)).toEqual([]);
});

test("alerts say what was flagged, not the evidence (the app's Reports list has it); a percentage only for a model's score", () => {
  const word = { ...ev, tier: "digest", score: 0.75, cause: "keyword", detail: "porn*", found: "page_text" };
  const swim = { ...ev, channel: "screen", source: "unknown", tier: "digest", score: 0.68, cause: "suggestive", detail: "swimwear", found: "video", looks: 1 };
  const explicit = { ...ev, score: 0.92, cause: "explicit", found: "image", looks: 2, agreement: "two_models" };
  const urgentWord = urgentEmail({ ...common, ...word, name: "A" });
  expect(urgentWord.text).toContain(`What: the listed word "porn" in the page text`);
  expect(urgentWord.text).not.toContain("How sure");
  expect(urgentWord.text).not.toContain("sexual content");
  const urgentExplicit = urgentEmail({ ...common, ...explicit, name: "A" });
  expect(urgentExplicit.text).toContain("What: explicit content in an image");
  expect(urgentExplicit.text).not.toContain("Evidence");
  expect(urgentExplicit.text).not.toContain("second look");
  expect(urgentExplicit.text).toContain("How sure: very likely (92% confidence)");
  expect(urgentExplicit.html).not.toContain("second look");
  expect(urgentExplicit.html).not.toContain("models agreed");
  const digest = digestEmail({ ...common, name: "A", freq: "daily", start: at, end: at, events: [word, swim, explicit], issues: [] });
  expect(digest.text).toContain(`Safari — evil.\u200Bcom  the listed word "porn" in the page text  concerning\n`);
  expect(digest.text).toContain("unknown  swimwear in a video  concerning, likely (68% confidence)\n");
  expect(digest.text).toContain("Safari — evil.\u200Bcom  explicit content in an image  urgent, very likely (92% confidence)\n");
  expect(digest.text).not.toMatch(/seen once|second look|models agreed/);
  expect(digest.html).toContain(">Swimwear in a video</div>");
  expect(digest.html).toContain(">Likely (68% confidence)</div>");
  expect(digest.html).not.toMatch(/seen once|second look|models agreed/);
  const nudity = urgentEmail({ ...common, ...ev, cause: "nudity_check", found: "image", name: "A" });
  expect(nudity.text).toContain("What: possible nudity (Apple's check) in an image");
  expect(nudity.text).not.toContain("How sure");
  const domain = urgentEmail({ ...common, ...ev, cause: "keyword", detail: "porn", found: "address", name: "A" });
  expect(domain.text).toContain(`What: the listed word "porn" in the site address`);
  // iOS 1.7.7 and Windows beta.12: a listed word typed in a search.
  const search = urgentEmail({ ...common, ...ev, cause: "keyword", detail: "porn", found: "search", name: "A" });
  expect(search.text).toContain(`What: the listed word "porn" in a search`);
});

test("a Windows PC's alert says Windows, not Screen share", () => {
  const win = { ...ev, channel: undefined, platform: "windows", source: "Chrome" };
  expect(urgentEmail({ ...common, ...win, name: "A" }).text).toContain("Where: Windows — Chrome");
  const digest = digestEmail({ ...common, name: "A", freq: "daily", start: at, end: at, events: [win], issues: [] });
  expect(digest.html).toContain("Windows ·");
  expect(digest.html).not.toContain("Screen share");
});

test("a Mac's alert says Mac, not Screen share", () => {
  const mac = { ...ev, channel: undefined, platform: "macos", source: "Chrome" };
  expect(urgentEmail({ ...common, ...mac, name: "A" }).text).toContain("Where: Mac — Chrome");
  const digest = digestEmail({ ...common, name: "A", freq: "daily", start: at, end: at, events: [mac], issues: [] });
  expect(digest.html).toContain("Mac ·");
  expect(digest.html).not.toContain("Screen share");
});

test("an Android phone's alert says Android, not Screen share", () => {
  const phone = { ...ev, channel: undefined, platform: "android", source: "Chrome" };
  expect(urgentEmail({ ...common, ...phone, name: "A" }).text).toContain("Where: Android — Chrome");
  const digest = digestEmail({ ...common, name: "A", freq: "daily", start: at, end: at, events: [phone], issues: [] });
  expect(digest.html).toContain("Android ·");
  expect(digest.html).not.toContain("Screen share");
});

test("an older app's alert reads as before", () => {
  const { urgent, digest } = all("A");
  expect(urgent.text).toContain("What: sexual content");
  expect(urgent.text).not.toContain("Evidence");
  expect(digest.text).toContain("Safari — evil.\u200Bcom  urgent, very likely (87% confidence)");
});

test("site names aren't links: a zero-width space after each dot, in text, HTML and the preheader", () => {
  const urgent = urgentEmail({ ...common, ...ev, name: "A" });
  const digest = digestEmail({ ...common, name: "A", freq: "daily", start: at, end: at, events: [ev], issues: [] });
  for (const s of [urgent.text, urgent.html, digest.text, digest.html]) {
    expect(s).toContain("evil.​com");
    expect(s).not.toContain("evil.com");
  }
});

test("confidence in words: the bands, and no note when no alert has a percentage", () => {
  const c = (score: number) => urgentEmail({ ...common, ...ev, score, cause: "explicit", found: "image", name: "A" }).text;
  expect(c(0.55)).toContain("How sure: possible, not certain (55% confidence)");
  expect(c(0.6)).toContain("How sure: likely (60% confidence)");
  expect(c(0.8)).toContain("How sure: very likely (80% confidence)");
  expect(c(0.95)).toContain("How sure: almost certain (95% confidence)");
  const word = { ...ev, tier: "digest", score: 0.75, cause: "keyword", detail: "porn", found: "page_text" };
  const digest = digestEmail({ ...common, name: "A", freq: "daily", start: at, end: at, events: [word], issues: [] });
  expect(digest.text).toContain("Alerts: 0 urgent, 1 concerning");
  expect(digest.html).toContain(">Concerning<");
});

test("every report opens with how to interpret it, in text and as a card above the main one", () => {
  const busy = digestEmail({ ...common, name: "Ann", freq: "daily", start: at, end: at, events: [ev], issues: [] });
  const clear = digestEmail({ ...common, name: "Ann", freq: "weekly", start: at, end: at, events: [], issues: [] });
  for (const d of [busy, clear]) {
    expect(d.text).toContain("Ann's Sunshine report");
    expect(d.text.indexOf("How to interpret this report:")).toBeLessThan(d.text.indexOf("Alerts") === -1 ? Infinity : d.text.indexOf("Alerts"));
    expect(d.text).not.toContain("on the device itself");
    expect(d.html).not.toContain("on the device itself");
    expect(d.text).toContain("  Urgent: Very likely explicit. You were emailed right away.");
    expect(d.text).toContain("  Concerning: Possibly inappropriate");
    expect(d.text).toContain("  Issue: Something was turned off or a setting changed.");
    expect(d.text).toContain("The percentage is how sure Sunshine was.");
    expect(d.text).toContain("We encourage you to have frequent and open communication with Ann about anything concerning.");
    expect(d.html).toContain("that trust should be guarded and encouraged.</p>");
    // The card comes before the main card (its halo).
    expect(d.html.indexOf("How to interpret this report")).toBeGreaterThan(0);
    expect(d.html.indexOf("How to interpret this report")).toBeLessThan(d.html.indexOf(`class="sl-card"`));
  }
  expect(urgentEmail({ ...common, ...ev, name: "Ann" }).text).not.toContain("How to interpret");
});

test("each alert is stacked in one column for phones: badges, site, what, where and when, how sure, the mark", () => {
  const e = { ...ev, tier: "digest", score: 0.55, cause: "explicit", found: "image", false_alarm_at: at };
  const html = digestEmail({ ...common, name: "Alex", freq: "daily", start: at, end: at, events: [e], issues: [{ at, text: "App blocking turned off" }] }).html;
  const order = [">Concerning</span>", ">False alarm</span>", "evil.\u200Bcom</div>", ">Explicit content in an image</div>",
    ">Safari · Tue, Oct 20, 12:00 PM</div>", ">Possible, not certain (55% confidence)</div>", "Marked as a false alarm by Alex"];
  const at_ = order.map((s) => html.indexOf(s));
  expect(at_.every((i) => i > 0)).toBe(true);
  expect([...at_].sort((a, b) => a - b)).toEqual(at_);
  // Nothing sits in a column to the right of an alert or an issue any more.
  expect(html).not.toContain('<td align="right"');
  expect(html).toContain(">Issue</span>");
});

test("a shielded alert carries the owner's note in the report, text and HTML", () => {
  const shielded = { ...ev, tier: "digest", score: 0.92, cause: "explicit", found: "screen", shielded: 1 };
  const plain = { ...ev, tier: "digest", score: 0.7, cause: "explicit", found: "screen" };
  const d = digestEmail({ ...common, name: "Alex", freq: "daily", start: at, end: at, events: [shielded, plain], issues: [] });
  const note = "Sunshine Shield automatically blocked all screens and audio during this event until the content was gone. But we still recommend checking in with Alex.";
  expect(d.text.split(note).length).toBe(2);
  expect(d.html).toContain(note);
});
