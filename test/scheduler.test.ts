import { expect, test } from "bun:test";
import { runScheduler, sendQueuedDigest } from "../src/scheduler";
import { countQueries, registered, setup, withPartner, type T } from "./helpers";

const hb = (sharing: boolean, at: string) => ({ at, sharing, os: "iOS 27.1", app_version: "1.2.0" });
const ev = (over: Record<string, unknown> = {}) => ({
  id: crypto.randomUUID(), at: "2026-10-20T12:00:00.000Z", source: "example.com",
  category: "sexual", score: 0.7, tier: "digest", ...over,
});
const count = async (t: T, table: string) => (await t.deps.db.first<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`))!.n;

test("stale device opens a gap back-dated to its last sync", async () => {
  const t = setup();
  const tok = await registered(t);
  await t.call("POST", "/v1/sync", { heartbeat: hb(true, "2026-10-20T12:00:00.000Z"), events: [] }, tok);
  t.advance(29);
  await runScheduler(t.deps);
  expect(await count(t, "gaps")).toBe(0);
  t.advance(2);
  await runScheduler(t.deps);
  expect((await t.deps.db.first<{ started_at: string }>("SELECT started_at FROM gaps"))!.started_at).toBe("2026-10-20T12:00:00.000Z");
});

test("urgent retries stop after 6 attempts", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  t.setMailFail(true);
  await t.call("POST", "/v1/sync", { heartbeat: hb(true, "2026-10-20T12:00:00.000Z"), events: [ev({ tier: "urgent", score: 0.95 })] }, tok);
  for (let i = 0; i < 10; i++) await runScheduler(t.deps);
  expect((await t.deps.db.first<{ email_attempts: number }>("SELECT email_attempts FROM pending_events"))!.email_attempts).toBe(6);
  t.setMailFail(false);
  await runScheduler(t.deps);
  expect(t.sent.filter((m) => m.subject.includes("alert"))).toHaveLength(0);
});

test("digest: sends, writes a report, deletes events and closed gaps, carries open gaps", async () => {
  const t = setup();
  const tok = await registered(t);
  await t.call("PUT", "/v1/settings", { thresholds: { digest: 0.5, urgent: 0.95 } }, tok);
  await withPartner(t, tok);
  await t.call("POST", "/v1/sync", { heartbeat: hb(false, "2026-10-20T12:00:00.000Z"), events: [ev(), ev({ tier: "urgent", score: 0.97 })] }, tok);
  t.advance(30);
  await t.call("POST", "/v1/sync", { heartbeat: hb(true, "2026-10-20T12:30:00.000Z"), events: [] }, tok);
  t.advance(10);
  await t.call("POST", "/v1/sync", { heartbeat: hb(false, "2026-10-20T12:40:00.000Z"), events: [] }, tok);
  t.sent.length = 0;
  t.setTime("2026-10-20T21:00:00.000Z"); // 21:00 UTC = digest hour
  await runScheduler(t.deps);

  const digest = t.sent.find((m) => /report/.test(m.subject))!;
  expect(digest.subject).toBe("Alex's daily report: 2 alerts, 1 issue");
  expect(digest.text).toContain("Alerts: 1 urgent, 1 concerning");
  expect(digest.text).toContain("example.\u200Bcom  urgent, almost certain (97% confidence)");
  expect(digest.text).toContain("example.\u200Bcom  concerning, likely (70% confidence)");
  expect(digest.text).not.toContain("Screen sharing");
  expect(digest.text).toContain("Issues:\n  Tue, Oct 20, 12:00 PM: Sensitivity changed from High to Custom (alerts at 50%, urgent at 95%)");
  expect(digest.text).toContain("https://sun.test/p/stop/");

  expect(await count(t, "pending_events")).toBe(0);
  expect(await t.deps.db.all("SELECT started_at, ended_at FROM gaps")).toEqual([{ started_at: "2026-10-20T21:00:00.000Z", ended_at: null }]);
  expect(await t.deps.db.first<Record<string, number>>("SELECT flags_digest, flags_urgent, flags_test, minutes_off, emails_ok, emails_failed FROM reports")).toEqual({
    flags_digest: 1, flags_urgent: 1, flags_test: 0, minutes_off: 530, emails_ok: 1, emails_failed: 0,
  });
  expect((await t.deps.db.first<{ settings_changes: string }>("SELECT settings_changes FROM users"))!.settings_changes).toBe("[]");

  t.sent.length = 0;
  await runScheduler(t.deps);
  expect(t.sent).toHaveLength(0); // not due again today
});

test("failed digest send keeps everything for the next run", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  await t.call("POST", "/v1/sync", { heartbeat: hb(true, "2026-10-20T12:00:00.000Z"), events: [ev()] }, tok);
  t.setTime("2026-10-20T21:00:00.000Z");
  t.setMailFail(true);
  await runScheduler(t.deps);
  expect(await count(t, "reports")).toBe(0);
  expect(await count(t, "pending_events")).toBe(1);
  t.setMailFail(false);
  await runScheduler(t.deps);
  expect(await count(t, "reports")).toBe(1);
});

test("no partners: digest is skipped and events wait until a partner confirms", async () => {
  const t = setup();
  const tok = await registered(t);
  await t.call("POST", "/v1/sync", { heartbeat: hb(true, "2026-10-20T12:00:00.000Z"), events: [ev()] }, tok);
  t.setTime("2026-10-20T21:00:00.000Z");
  await runScheduler(t.deps);
  expect(t.sent).toHaveLength(0);
  expect(await count(t, "reports")).toBe(0);
  expect(await count(t, "pending_events")).toBe(1);
});
test("test events go to the user alone: never to partners, never in the report or the Reports list", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  await t.call("POST", "/v1/test-mode", undefined, tok);
  await t.call("POST", "/v1/sync", {
    heartbeat: hb(true, "2026-10-20T12:00:00.000Z"), events: [ev({ category: "test", tier: "urgent", score: 0.95 })],
  }, tok);
  const urgent = t.sent.filter((m) => /alert/.test(m.subject));
  expect(urgent.map((m) => [m.to, m.subject])).toEqual([["alex@example.com", "[TEST] Sunshine alert for Alex"]]);
  expect(urgent[0].text).not.toContain("Stop receiving");
  const list = (await (await t.call("GET", "/v1/reports", undefined, tok)).json()) as { items: unknown[] };
  expect(list.items).toEqual([]);
  t.setTime("2026-10-20T21:00:00.000Z");
  await runScheduler(t.deps);
  const digest = t.sent.find((m) => /report/.test(m.subject))!;
  expect(digest.to).toBe("pat@example.com");
  expect(digest.text).not.toContain("Test mode events");
  expect((await t.deps.db.first<{ flags_test: number }>("SELECT flags_test FROM reports"))!.flags_test).toBe(1);
});

test("reports older than retention and expired login codes are deleted", async () => {
  const t = setup({ reportRetentionDays: 90 });
  await t.deps.db.run(
    "INSERT INTO reports VALUES ('r1', 'u', 'a', 'b', '2026-07-01T00:00:00.000Z', 0, 0, 0, 0, 0, 0)");
  await t.deps.db.run(
    "INSERT INTO reports VALUES ('r2', 'u', 'a', 'b', '2026-10-15T00:00:00.000Z', 0, 0, 0, 0, 0, 0)");
  await t.deps.db.run(
    "INSERT INTO login_codes (code_hash, user_id, challenge, platform, name, expires_at) VALUES ('c', 'u', 'x', 'ios', 'n', '2026-10-20T11:00:00.000Z')");
  await runScheduler(t.deps);
  expect(await t.deps.db.all("SELECT id FROM reports")).toEqual([{ id: "r2" }]);
  expect(await count(t, "login_codes")).toBe(0);
});

test("an event and a settings change that land during the send survive the digest", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  await t.call("POST", "/v1/sync", { heartbeat: hb(true, "2026-10-20T12:00:00.000Z"), events: [ev()] }, tok);
  t.setTime("2026-10-20T21:00:00.000Z");
  const orig = t.deps.mail.send;
  t.deps.mail.send = async (m) => {
    if (/report/.test(m.subject)) {
      await t.call("POST", "/v1/sync", { heartbeat: hb(true, "2026-10-20T21:00:00.000Z"), events: [ev({ at: "2026-10-20T20:59:00.000Z" })] }, tok);
      await t.call("PUT", "/v1/settings", { thresholds: { digest: 0.4, urgent: 0.95 } }, tok);
    }
    return orig(m);
  };
  await runScheduler(t.deps);
  expect(await count(t, "reports")).toBe(1);
  expect(await count(t, "pending_events")).toBe(1);
  expect((await t.deps.db.first<{ settings_changes: string }>("SELECT settings_changes FROM users"))!.settings_changes).toContain("Sensitivity changed");
});

test("one failing partner does not block the digest or cause a resend", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok, "pat@example.com");
  await withPartner(t, tok, "bad@example.com");
  const logs: unknown[] = [];
  t.deps.log = (l) => { logs.push(l); };
  const orig = t.deps.mail.send;
  t.deps.mail.send = async (m) => (m.to === "bad@example.com" ? false : orig(m));
  await t.call("POST", "/v1/sync", { heartbeat: hb(true, "2026-10-20T12:00:00.000Z"), events: [ev()] }, tok);
  t.setTime("2026-10-20T21:00:00.000Z");
  await runScheduler(t.deps);
  expect(t.sent.filter((m) => /report/.test(m.subject) && m.to === "pat@example.com")).toHaveLength(1);
  expect(await count(t, "reports")).toBe(1);
  expect(logs).toContainEqual({ scheduler: "digest", user: expect.any(String), partner_failed: true });
  t.sent.length = 0;
  await runScheduler(t.deps);
  expect(t.sent).toHaveLength(0);
});

test("a user with an invalid time zone does not stop another user's digest", async () => {
  const t = setup();
  await registered(t, "bad");
  await t.deps.db.run("UPDATE users SET tz = 'Bad/Zone'");
  const tok = await registered(t, "alex");
  await withPartner(t, tok);
  t.setTime("2026-10-20T21:00:00.000Z");
  await runScheduler(t.deps);
  expect(t.sent.filter((m) => /report/.test(m.subject))).toHaveLength(1);
  expect(await count(t, "reports")).toBe(1);
});

test("a device that signs in and never syncs shows up as off after 30 minutes", async () => {
  const t = setup();
  await registered(t);
  t.advance(29);
  await runScheduler(t.deps);
  expect(await count(t, "gaps")).toBe(0);
  t.advance(2);
  await runScheduler(t.deps);
  expect((await t.deps.db.first<{ started_at: string }>("SELECT started_at FROM gaps"))!.started_at).toBe("2026-10-20T12:00:00.000Z");
});

test("a gap closes at server time, so a set-back device clock can't shorten it", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  await t.call("PUT", "/v1/settings", { digest_hour: 20 }, tok);
  t.setTime("2026-10-20T13:00:00.000Z");
  await t.call("POST", "/v1/sync", { heartbeat: hb(true, "2026-10-20T13:00:00.000Z"), events: [] }, tok);
  t.setTime("2026-10-20T17:00:00.000Z");
  await runScheduler(t.deps); // stale gap opens, back-dated to 13:00
  t.setTime("2026-10-20T20:00:00.000Z");
  await t.call("POST", "/v1/sync", { heartbeat: hb(true, "2026-10-20T12:00:00.000Z"), events: [] }, tok);
  expect((await t.deps.db.first<{ ended_at: string }>("SELECT ended_at FROM gaps"))!.ended_at).toBe("2026-10-20T20:00:00.000Z");
  t.setTime("2026-10-20T20:10:00.000Z");
  await runScheduler(t.deps);
  expect(t.sent.find((m) => /report/.test(m.subject))!.subject).toBe("Alex's report: all clear");
  expect((await t.deps.db.first<{ minutes_off: number }>("SELECT minutes_off FROM reports"))!.minutes_off).toBe(420);
});

test("a digest with only gaps and routine settings changes is all clear", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  await t.call("PUT", "/v1/settings", { tz: "America/Chicago", digest_hour: 15 }, tok);
  await t.call("POST", "/v1/sync", { heartbeat: hb(false, "2026-10-20T12:00:00.000Z"), events: [] }, tok);
  t.setTime("2026-10-20T21:00:00.000Z");
  await runScheduler(t.deps);
  const m = t.sent.find((m) => /report/.test(m.subject))!;
  expect(m.subject).toBe("Alex's report: all clear");
  expect(m.text).toContain("✓ All clear\nNo alerts or issues for Alex today.\nLet them know they're doing a good job.");
  expect(m.text).not.toMatch(/Screen sharing|Time zone|Digest hour|devices/);
  expect(m.html).toContain("Let them know they're doing a good job.");
});

test("urgent retries are capped at 100 per run", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  t.setMailFail(true);
  const d = (await t.deps.db.first<{ id: string; user_id: string }>("SELECT id, user_id FROM devices"))!;
  await t.deps.db.run(
    `WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < 150)
     INSERT INTO pending_events (id, user_id, device_id, at, source, category, score, tier)
     SELECT 'e' || i, ?, ?, '2026-10-20T11:00:00.000Z', 'x.com', 'sexual', 0.95, 'urgent' FROM s`, [d.user_id, d.id]);
  await runScheduler(t.deps);
  expect(await count(t, "pending_events WHERE email_attempts = 1")).toBe(100);
});

test("digest lists at most 50 events but counts them all", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  const d = (await t.deps.db.first<{ id: string; user_id: string }>("SELECT id, user_id FROM devices"))!;
  await t.deps.db.run(
    `WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < 60)
     INSERT INTO pending_events (id, user_id, device_id, at, source, category, score, tier)
     SELECT 'e' || i, ?, ?, '2026-10-20T11:00:00.000Z', 'x.com', 'sexual', 0.7, 'digest' FROM s`, [d.user_id, d.id]);
  t.setTime("2026-10-20T21:00:00.000Z");
  await runScheduler(t.deps);
  const text = t.sent.find((m) => /report/.test(m.subject))!.text;
  expect(text).toContain("Alerts: 0 urgent, 60 concerning");
  expect(text.split("\n").filter((l) => l.includes("x.\u200Bcom"))).toHaveLength(50);
  expect(text).toContain("  …and 10 more");
});

async function digestText(t: T, tok: string) {
  await withPartner(t, tok);
  t.setTime("2026-10-20T21:00:00.000Z");
  await runScheduler(t.deps);
  return t.sent.find((m) => /report/.test(m.subject))!.text;
}
const setSafari = (t: T, seen: string | null, enabled = 1, enabledAt: string | null = "2026-10-01T00:00:00.000Z") =>
  t.deps.db.run("UPDATE users SET safari_seen_at = ?, safari_enabled = ?, safari_enabled_at = ?", [seen, enabled, enabledAt]);

test("digest: whole-time wording, safari event lines, and the active Safari line", async () => {
  const t = setup();
  const tok = await registered(t);
  await t.call("POST", "/v1/sync", { heartbeat: hb(true, "2026-10-20T12:00:00.000Z"), events: [ev({ channel: "safari", source: "example.org" }), ev({ source: "example.net" })] }, tok);
  t.setTime("2026-10-20T20:30:00.000Z");
  await t.call("POST", "/v1/sync", { events: [], safari_seen_at: "2026-10-20T20:30:00.000Z" }, tok);
  await t.call("POST", "/v1/monitoring", { source: "safari", state: "on" }, tok);
  t.setTime("2026-10-20T20:55:00.000Z");
  await t.call("POST", "/v1/sync", { heartbeat: hb(true, "2026-10-20T20:55:00.000Z"), events: [] }, tok);
  const text = await digestText(t, tok);
  expect(text).not.toContain("Screen sharing");
  expect(text).not.toContain("Monitoring");
  expect(text).toContain("  Safari — example.\u200Borg  ");
  expect(text).toContain("  example.\u200Bnet  ");
  expect(text).not.toContain("Safari monitoring");
  expect(text).not.toContain("hasn't reported");
});

test("digest: stale Safari line when enabled and last seen over 3 days ago, or never", async () => {
  for (const [seen, n] of [["2026-10-16T21:00:00.000Z", "4 days"], [null, null]] as const) {
    const t = setup();
    const tok = await registered(t);
    await t.call("POST", "/v1/sync", { heartbeat: hb(true, "2026-10-20T12:00:00.000Z"), events: [] }, tok);
    await setSafari(t, seen);
    t.setTime("2026-10-20T20:55:00.000Z");
    await t.call("POST", "/v1/sync", { heartbeat: hb(true, "2026-10-20T20:55:00.000Z"), events: [] }, tok);
    const text = await digestText(t, tok);
    expect(text).toContain("The Safari extension hasn't reported");
    expect(text).toContain("it may be turned off in iOS Settings.");
    if (n) expect(text).toContain(`hasn't reported in ${n} —`);
    expect(text).not.toContain("Safari monitoring active");
  }
});

