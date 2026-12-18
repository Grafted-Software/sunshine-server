import { expect, test } from "bun:test";
import { runScheduler } from "../src/scheduler";
import { MAX_PENDING } from "../src/sync";
import { countQueries, registered, setup, withPartner, type T } from "./helpers";

const hb = (sharing = true, at = "2026-10-20T12:00:00.000Z") => ({ at, sharing, os: "iOS 27.1", app_version: "1.2.0" });
const ev = (over: Record<string, unknown> = {}) => ({
  id: crypto.randomUUID(), at: "2026-10-20T11:59:00.000Z", source: "example.com",
  category: "sexual", score: 0.95, tier: "urgent", ...over,
});
const sync = (t: T, tok: string, events: unknown[] = [], heartbeat = hb()) =>
  t.call("POST", "/v1/sync", { heartbeat, events }, tok);
const count = async (t: T, sql: string) => (await t.deps.db.first<{ n: number }>(sql))!.n;

test("sync returns settings and stores events", async () => {
  const t = setup();
  const tok = await registered(t);
  const r = await sync(t, tok, [ev({ tier: "digest", score: 0.7 })]);
  expect(r.status).toBe(200);
  expect(((await r.json()) as { settings: { digest_hour: number } }).settings.digest_hour).toBe(21);
  expect(await count(t, "SELECT COUNT(*) AS n FROM pending_events")).toBe(1);
});

test("invalid body is 400; screen text fields are not accepted", async () => {
  const t = setup();
  const tok = await registered(t);
  expect((await sync(t, tok, [ev({ score: 2 })])).status).toBe(400);
  expect((await sync(t, tok, [ev({ category: "violence" })])).status).toBe(400);
  expect((await sync(t, tok, [ev({ ocr: "secret text" })])).status).toBe(200);
  const row = await t.deps.db.first<Record<string, unknown>>("SELECT * FROM pending_events");
  expect(Object.keys(row!)).not.toContain("ocr");
});

test("an event's context is stored; a malformed value is dropped, not the event", async () => {
  const t = setup();
  const tok = await registered(t);
  const good = ev({ tier: "digest", score: 0.75, trigger: "keyword", detail: "porn*", found: "page_text", looks: 1 });
  const searched = ev({ tier: "digest", score: 0.74, trigger: "keyword", detail: "porn", found: "search", looks: 1 });
  const odd = ev({ tier: "digest", score: 0.7, trigger: "rumour", detail: "Some Page Text!", found: "everywhere", looks: 7, agreement: "most" });
  expect((await sync(t, tok, [good, searched, odd])).status).toBe(200);
  const rows = await t.deps.db.all<Record<string, unknown>>(
    "SELECT id, cause, detail, found, looks, agreement FROM pending_events ORDER BY score DESC");
  expect(rows).toEqual([
    { id: good.id, cause: "keyword", detail: "porn*", found: "page_text", looks: 1, agreement: null },
    { id: searched.id, cause: "keyword", detail: "porn", found: "search", looks: 1, agreement: null },
    { id: odd.id, cause: null, detail: null, found: null, looks: null, agreement: null },
  ]);
});

test("urgent event emails each active partner once, even on retry", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok, "a@example.com");
  await withPartner(t, tok, "b@example.com");
  const e = ev();
  await sync(t, tok, [e]);
  await sync(t, tok, [e]);
  expect(t.sent.map((m) => m.to).sort()).toEqual(["a@example.com", "b@example.com"]);
  expect(t.sent[0]!.subject).toBe("Sunshine alert for Alex");
  expect(t.sent[0]!.text).toContain("example.\u200Bcom");
  expect(t.sent[0]!.text).toContain("https://sun.test/p/stop/");
  expect(t.sent[0]!.replyTo).toBe("alex@example.com");
  expect(t.sent[0]!.idempotencyKey).toBe(`urgent:${e.id}:${(await t.deps.db.first<{ id: string }>("SELECT id FROM partners WHERE email = ?", [t.sent[0]!.to]))!.id}`);
});

