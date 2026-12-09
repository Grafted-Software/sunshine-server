import { expect, test } from "bun:test";
import { runScheduler } from "../src/scheduler";
import { registered, setup, withPartner, type T } from "./helpers";

const post = (t: T, tok: string | undefined, body: unknown) => t.call("POST", "/v1/monitoring", body, tok);
const off = (t: T, tok: string, source = "safari") => post(t, tok, { source, state: "off" });
const emailedAt = async (t: T) =>
  (await t.deps.db.first<{ monitoring_off_emailed_at: string | null }>("SELECT monitoring_off_emailed_at FROM users"))!.monitoring_off_emailed_at;
const changes = async (t: T) =>
  (JSON.parse((await t.deps.db.first<{ settings_changes: string }>("SELECT settings_changes FROM users"))!.settings_changes) as { text: string }[]).map((c) => c.text);

test("off emails every active partner and writes a change line", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok, "pat@example.com");
  await withPartner(t, tok, "sam@example.com");
  await t.call("POST", "/v1/partners", { email: "pending@example.com" }, tok); // not confirmed: gets nothing
  t.sent.length = 0;
  const r = await off(t, tok);
  expect(r.status).toBe(200);
  expect(await r.json()).toEqual({ ok: true, emailed: true });
  expect(t.sent.map((m) => m.to).sort()).toEqual(["pat@example.com", "sam@example.com"]);
  const m = t.sent[0]!;
  expect(m.subject).toBe("Alex turned off monitoring");
  expect(m.text).toContain("Alex turned off Safari monitoring on Tue, Oct 20, 12:00 PM.");
  expect(m.text).toContain("https://sun.test/p/stop/");
  expect(m.text).toContain("Reply to this email to reach Alex.");
  expect(m.replyTo).toBe("alex@example.com");
  const uid = (await t.deps.db.first<{ id: string }>("SELECT id FROM users"))!.id;
  const pid = (await t.deps.db.first<{ id: string }>("SELECT id FROM partners WHERE email = ?", [m.to]))!.id;
  expect(m.idempotencyKey).toBe(`off:safari:${uid}:2026-10-20T12:00:${pid}`);
  expect(await emailedAt(t)).toBe("2026-10-20T12:00:00.000Z");
  expect(await changes(t)).toEqual(["Safari monitoring turned off"]);
});

test("screen sharing off writes a change line and emails nobody", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  t.sent.length = 0;
  expect(await (await off(t, tok, "screen")).json()).toEqual({ ok: true, emailed: false });
  expect(t.sent).toEqual([]);
  expect(await emailedAt(t)).toBeNull();
  expect(await changes(t)).toEqual(["Screen sharing turned off"]);
  // It doesn't use up the 30-minute gate either.
  expect(await (await off(t, tok, "safari")).json()).toEqual({ ok: true, emailed: true });
});

const computerToken = async (t: T, platform: "windows" | "macos" | "android") => {
  const r = await t.call("POST", "/v1/auth/login", { username: "alex", password: "correct horse battery", device: { platform, name: "Computer" } });
  return ((await r.json()) as { token: string }).token;
};

test("a computer's screen off is deliberate: partners are emailed and the digest lists it", async () => {
  for (const [platform, pc] of [["macos", "Mac"], ["windows", "Windows"], ["android", "Android"]] as const) {
    const t = setup();
    const tok = await registered(t);
    await withPartner(t, tok);
    const comp = await computerToken(t, platform);
    t.sent.length = 0;
    expect(await (await off(t, comp, "screen")).json()).toEqual({ ok: true, emailed: true });
    expect(t.sent.length).toBe(1);
    expect(t.sent[0]!.subject).toBe("Alex turned off monitoring");
    expect(t.sent[0]!.text).toContain(`Alex turned off ${pc} monitoring on Tue, Oct 20, 12:00 PM.`);
    expect(await emailedAt(t)).toBe("2026-10-20T12:00:00.000Z");
    t.advance(5);
    expect(await (await post(t, comp, { source: "screen", state: "on" })).json()).toEqual({ ok: true, emailed: false });
    expect(await changes(t)).toEqual([`${pc} monitoring turned off`, `${pc} monitoring turned on`]);
    t.sent.length = 0;
    t.setTime("2026-10-20T21:00:00.000Z");
    await runScheduler(t.deps);
    const digest = t.sent.find((m) => m.subject.includes("report"))!;
    expect(digest.text).toContain(`${pc} monitoring turned off`);
    expect(digest.text).not.toContain(`${pc} monitoring turned on`);
  }
});