test("digest: no stale Safari line until Safari has been on for 3 days", async () => {
  const cases = [
    { enabledAt: "2026-10-19T21:00:00.000Z", seen: null, line: null }, // on 1 day, never reported
    { enabledAt: "2026-10-16T21:00:00.000Z", seen: null, line: "hasn't reported yet" }, // on 4 days, never reported
    { enabledAt: "2026-10-15T21:00:00.000Z", seen: "2026-10-16T21:00:00.000Z", line: "hasn't reported in 4 days" }, // on 5 days, last seen 4 days ago
  ];
  for (const c of cases) {
    const t = setup();
    const tok = await registered(t);
    await t.call("POST", "/v1/sync", { heartbeat: hb(true, "2026-10-20T12:00:00.000Z"), events: [] }, tok);
    await setSafari(t, c.seen, 1, c.enabledAt);
    t.setTime("2026-10-20T20:55:00.000Z");
    await t.call("POST", "/v1/sync", { heartbeat: hb(true, "2026-10-20T20:55:00.000Z"), events: [] }, tok);
    const text = await digestText(t, tok);
    if (c.line) expect(text).toContain(c.line);
    else expect(text).not.toContain("hasn't reported");
  }
});

test("digest: no Safari line when disabled, or when seen between 3 days ago and the period start", async () => {
  for (const [seen, enabled] of [[null, 0], ["2026-10-10T00:00:00.000Z", 0], ["2026-10-18T21:00:00.000Z", 1]] as const) {
    const t = setup();
    const tok = await registered(t);
    await t.call("POST", "/v1/sync", { heartbeat: hb(true, "2026-10-20T12:00:00.000Z"), events: [] }, tok);
    await setSafari(t, seen, enabled);
    t.setTime("2026-10-20T20:55:00.000Z");
    await t.call("POST", "/v1/sync", { heartbeat: hb(true, "2026-10-20T20:55:00.000Z"), events: [] }, tok);
    expect(await digestText(t, tok)).not.toContain("Safari");
  }
});