test("email links and the logo use emailUrl when it is set, and the stop link answers on every host", async () => {
  const t = setup();
  t.deps.emailUrl = "https://site.test";
  const tok = await registered(t);
  await t.call("POST", "/v1/partners", { email: "a@example.com" }, tok);
  const confirm = t.sent.at(-1)!.text.match(/https:\/\/site\.test\/p\/confirm\/([\w-]+)/)![1]!;
  await t.app.request(`/p/confirm/${confirm}`, { method: "POST" });
  await sync(t, tok, [ev()]);
  const m = t.sent.at(-1)!;
  const link = m.text.match(/https:\/\/site\.test\/p\/stop\/\S+/)![0];
  expect(m.html).toContain('src="https://site.test/email/logo.png?v=2"');
  expect(m.text).not.toContain("https://sun.test/");
  // The Worker answers /p/* the same on the website host and the old API hosts, so old emails keep working.
  expect((await t.app.request(link.replace("https://site.test", "https://sun.test"))).status).toBe(200);
});

test("failed urgent email leaves emailed_at null for retry", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  t.setMailFail(true);
  await sync(t, tok, [ev()]);
  const row = await t.deps.db.first<{ emailed_at: string | null; email_attempts: number }>("SELECT emailed_at, email_attempts FROM pending_events");
  expect(row).toEqual({ emailed_at: null, email_attempts: 1 });
});

test("test events: accepted inside test mode with [TEST] prefix, dropped outside", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  await sync(t, tok, [ev({ category: "test" })]);
  expect(await count(t, "SELECT COUNT(*) AS n FROM pending_events")).toBe(0);
  await t.call("POST", "/v1/test-mode", undefined, tok);
  await sync(t, tok, [ev({ category: "test", at: "2026-10-20T12:05:00.000Z" })]);
  expect(await count(t, "SELECT COUNT(*) AS n FROM pending_events")).toBe(1);
  expect(t.sent.at(-1)!.subject).toBe("[TEST] Sunshine alert for Alex");
});

test("future event and heartbeat times are clamped to server now", async () => {
  const t = setup();
  const tok = await registered(t);
  await sync(t, tok, [ev({ tier: "digest", at: "2030-01-01T00:00:00.000Z" })], hb(false, "2030-01-01T00:00:00.000Z"));
  expect((await t.deps.db.first<{ at: string }>("SELECT at FROM pending_events"))!.at).toBe("2026-10-20T12:00:00.000Z");
  expect((await t.deps.db.first<{ started_at: string }>("SELECT started_at FROM gaps"))!.started_at).toBe("2026-10-20T12:00:00.000Z");
});

test("sharing false opens one gap; sharing true closes it", async () => {
  const t = setup();
  const tok = await registered(t);
  await sync(t, tok, [], hb(false, "2026-10-20T11:50:00.000Z"));
  await sync(t, tok, [], hb(false, "2026-10-20T11:55:00.000Z"));
  expect(await count(t, "SELECT COUNT(*) AS n FROM gaps")).toBe(1);
  await sync(t, tok, [], hb(true, "2026-10-20T12:00:00.000Z"));
  expect(await t.deps.db.first<object>("SELECT started_at, ended_at FROM gaps")).toEqual({
    started_at: "2026-10-20T11:50:00.000Z", ended_at: "2026-10-20T12:00:00.000Z",
  });
});

test("sync rate limit is 429", async () => {
  const t = setup({ syncLimiter: { limit: async () => false } });
  const tok = await registered(t);
  expect((await sync(t, tok)).status).toBe(429);
});

test("only the first 3 urgent events are emailed inline; the rest wait for retry", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  await sync(t, tok, Array.from({ length: 5 }, () => ev()));
  expect(t.sent.length).toBe(3);
  expect(await count(t, "SELECT COUNT(*) AS n FROM pending_events WHERE emailed_at IS NULL AND email_attempts = 0")).toBe(2);
});