test("a second off within 30 minutes sends nothing but still writes the change line", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  await off(t, tok);
  t.sent.length = 0;
  t.advance(29);
  expect(await (await off(t, tok, "account")).json()).toEqual({ ok: true, emailed: false });
  expect(t.sent).toEqual([]);
  expect(await emailedAt(t)).toBe("2026-10-20T12:00:00.000Z");
  expect(await changes(t)).toEqual(["Safari monitoring turned off", "Signed out of Sunshine"]);
});

test("off 30 minutes after the last email emails again", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  await off(t, tok);
  t.sent.length = 0;
  t.advance(30);
  expect(await (await off(t, tok, "safari")).json()).toEqual({ ok: true, emailed: true });
  expect(t.sent.length).toBe(1);
  expect(t.sent[0]!.text).toContain("Safari monitoring");
  expect(await emailedAt(t)).toBe("2026-10-20T12:30:00.000Z");
});

test("on writes a change line and sends nothing", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  expect(await (await post(t, tok, { source: "screen", state: "on" })).json()).toEqual({ ok: true, emailed: false });
  await post(t, tok, { source: "safari", state: "on" });
  expect(t.sent).toEqual([]);
  expect(await emailedAt(t)).toBeNull();
  expect(await changes(t)).toEqual(["Screen sharing turned on", "Safari monitoring turned on"]);
});

test("account off emails 'signed out of Sunshine' and records it", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  await off(t, tok, "account");
  expect(t.sent[0]!.text).toContain("Alex signed out of Sunshine on Tue, Oct 20, 12:00 PM.");
  expect(await changes(t)).toEqual(["Signed out of Sunshine"]);
});

test("invalid body is 400 and writes nothing; no token is 401", async () => {
  const t = setup();
  const tok = await registered(t);
  for (const b of [{}, { source: "tv", state: "off" }, { source: "screen", state: "maybe" }, { source: "screen" }]) {
    expect((await post(t, tok, b)).status).toBe(400);
  }
  expect(await changes(t)).toEqual([]);
  expect((await post(t, undefined, { source: "screen", state: "off" })).status).toBe(401);
});

test("mail failing still replies 200, emailed false, and leaves emailed_at null", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  t.setMailFail(true);
  const r = await off(t, tok);
  expect(r.status).toBe(200);
  expect(await r.json()).toEqual({ ok: true, emailed: false });
  expect(await emailedAt(t)).toBeNull();
  expect(await changes(t)).toEqual(["Safari monitoring turned off"]);
  // nothing retries it
  await runScheduler(t.deps);
  t.setMailFail(false);
  await runScheduler(t.deps);
  expect(t.sent.filter((m) => m.subject.includes("turned off"))).toEqual([]);
});

test("screen sharing off/on lines are left out of the digest: all clear", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  await off(t, tok, "screen");
  t.advance(5);
  await post(t, tok, { source: "screen", state: "on" });
  t.sent.length = 0;
  t.setTime("2026-10-20T21:00:00.000Z");
  await runScheduler(t.deps);
  const digest = t.sent.find((m) => m.subject.includes("report"))!;
  expect(digest.subject).toBe("Alex's report: all clear");
  expect(digest.text).not.toContain("Screen sharing");
  expect(digest.html).toContain("All clear");
});

test("with a mail double that dedupes by idempotency key, every partner still gets one email", async () => {
  const seen = new Set<string>();
  const t = setup();
  t.deps.mail.send = async (m) => {
    if (m.idempotencyKey && seen.has(m.idempotencyKey)) return true;
    if (m.idempotencyKey) seen.add(m.idempotencyKey);
    t.sent.push(m);
    return true;
  };
  const tok = await registered(t);
  await withPartner(t, tok, "pat@example.com");
  await withPartner(t, tok, "sam@example.com");
  await off(t, tok);
  expect(t.sent.map((m) => m.to).sort()).toEqual(["pat@example.com", "sam@example.com"]);
});