test("send-now sends the report at once, then waits 10 minutes; needs a confirmed partner", async () => {
  const t = setup();
  const tok = await registered(t);
  expect((await t.call("POST", "/v1/reports/send-now", undefined, tok)).status).toBe(409);
  await withPartner(t, tok);
  expect((await t.call("POST", "/v1/reports/send-now", undefined, tok)).status).toBe(200);
  expect(t.sent.some((m) => /report/.test(m.subject))).toBe(true);
  expect((await t.call("POST", "/v1/reports/send-now", undefined, tok)).status).toBe(429);
});

test("two reports for the same period with different content get different idempotency keys", async () => {
  const { sendDigest } = await import("../src/digest");
  const { getUser } = await import("../src/users");
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  const u = await getUser(t.deps, (await t.deps.db.first<{ id: string }>("SELECT id FROM users"))!.id);
  await sendDigest(t.deps, u, u.created_at);
  await t.deps.db.run("UPDATE users SET settings_changes = ? WHERE id = ?", [JSON.stringify([{ at: u.created_at, text: "Safari monitoring turned off" }]), u.id]);
  await sendDigest(t.deps, await getUser(t.deps, u.id), u.created_at);
  const keys = t.sent.filter((m) => /report/.test(m.subject)).map((m) => m.idempotencyKey);
  expect(keys.length).toBe(2);
  expect(keys[0]).not.toBe(keys[1]);
});