test("at most one open gap per device is enforced by the database", async () => {
  const t = setup();
  const tok = await registered(t);
  await sync(t, tok, [], hb(false));
  const g = await t.deps.db.first<{ device_id: string }>("SELECT device_id FROM gaps");
  const n = await t.deps.db.run("INSERT INTO gaps (id, device_id, started_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING", [crypto.randomUUID(), g!.device_id, "2026-10-20T11:00:00.000Z"]);
  expect(n).toBe(0);
  expect(await count(t, "SELECT COUNT(*) AS n FROM gaps WHERE ended_at IS NULL")).toBe(1);
});

test("events past the pending cap are dropped, logged, and the sync still succeeds", async () => {
  const lines: Record<string, unknown>[] = [];
  const t = setup({ log: (l) => lines.push(l) });
  const tok = await registered(t);
  const d = (await t.deps.db.first<{ id: string; user_id: string }>("SELECT id, user_id FROM devices"))!;
  await t.deps.db.run(
    `WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < ?)
     INSERT INTO pending_events (id, user_id, device_id, at, source, category, score, tier)
     SELECT 'e' || i, ?, ?, '2026-10-20T11:00:00.000Z', 'x.com', 'sexual', 0.7, 'digest' FROM s`,
    [MAX_PENDING - 1, d.user_id, d.id]);
  const r = await sync(t, tok, [ev({ tier: "digest" }), ev({ tier: "digest" }), ev({ tier: "digest" })]);
  expect(r.status).toBe(200);
  expect(((await r.json()) as { settings: unknown }).settings).toBeDefined();
  expect(await count(t, "SELECT COUNT(*) AS n FROM pending_events")).toBe(MAX_PENDING);
  expect(lines).toContainEqual({ route: "/v1/sync", dropped: 2 });
});

const raw = (t: T, tok: string, body: unknown) => t.call("POST", "/v1/sync", body, tok);
const safariEv = (over: Record<string, unknown> = {}) => ev({ channel: "safari", source: "example.org", ...over });

test("a sync without a heartbeat stores events and leaves devices and gaps untouched", async () => {
  const t = setup();
  const tok = await registered(t);
  await sync(t, tok, [], hb(false, "2026-10-20T11:00:00.000Z")); // open gap
  const before = await t.deps.db.first<object>("SELECT sharing, last_sync_at FROM devices");
  t.advance(10);
  const r = await raw(t, tok, { events: [safariEv({ tier: "digest", score: 0.7 })] });
  expect(r.status).toBe(200);
  expect(await count(t, "SELECT COUNT(*) AS n FROM pending_events")).toBe(1);
  expect(await t.deps.db.first<object>("SELECT sharing, last_sync_at FROM devices")).toEqual(before!);
  expect(await t.deps.db.all("SELECT ended_at FROM gaps")).toEqual([{ ended_at: null }]); // still open
});

test("a sync without a heartbeat does not open a gap or refresh staleness", async () => {
  const t = setup();
  const tok = await registered(t);
  await sync(t, tok);
  t.advance(25);
  await raw(t, tok, { events: [safariEv({ tier: "digest" })] }); // would hide the stale device if it touched last_sync_at
  t.advance(10);
  await runScheduler(t.deps);
  expect((await t.deps.db.first<{ started_at: string }>("SELECT started_at FROM gaps"))!.started_at).toBe("2026-10-20T12:00:00.000Z");
});

test("a no-heartbeat sync from a never-synced device opens no gap", async () => {
  const t = setup();
  const tok = await registered(t);
  await raw(t, tok, { events: [safariEv({ tier: "digest" })] });
  expect(await count(t, "SELECT COUNT(*) AS n FROM gaps")).toBe(0);
  expect((await t.deps.db.first<{ last_sync_at: string | null }>("SELECT last_sync_at FROM devices"))!.last_sync_at).toBeNull();
});

