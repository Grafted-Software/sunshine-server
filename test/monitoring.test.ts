import { expect, test } from "bun:test";
import { checkOff, dueOffChecks } from "../src/offs";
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

const computerToken = async (t: T, platform: "windows" | "macos" | "android" | "ios", install_id = "install-1") => {
  const r = await t.call("POST", "/v1/auth/login", { username: "alex", password: "correct horse battery", device: { platform, name: "Computer", install_id } });
  return ((await r.json()) as { token: string }).token;
};
/** What the queue (or the scheduler's backstop) runs once the grace has passed. */
const graceChecks = async (t: T) => {
  for (const o of await dueOffChecks(t.deps, 100)) await checkOff(t.deps, o.id);
};
const report = async (t: T) => {
  t.sent.length = 0;
  t.setTime("2026-10-20T21:00:00.000Z");
  await runScheduler(t.deps);
  return t.sent.find((m) => m.subject.includes("report"))!;
};

test("a computer's monitoring off emails partners only once it's still off after 2 minutes, and the report lists it", async () => {
  for (const [platform, pc, kind] of [["macos", "Mac", "Mac"], ["windows", "Windows", "Windows PC"], ["android", "Android", "Android"]] as const) {
    const t = setup();
    const tok = await registered(t);
    await withPartner(t, tok);
    const comp = await computerToken(t, platform);
    t.sent.length = 0;
    expect(await (await off(t, comp, "screen")).json()).toEqual({ ok: true, emailed: false });
    t.advance(1);
    await graceChecks(t);
    expect(t.sent).toEqual([]);
    t.advance(1);
    await graceChecks(t);
    expect(t.sent.length).toBe(1);
    expect(t.sent[0]!.subject).toBe("Alex turned off monitoring");
    expect(t.sent[0]!.text).toContain(`Alex turned off ${pc} monitoring on Tue, Oct 20, 12:00 PM.`);
    expect(await emailedAt(t)).toBe("2026-10-20T12:02:00.000Z");
    // The check runs once: the scheduler's backstop sends nothing more.
    await graceChecks(t);
    expect(t.sent.length).toBe(1);
    t.advance(3);
    expect(await (await post(t, comp, { source: "screen", state: "on" })).json()).toEqual({ ok: true, emailed: false });
    const digest = await report(t);
    expect(digest.text).toContain(`${kind}: monitoring turned off for 5 min`);
    expect(digest.text).toContain("Devices:");
    expect(digest.text).toContain(`  ${kind}: Not monitoring, hasn't checked in yet`);
    expect(digest.text).toContain("  iPhone: Signed in, hasn't checked in yet");
    expect(digest.text).not.toContain(`${pc} monitoring turned on`);
  }
});

test("signing out and straight back in emails nobody, but the report still lists it with its length", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  const mac = await computerToken(t, "macos");
  t.sent.length = 0;
  await off(t, mac, "account");
  t.setTime("2026-10-20T12:00:40.000Z");
  await computerToken(t, "macos"); // the same install signs in again
  t.advance(5);
  await graceChecks(t);
  expect(t.sent).toEqual([]);
  expect(await emailedAt(t)).toBeNull();
  const digest = await report(t);
  expect(digest.subject).toBe("Alex's daily report: 1 issue");
  expect(digest.text).toContain("Tue, Oct 20, 12:00 PM: Mac: signed out of Sunshine for 40 s");
  expect(digest.html).toContain("Mac: signed out of Sunshine for 40 s");
  // Reported once: the next report doesn't list it again.
  t.setTime("2026-10-21T21:00:00.000Z");
  t.sent.length = 0;
  await runScheduler(t.deps);
  expect(t.sent.find((m) => m.subject.includes("report"))!.text).not.toContain("signed out");
});

test("a quit becomes a sign-out if the user signs out too, and only a sign-in ends it", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  const mac = await computerToken(t, "macos");
  await off(t, mac, "screen");
  await off(t, mac, "account");
  const rows = await t.deps.db.all<{ kind: string }>("SELECT kind FROM device_offs");
  expect(rows).toEqual([{ kind: "signed_out" }]);
  // A sharing heartbeat doesn't end a sign-out.
  await t.call("POST", "/v1/sync", { heartbeat: { sharing: true, at: "2026-10-20T12:00:00.000Z", os: "macOS", app_version: "1" }, events: [] }, mac);
  expect((await t.deps.db.first<{ ended_at: string | null }>("SELECT ended_at FROM device_offs"))!.ended_at).toBeNull();
});

test("a sharing heartbeat ends a computer's monitoring off within the grace", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  const win = await computerToken(t, "windows");
  t.sent.length = 0;
  await off(t, win, "screen");
  t.advance(1);
  await t.call("POST", "/v1/sync", { heartbeat: { sharing: true, at: "2026-10-20T12:01:00.000Z", os: "Windows", app_version: "1" }, events: [] }, win);
  t.advance(5);
  await graceChecks(t);
  expect(t.sent).toEqual([]);
  expect((await report(t)).text).toContain("Windows PC: monitoring turned off for 1 min");
});