test("the scheduler budget caps digests per run; the rest go out on the next run", async () => {
  const t = setup({ schedulerBudget: { digests: 1, urgentRetries: 1 } });
  for (const name of ["alice", "bobby"]) { const tok = await registered(t, name); await withPartner(t, tok, `${name}@p.test`); }
  t.setTime("2026-10-20T21:00:00.000Z");
  await runScheduler(t.deps);
  expect(t.sent.filter((m) => /report/.test(m.subject)).length).toBe(1);
  await runScheduler(t.deps);
  expect(t.sent.filter((m) => /report/.test(m.subject)).length).toBe(2);
});

test("users without a confirmed partner don't use up the digest budget", async () => {
  const t = setup({ schedulerBudget: { digests: 1, urgentRetries: 1 } });
  await registered(t, "aaron"); // oldest, no partner
  const tok = await registered(t, "bella");
  await withPartner(t, tok, "bella@p.test");
  t.setTime("2026-10-20T21:00:00.000Z");
  await runScheduler(t.deps);
  expect(t.sent.filter((m) => /report/.test(m.subject)).length).toBe(1);
});

test("many stale devices open their gaps in one query, with unique UUID ids", async () => {
  const t = setup();
  for (const name of ["alice", "bobby", "carol", "danny", "erika"]) {
    const tok = await registered(t, name);
    await t.call("POST", "/v1/sync", { heartbeat: hb(true, "2026-10-20T12:00:00.000Z"), events: [] }, tok);
  }
  t.advance(31);
  const q = countQueries(t);
  await runScheduler(t.deps);
  const gaps = await t.deps.db.all<{ id: string; started_at: string }>("SELECT id, started_at FROM gaps");
  expect(gaps).toHaveLength(5);
  expect(gaps.every((g) => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(g.id))).toBe(true);
  expect(new Set(gaps.map((g) => g.id)).size).toBe(5);
  expect(gaps.every((g) => g.started_at === "2026-10-20T12:00:00.000Z")).toBe(true);
  expect(q.n).toBeLessThan(9); // stale gaps, retries, off checks, users, two cleanups; not one per device
  await runScheduler(t.deps);
  expect(await count(t, "gaps")).toBe(5); // already open, not opened twice
});