test("account on is rejected", async () => {
  const t = setup();
  const tok = await registered(t);
  expect((await post(t, tok, { source: "account", state: "on" })).status).toBe(400);
});

test("rate limited per device: 429 and nothing written", async () => {
  const keys: string[] = [];
  const t = setup({ syncLimiter: { limit: async (k) => (keys.push(k), false) } });
  const tok = await registered(t);
  const r = await off(t, tok);
  expect(r.status).toBe(429);
  expect(await r.json()).toEqual({ error: "rate_limited" });
  expect(keys[0]).toMatch(/^mon:/);
  expect(await changes(t)).toEqual([]);
});

test("the digest lists at most 50 issue lines and counts the rest", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  for (let i = 0; i < 53; i++) await off(t, tok, "safari");
  t.sent.length = 0;
  t.setTime("2026-10-20T21:00:00.000Z");
  await runScheduler(t.deps);
  const digest = t.sent.find((m) => m.subject.includes("report"))!;
  expect(digest.text.split("\n").filter((l) => /Safari monitoring turned off/.test(l)).length).toBe(50);
  expect(digest.subject).toBe("Alex's daily report: 53 issues");
  expect(digest.text).toContain("…and 3 more");
});

test("safari on/off toggles users.safari_enabled; screen and account leave it alone", async () => {
  const t = setup();
  const tok = await registered(t);
  const enabled = async () => (await t.deps.db.first<{ safari_enabled: number }>("SELECT safari_enabled FROM users"))!.safari_enabled;
  expect(await enabled()).toBe(0);
  const enabledAt = async () => (await t.deps.db.first<{ safari_enabled_at: string | null }>("SELECT safari_enabled_at FROM users"))!.safari_enabled_at;
  await post(t, tok, { source: "safari", state: "on" });
  expect(await enabled()).toBe(1);
  expect(await enabledAt()).not.toBeNull();
  await off(t, tok, "screen");
  await off(t, tok, "account");
  expect(await enabled()).toBe(1);
  await off(t, tok, "safari");
  expect(await enabled()).toBe(0);
  expect(await enabledAt()).toBeNull();
  expect(await changes(t)).toContain("Safari monitoring turned off");
});

test("safari on while already on writes no line and keeps safari_enabled_at", async () => {
  const t = setup();
  const tok = await registered(t);
  const enabledAt = async () => (await t.deps.db.first<{ safari_enabled_at: string | null }>("SELECT safari_enabled_at FROM users"))!.safari_enabled_at;
  await post(t, tok, { source: "safari", state: "on" });
  const first = await enabledAt();
  t.setTime("2026-10-21T12:00:00.000Z");
  await off(t, tok, "account");
  const r = await post(t, tok, { source: "safari", state: "on" });
  expect(await r.json()).toEqual({ ok: true, emailed: false });
  expect(await enabledAt()).toBe(first);
  expect((await changes(t)).filter((l) => l === "Safari monitoring turned on")).toHaveLength(1);
  await off(t, tok, "safari");
  await post(t, tok, { source: "safari", state: "on" });
  expect((await changes(t)).filter((l) => l === "Safari monitoring turned on")).toHaveLength(2);
});

// --- v1.4 app blocking ---
const apps = (t: T, tok: string, state: string, count: number, previous?: number) => post(t, tok, { source: "apps", state, count, ...(previous === undefined ? {} : { previous }) });
const appsRow = async (t: T) => (await t.deps.db.first<{ blocked_apps: number; apps_blocking: number }>("SELECT blocked_apps, apps_blocking FROM users"))!;