test("the grace check is handed to offCheck with the 2-minute delay", async () => {
  const calls: [string, number][] = [];
  const t = setup({ offCheck: async (id, s) => { calls.push([id, s]); } });
  const tok = await registered(t);
  await off(t, tok, "account");
  await off(t, tok, "account"); // already signed out: no second off
  const ids = await t.deps.db.all<{ id: string }>("SELECT id FROM device_offs");
  expect(calls).toEqual([[ids[0]!.id, 120]]);
});

test("a second off within 30 minutes sends nothing but is still reported", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  await off(t, tok);
  t.sent.length = 0;
  t.advance(27);
  expect(await (await off(t, tok, "account")).json()).toEqual({ ok: true, emailed: false });
  t.advance(2);
  await graceChecks(t);
  expect(t.sent).toEqual([]);
  expect(await emailedAt(t)).toBe("2026-10-20T12:00:00.000Z");
  expect(await changes(t)).toEqual(["Safari monitoring turned off"]);
  const digest = await report(t);
  expect(digest.text).toContain("iPhone: signed out of Sunshine, still signed out");
  expect(digest.text).toContain("  iPhone: Signed out since Tue, Oct 20, 12:27 PM");
  expect(digest.text).toContain("No signed-in devices");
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

test("a sign-out still in place after 2 minutes emails 'signed out of Sunshine'", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  await off(t, tok, "account");
  expect(t.sent).toEqual([]);
  t.advance(2);
  await graceChecks(t);
  expect(t.sent[0]!.text).toContain("Alex signed out of Sunshine on Tue, Oct 20, 12:00 PM.");
  const uid = (await t.deps.db.first<{ id: string }>("SELECT id FROM users"))!.id;
  const oid = (await t.deps.db.first<{ id: string }>("SELECT id FROM device_offs"))!.id;
  const pid = (await t.deps.db.first<{ id: string }>("SELECT id FROM partners"))!.id;
  expect(uid).toBeTruthy();
  expect(t.sent[0]!.idempotencyKey).toBe(`off:${oid}:${pid}`);
  expect(await changes(t)).toEqual([]);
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
  t.advance(2);
  await graceChecks(t);
  expect(t.sent.length).toBe(1);
  t.sent.length = 0;
  t.advance(8);
  expect(await (await apps(t, tok, "on", 3, 5)).json()).toEqual({ ok: true, emailed: false });
  expect(t.sent).toEqual([]);
  expect(await changes(t)).toEqual(["Removed 2 apps from blocking (5 → 3)"]);
  t.advance(22);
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

const lost = (t: T, body: unknown) => t.call("POST", "/v1/devices/lost-sign-in", body);

test("a lost sign-in reported by install ID emails partners after the grace, without a token", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  await computerToken(t, "macos", "mac-install-1");
  t.sent.length = 0;
  t.advance(5); // its last sync was at sign-in
  const r = await lost(t, { install_id: "mac-install-1", platform: "macos" });
  expect(r.status).toBe(200);
  expect(await r.json()).toEqual({ ok: true });
  expect(t.sent).toEqual([]);
  t.advance(2);
  await graceChecks(t);
  expect(t.sent.map((m) => m.text).join()).toContain("Alex signed out of Sunshine on Tue, Oct 20, 12:05 PM.");
  const digest = await report(t);
  expect(digest.text).toContain("Mac: signed out of Sunshine, still signed out");
});

test("signing back in on the same install within 2 minutes emails nobody", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  await computerToken(t, "macos", "mac-install-1");
  t.sent.length = 0;
  t.advance(5);
  await lost(t, { install_id: "mac-install-1", platform: "macos" });
  t.advance(1);
  await computerToken(t, "macos", "mac-install-1");
  t.advance(5);
  await graceChecks(t);
  expect(t.sent).toEqual([]);
  expect((await report(t)).text).toContain("Mac: signed out of Sunshine for 1 min");
});

test("a lost sign-in report is ignored for an unknown install, another platform, or a device that just synced", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  const mac = await computerToken(t, "macos", "mac-install-1");
  t.advance(5);
  for (const b of [{ install_id: "nobody-here", platform: "macos" }, { install_id: "mac-install-1", platform: "windows" }]) {
    expect(await (await lost(t, b)).json()).toEqual({ ok: true });
  }
  await t.call("POST", "/v1/sync", { heartbeat: { sharing: true, at: "2026-10-20T12:05:00.000Z", os: "macOS", app_version: "1" }, events: [] }, mac);
  await lost(t, { install_id: "mac-install-1", platform: "macos" });
  expect(await t.deps.db.all("SELECT id FROM device_offs")).toEqual([]);
  for (const b of [{}, { install_id: "short", platform: "macos" }, { install_id: "mac-install-1", platform: "tv" }]) {
    expect((await lost(t, b)).status).toBe(400);
  }
});