test("with a digest queue the scheduler queues every due user and sends nothing itself", async () => {
  const queued: string[] = [];
  const t = setup({ schedulerBudget: { digests: 1, urgentRetries: 1 }, digestQueue: { send: async (ids) => { queued.push(...ids); } } });
  for (const name of ["alice", "bobby", "carol"]) { const tok = await registered(t, name); await withPartner(t, tok, `${name}@p.test`); }
  await registered(t, "danny"); // no partner, never queued
  t.setTime("2026-10-20T21:00:00.000Z");
  await runScheduler(t.deps);
  expect(queued).toHaveLength(3); // past the budget of 1
  expect(t.sent.filter((m) => /report/.test(m.subject))).toHaveLength(0);

  for (const id of queued) expect(await sendQueuedDigest(t.deps, id)).toBe(true);
  expect(t.sent.filter((m) => /report/.test(m.subject))).toHaveLength(3);
  expect(await count(t, "reports")).toBe(3);

  // A duplicate job (queued again before the first was sent) sends nothing.
  for (const id of queued) await sendQueuedDigest(t.deps, id);
  expect(t.sent.filter((m) => /report/.test(m.subject))).toHaveLength(3);
  queued.length = 0;
  await runScheduler(t.deps);
  expect(queued).toHaveLength(0);
});