test("apps off without previous: change line, apps_blocking 0, email to every partner", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok, "pat@example.com");
  await withPartner(t, tok, "sam@example.com");
  await apps(t, tok, "on", 5);
  t.sent.length = 0;
  t.advance(5);
  expect(await (await apps(t, tok, "off", 5)).json()).toEqual({ ok: true, emailed: true });
  expect(await changes(t)).toEqual(["App blocking turned on (5 apps)", "App blocking turned off"]);
  expect(await appsRow(t)).toEqual({ blocked_apps: 5, apps_blocking: 0 });
  expect(t.sent.map((m) => m.to).sort()).toEqual(["pat@example.com", "sam@example.com"]);
  const m = t.sent[0]!;
  expect(m.subject).toBe("Alex turned off app blocking");
  expect(m.text).toContain("Alex turned off app blocking on Tue, Oct 20, 12:05 PM.");
  expect(m.text).toContain("https://sun.test/p/stop/");
  expect(m.text).toContain("Reply to this email to reach Alex.");
  const uid = (await t.deps.db.first<{ id: string }>("SELECT id FROM users"))!.id;
  const pid = (await t.deps.db.first<{ id: string }>("SELECT id FROM partners WHERE email = ?", [m.to]))!.id;
  expect(m.idempotencyKey).toBe(`off:apps:${uid}:2026-10-20T12:05:${pid}`);
  expect(await emailedAt(t)).toBe("2026-10-20T12:05:00.000Z");
});

test("apps on with previous > count is a removal: line, email, blocking stays on", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  await apps(t, tok, "on", 5);
  t.sent.length = 0;
  expect(await (await apps(t, tok, "on", 3, 5)).json()).toEqual({ ok: true, emailed: true });
  expect(await changes(t)).toEqual(["App blocking turned on (5 apps)", "Removed 2 apps from blocking (5 → 3)"]);
  expect(await appsRow(t)).toEqual({ blocked_apps: 3, apps_blocking: 1 });
  expect(t.sent[0]!.subject).toBe("Alex removed apps from blocking");
  expect(t.sent[0]!.text).toContain("Alex removed 2 apps from blocking on Tue, Oct 20, 12:00 PM.");
});

test("apps off shares the 30-minute gate with safari and account offs", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  await off(t, tok, "account");
  t.sent.length = 0;
  t.advance(10);
  expect(await (await apps(t, tok, "on", 3, 5)).json()).toEqual({ ok: true, emailed: false });
  expect(t.sent).toEqual([]);
  expect(await changes(t)).toEqual(["Signed out of Sunshine", "Removed 2 apps from blocking (5 → 3)"]);
  t.advance(20);
  expect(await (await apps(t, tok, "off", 0)).json()).toEqual({ ok: true, emailed: true });
  expect(await (await off(t, tok, "safari")).json()).toEqual({ ok: true, emailed: false });
});

test("apps on: turned on and additions write lines, set state, send nothing", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  t.sent.length = 0;
  expect(await (await apps(t, tok, "on", 4)).json()).toEqual({ ok: true, emailed: false });
  expect(await appsRow(t)).toEqual({ blocked_apps: 4, apps_blocking: 1 });
  await apps(t, tok, "on", 7, 4);
  expect(await appsRow(t)).toEqual({ blocked_apps: 7, apps_blocking: 1 });
  expect(t.sent).toEqual([]);
  expect(await emailedAt(t)).toBeNull();
  expect(await changes(t)).toEqual(["App blocking turned on (4 apps)", "Blocked apps: 4 → 7"]);
});

test("apps body validation: count required for apps, only allowed for apps, 0-500 ints", async () => {
  const t = setup();
  const tok = await registered(t);
  for (const b of [
    { source: "apps", state: "off" },
    { source: "screen", state: "off", count: 1 },
    { source: "safari", state: "on", previous: 1 },
    { source: "apps", state: "on", count: 501 },
    { source: "apps", state: "on", count: -1 },
    { source: "apps", state: "on", count: 1.5 },
    { source: "apps", state: "on", count: 1, previous: 501 },
  ]) expect((await post(t, tok, b)).status).toBe(400);
  expect(await changes(t)).toEqual([]);
  expect((await apps(t, tok, "on", 0)).status).toBe(200);
  expect((await apps(t, tok, "on", 500, 0)).status).toBe(200);
});

const digestOf = async (t: T) => {
  t.sent.length = 0;
  t.setTime("2026-10-20T21:00:00.000Z");
  await runScheduler(t.deps);
  return t.sent.find((m) => m.subject.includes("report"))!.text;
};