test("channel defaults to screen, safari is stored, others are 400", async () => {
  const t = setup();
  const tok = await registered(t);
  await sync(t, tok, [ev({ tier: "digest" }), safariEv({ tier: "digest" })]);
  expect((await t.deps.db.all<{ channel: string }>("SELECT channel FROM pending_events ORDER BY channel")).map((r) => r.channel)).toEqual(["safari", "screen"]);
  expect((await sync(t, tok, [ev({ channel: "mail" })])).status).toBe(400);
});

test("urgent email says Where: Safari — <domain> for the safari channel, plain source for screen", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  await raw(t, tok, { events: [safariEv(), ev()] });
  const texts = t.sent.map((m) => m.text);
  expect(texts.some((x) => x.includes("Where: Safari — example.\u200Borg"))).toBe(true);
  expect(texts.some((x) => x.includes("Where: example.\u200Bcom\n"))).toBe(true);
});

test("safari_seen_at is clamped to now and only moves forward", async () => {
  const t = setup();
  const tok = await registered(t);
  const seen = async () => (await t.deps.db.first<{ safari_seen_at: string | null }>("SELECT safari_seen_at FROM users"))!.safari_seen_at;
  expect(await seen()).toBeNull();
  await raw(t, tok, { events: [], safari_seen_at: "2026-10-20T11:00:00.000Z" });
  expect(await seen()).toBe("2026-10-20T11:00:00.000Z");
  await raw(t, tok, { events: [], safari_seen_at: "2026-10-20T10:00:00.000Z" });
  expect(await seen()).toBe("2026-10-20T11:00:00.000Z");
  await raw(t, tok, { events: [], safari_seen_at: "2030-01-01T00:00:00.000Z" });
  expect(await seen()).toBe("2026-10-20T12:00:00.000Z");
  expect((await raw(t, tok, { events: [], safari_seen_at: "yesterday" })).status).toBe(400);
});

test("a 500-event sync stores every event in one batch, not one query per event", async () => {
  const t = setup();
  const tok = await registered(t);
  const q = countQueries(t);
  const r = await sync(t, tok, Array.from({ length: 500 }, () => ev({ tier: "digest", score: 0.7 })));
  expect(r.status).toBe(200);
  expect(q.n).toBeLessThan(15); // was about 506; Free allows 50
  expect(await count(t, "SELECT COUNT(*) AS n FROM pending_events")).toBe(500);
});

test("a resent event is stored once and only a new urgent event is emailed", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  const old = ev();
  await sync(t, tok, [old]);
  t.sent.length = 0;
  const fresh = ev();
  await sync(t, tok, [old, fresh, fresh]);
  expect(await count(t, "SELECT COUNT(*) AS n FROM pending_events")).toBe(2);
  expect(t.sent).toHaveLength(1);
});

test("a shielded event is stored at digest level and emails nobody at once (Sunshine Shield)", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok, "a@example.com");
  const sent = t.sent.length;
  const e = ev({ tier: "urgent", score: 0.95, shielded: true });
  expect((await sync(t, tok, [e, ev({ shielded: "yes" })])).status).toBe(200);
  expect(t.sent.length).toBe(sent + 1); // only the event whose malformed flag was dropped is urgent
  const row = await t.deps.db.first<{ tier: string; shielded: number | null; emailed_at: string | null }>(
    "SELECT tier, shielded, emailed_at FROM pending_events WHERE id = ?", [e.id]);
  expect(row).toEqual({ tier: "digest", shielded: 1, emailed_at: null });
  const list = await (await t.call("GET", "/v1/reports", undefined, tok)).json() as { items: { id: string; note?: string }[] };
  expect(list.items.find((i) => i.id === e.id)!.note).toContain("Sunshine Shield automatically blocked all screens and audio");
  expect(list.items.find((i) => i.id !== e.id)!.note).toBeUndefined();
});