test("a queued digest whose mail fails returns false and stays due for the next run", async () => {
  const queued: string[] = [];
  const t = setup({ digestQueue: { send: async (ids) => { queued.push(...ids); } } });
  const tok = await registered(t);
  await withPartner(t, tok);
  t.setTime("2026-10-20T21:00:00.000Z");
  await runScheduler(t.deps);
  t.setMailFail(true);
  expect(await sendQueuedDigest(t.deps, queued[0]!)).toBe(false);
  expect(await count(t, "reports")).toBe(0);
  queued.length = 0;
  t.advance(15);
  await runScheduler(t.deps);
  expect(queued).toHaveLength(1);
});

type ReportItem = { id: string; what: string; evidence: string; confidence: string; where: string; tier: string; status: string; reported_at: string | null };
const reports = async (t: T, tok: string) =>
  ((await (await t.call("GET", "/v1/reports", undefined, tok)).json()) as { items: ReportItem[]; days: number });

test("reports list: the user's alerts as partners were sent them, before and after the digest, kept 30 days", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  const word = ev({ score: 0.75, trigger: "keyword", detail: "porn", found: "page_text", channel: "safari", source: "news.example" });
  const explicit = ev({ id: crypto.randomUUID(), tier: "urgent", score: 0.97, at: "2026-10-20T11:59:30.000Z",
    trigger: "explicit", found: "screen", looks: 2, agreement: "two_models" });
  await t.call("POST", "/v1/sync", { heartbeat: hb(true, "2026-10-20T12:00:00.000Z"), events: [word, explicit] }, tok);

  let r = await reports(t, tok);
  expect(r.days).toBe(30);
  // Newest first.
  expect(r.items.map((i) => [i.id, i.status])).toEqual([[word.id, "next_report"], [explicit.id, "emailed"]]);
  expect(r.items[0]).toMatchObject({ where: "Safari — news.example", what: `the listed word "porn" in the page text`, confidence: "", tier: "digest" });
  expect(r.items[1]).toMatchObject({ what: "explicit content on screen", evidence: "confirmed on a second look, two models agreed", confidence: "almost certain (97% confidence)" });

  t.setTime("2026-10-20T21:00:00.000Z");
  await runScheduler(t.deps);
  expect(await count(t, "pending_events")).toBe(0);
  r = await reports(t, tok);
  expect(r.items.map((i) => [i.status, i.reported_at])).toEqual([
    ["reported", "2026-10-20T21:00:00.000Z"], ["reported", "2026-10-20T21:00:00.000Z"],
  ]);
  expect(r.items[0]!.what).toBe(`the listed word "porn" in the page text`);

  // Another user sees none of them.
  const other = await registered(t, "pat");
  expect((await reports(t, other)).items).toEqual([]);

  // Pruned after 30 days.
  t.setTime("2026-11-20T21:00:00.000Z");
  await runScheduler(t.deps);
  expect(await count(t, "alerts")).toBe(0);
});