test("digest issues: turning apps off and removals are issues; turning on and additions are not", async () => {
  for (const [steps, expected] of [
    [[["on", 5]], null],
    [[["on", 5], ["on", 7, 5]], null],
    [[["on", 5], ["on", 3, 5]], "Removed 2 apps from blocking (5 → 3)"],
    [[["on", 5], ["off", 5]], "App blocking turned off"],
    [[["off", 0]], "App blocking turned off"],
    [[], null],
  ] as const) {
    const t = setup();
    const tok = await registered(t);
    await withPartner(t, tok);
    for (const [state, c, p] of steps as readonly (readonly [string, number, number?])[]) await apps(t, tok, state, c, p);
    const text = await digestOf(t);
    if (expected) expect(text).toContain(`Issues:\n  Tue, Oct 20, 12:00 PM: ${expected}`);
    else expect(text).toContain("✓ All clear");
    expect(text).not.toContain("App blocking turned on");
    expect(text).not.toContain("Blocked apps");
  }
  // Blocking left off from an earlier period, with no change line now, is not an issue.
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  await t.deps.db.run("UPDATE users SET blocked_apps = 2, apps_blocking = 0");
  expect(await digestOf(t)).toContain("✓ All clear");
});

test("the server decides removals: on with fewer apps than stored emails, with or without previous", async () => {
  for (const prev of [undefined, 5, 4]) {
    const t = setup();
    const tok = await registered(t);
    await withPartner(t, tok);
    await apps(t, tok, "on", 5);
    t.sent.length = 0;
    expect(await (await apps(t, tok, "on", 3, prev)).json()).toEqual({ ok: true, emailed: true });
    expect((await changes(t)).at(-1)).toBe("Removed 2 apps from blocking (5 → 3)");
    expect(t.sent[0]!.subject).toBe("Alex removed apps from blocking");
    expect(await appsRow(t)).toEqual({ blocked_apps: 3, apps_blocking: 1 });
  }
});

test("removing everything turns blocking off; a lone app is singular; stale stored count is ignored when blocking is off", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  await apps(t, tok, "on", 2);
  await apps(t, tok, "on", 1);
  expect((await changes(t)).at(-1)).toBe("Removed 1 app from blocking (2 → 1)");
  expect(t.sent.at(-1)!.text).toContain("removed 1 app from blocking");
  t.advance(30);
  await apps(t, tok, "on", 0);
  expect((await changes(t)).at(-1)).toBe("Removed 1 app from blocking (1 → 0)");
  expect(await appsRow(t)).toEqual({ blocked_apps: 0, apps_blocking: 0 });
  // blocking is off: the stored 0 is no baseline, so turning on is not a removal
  await apps(t, tok, "on", 1);
  expect((await changes(t)).at(-1)).toBe("App blocking turned on (1 app)");
  expect(await appsRow(t)).toEqual({ blocked_apps: 1, apps_blocking: 1 });
  expect(await digestOf(t)).toContain("Removed 1 app from blocking (1 → 0)");
  const t2 = setup();
  const tok2 = await registered(t2);
  await withPartner(t2, tok2);
  await apps(t2, tok2, "on", 2);
  await apps(t2, tok2, "on", 0);
  expect(await digestOf(t2)).toContain("Removed 2 apps from blocking (2 → 0)");
});

test("different off sources in the same minute use different idempotency keys", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  await off(t, tok, "safari");
  await t.deps.db.run("UPDATE users SET monitoring_off_emailed_at = NULL");
  await apps(t, tok, "off", 0);
  expect(new Set(t.sent.map((m) => m.idempotencyKey)).size).toBe(2);
});

test("off never leaves blocking on, even with previous > count", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  await apps(t, tok, "on", 3);
  t.sent.length = 0;
  expect(await (await apps(t, tok, "off", 1, 3)).json()).toEqual({ ok: true, emailed: true });
  expect((await changes(t)).at(-1)).toBe("App blocking turned off");
  expect(t.sent[0]!.subject).toBe("Alex turned off app blocking");
  expect(await appsRow(t)).toEqual({ blocked_apps: 1, apps_blocking: 0 });
  expect(await digestOf(t)).toContain("App blocking turned off");
});
