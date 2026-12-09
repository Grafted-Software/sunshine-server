import { expect, test } from "bun:test";
import { registered, setup } from "./helpers";
import type { Change } from "../src/users";

const changes = async (t: ReturnType<typeof setup>) =>
  JSON.parse((await t.deps.db.first<{ settings_changes: string }>("SELECT settings_changes FROM users"))!.settings_changes) as Change[];

test("defaults: new accounts start on High", async () => {
  const t = setup();
  const tok = await registered(t);
  expect(await (await t.call("GET", "/v1/settings", undefined, tok)).json()).toEqual({
    name: "Alex", tz: "UTC", digest_freq: "daily", digest_hour: 21,
    thresholds: { digest: 0.45, urgent: 0.8 }, test_until: null,
  });
});

test("PUT updates and records a change line per changed field", async () => {
  const t = setup();
  const tok = await registered(t);
  const r = await t.call("PUT", "/v1/settings", { tz: "America/Chicago", digest_freq: "weekly", thresholds: { digest: 0.5, urgent: 0.95 } }, tok);
  expect(r.status).toBe(200);
  const s = (await r.json()) as { tz: string; digest_freq: string };
  expect(s.tz).toBe("America/Chicago");
  expect(s.digest_freq).toBe("weekly");
  expect((await changes(t)).map((c) => c.text)).toEqual([
    "Time zone changed from UTC to America/Chicago",
    "Digest changed from daily to weekly",
    "Sensitivity changed from High to Custom (alerts at 50%, urgent at 95%)",
  ]);
});

test("PUT rejects a bad time zone and digest >= urgent", async () => {
  const t = setup();
  const tok = await registered(t);
  expect((await t.call("PUT", "/v1/settings", { tz: "Mars/Base" }, tok)).status).toBe(400);
  expect((await t.call("PUT", "/v1/settings", { thresholds: { digest: 0.9, urgent: 0.9 } }, tok)).status).toBe(400);
});

test("test mode lasts 60 minutes and is recorded", async () => {
  const t = setup();
  const tok = await registered(t);
  const r = await t.call("POST", "/v1/test-mode", undefined, tok);
  expect(await r.json()).toEqual({ test_until: "2026-10-20T13:00:00.000Z" });
  t.advance(59);
  expect(((await (await t.call("GET", "/v1/settings", undefined, tok)).json()) as { test_until: string | null }).test_until).toBe("2026-10-20T13:00:00.000Z");
  t.advance(2);
  expect(((await (await t.call("GET", "/v1/settings", undefined, tok)).json()) as { test_until: string | null }).test_until).toBeNull();
  expect((await changes(t)).map((c) => c.text)).toEqual(["Test mode turned on for 60 minutes"]);
});

test("test mode can end early", async () => {
  const t = setup();
  const tok = await registered(t);
  await t.call("POST", "/v1/test-mode", undefined, tok);
  t.advance(10);
  expect(await (await t.call("DELETE", "/v1/test-mode", undefined, tok)).json()).toEqual({ test_until: null });
  expect((await changes(t)).map((c) => c.text)).toEqual(["Test mode turned on for 60 minutes", "Test mode turned off early"]);
});

test("thresholds are rounded to 2 decimals before comparing", async () => {
  const t = setup();
  const tok = await registered(t);
  expect((await t.call("PUT", "/v1/settings", { thresholds: { digest: 0.454, urgent: 0.8 } }, tok)).status).toBe(200);
  expect(await changes(t)).toEqual([]);
});

test("a digest hour change is recorded", async () => {
  const t = setup();
  const tok = await registered(t);
  expect((await t.call("PUT", "/v1/settings", { digest_hour: 22 }, tok)).status).toBe(200);
  expect((await changes(t)).map((c) => c.text)).toEqual(["Digest hour changed from 21:00 to 22:00"]);
});

test("an empty PUT changes nothing", async () => {
  const t = setup();
  const tok = await registered(t);
  expect((await t.call("PUT", "/v1/settings", {}, tok)).status).toBe(200);
  expect(await changes(t)).toEqual([]);
});

test("only an account in DEVELOPER_EMAILS is told it's a developer", async () => {
  const t = setup({ developerEmails: ["alex@example.com"] });
  const dev = await registered(t);
  const other = await registered(t, "pat");
  expect(((await (await t.call("GET", "/v1/settings", undefined, dev)).json()) as { developer?: boolean }).developer).toBe(true);
  expect("developer" in ((await (await t.call("GET", "/v1/settings", undefined, other)).json()) as object)).toBe(false);
});