test("deleting the account deletes its kept alerts", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  await t.call("POST", "/v1/sync", { heartbeat: hb(true, "2026-10-20T12:00:00.000Z"), events: [ev()] }, tok);
  t.setTime("2026-10-20T21:00:00.000Z");
  await runScheduler(t.deps);
  expect(await count(t, "alerts")).toBe(1);
  await t.call("DELETE", "/v1/account", undefined, tok);
  expect(await count(t, "alerts")).toBe(0);
});

test("false alarms: marked before the report, the report shows it; once the report has gone out it can't be marked or unmarked", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  const a = ev({ trigger: "suggestive", detail: "revealing", found: "image", channel: "safari", source: "news.example", score: 0.55 });
  const b = ev({ id: crypto.randomUUID(), at: "2026-10-20T11:59:30.000Z", source: "shop.example", score: 0.62 });
  const test_ = ev({ id: crypto.randomUUID(), category: "test", source: "dogs.example" });
  await t.call("POST", "/v1/sync", { heartbeat: hb(true, "2026-10-20T12:00:00.000Z"), events: [a, b, test_] }, tok);
  const mark = (id: string, on: boolean, token = tok) => t.call("POST", `/v1/reports/${id}/false-alarm`, { false_alarm: on }, token);
  type Item = { id: string; false_alarm: boolean; false_alarm_locked: boolean };
  const items = async () => (await (await t.call("GET", "/v1/reports", undefined, tok)).json() as { items: Item[] }).items;

  // Bad bodies, other users' alerts, unknown ids and test events.
  expect((await t.call("POST", `/v1/reports/${a.id}/false-alarm`, { false_alarm: "yes" }, tok)).status).toBe(400);
  expect((await mark(a.id, true, await registered(t, "pat"))).status).toBe(404);
  expect((await mark(crypto.randomUUID(), true)).status).toBe(404);
  expect((await mark(test_.id, true)).status).toBe(404);

  // Marked, unmarked and marked again before the report: it can still change.
  expect((await mark(a.id, true)).status).toBe(200);
  expect((await mark(a.id, false)).status).toBe(200);
  expect((await mark(a.id, true)).status).toBe(200);
  expect((await items()).find((i) => i.id === a.id)).toMatchObject({ false_alarm: true, false_alarm_locked: false });
  expect((await items()).find((i) => i.id === b.id)).toMatchObject({ false_alarm: false, false_alarm_locked: false });

  t.setTime("2026-10-20T21:00:00.000Z");
  await runScheduler(t.deps);
  const report = t.sent.filter((m) => /report/.test(m.subject)).at(-1)!;
  expect(report.text).toContain("Alerts: 0 urgent, 2 concerning, 1 marked as a false alarm");
  expect(report.text).toContain("news.\u200Bexample  revealing clothing in an image  concerning, possible, not certain (55% confidence) — marked as a false alarm by Alex");
  expect(report.text).not.toMatch(/shop\.\u200Bexample.*false alarm/);
  expect(report.html).toContain(">False alarm</span>");

  // The report has gone out: neither can be marked or unmarked, and the reports list keeps the mark it showed.
  expect((await mark(a.id, false)).status).toBe(409);
  expect((await mark(b.id, true)).status).toBe(409);
  expect((await items()).find((i) => i.id === a.id)).toMatchObject({ false_alarm: true, false_alarm_locked: true });
  expect((await items()).find((i) => i.id === b.id)).toMatchObject({ false_alarm: false, false_alarm_locked: true });

  // The next report has nothing more to say about them.
  t.setTime("2026-10-21T21:00:00.000Z");
  await runScheduler(t.deps);
  const next = t.sent.filter((m) => /report/.test(m.subject)).at(-1)!;
  expect(next.subject).toContain("all clear");
  expect(next.text).not.toContain("example");
});
