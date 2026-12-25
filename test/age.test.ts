import { expect, test } from "bun:test";
import { runScheduler } from "../src/scheduler";
import { registered, setup, type T, withPartner } from "./helpers";

const event = (id: string) => ({ id, at: "2026-10-20T12:00:00.000Z", source: "example.com", category: "sexual", score: 0.95, tier: "urgent" });
const sync = async (t: T, tok: string, id: string) =>
  (await t.call("POST", "/v1/sync", { events: [event(id)] }, tok)).json() as Promise<{ settings: { age?: string; guardian?: string } }>;
const lastLink = (t: T) => t.sent.at(-1)!.text.match(/\/p\/confirm\/([\w-]+)/)![1]!;
const agree = (t: T, link: string, form = "guardian=yes") =>
  t.app.request(`/p/confirm/${link}`, { method: "POST", body: form, headers: { "content-type": "application/x-www-form-urlencoded" } });
const stored = async (t: T) => (await t.deps.db.first<{ n: number }>("SELECT COUNT(*) AS n FROM pending_events"))!.n;
const ID = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];

async function teen(over = {}) {
  const t = setup(over);
  const tok = await registered(t);
  await t.call("PUT", "/v1/age", { group: "teen" }, tok);
  return { t, tok };
}

test("an adult's reports are unchanged", async () => {
  const t = setup();
  const tok = await registered(t);
  expect(await (await t.call("PUT", "/v1/age", { group: "adult" }, tok)).json()).toMatchObject({ age: "adult" });
  await withPartner(t, tok);
  expect((await sync(t, tok, ID[0]!)).settings.guardian).toBeUndefined();
  expect(t.sent).toHaveLength(1);
});

test("a teen's events are dropped until a parent or guardian agrees", async () => {
  const { t, tok } = await teen();
  expect((await sync(t, tok, ID[0]!)).settings).toMatchObject({ age: "teen", guardian: "needed" });
  expect(await stored(t)).toBe(0);

  expect((await t.call("POST", "/v1/partners", { email: "mom@example.com" }, tok)).status).toBe(201);
  expect(t.sent[0]!.subject).toContain("parent or guardian");
  const link = lastLink(t);
  const page = await (await t.app.request(`/p/confirm/${link}`)).text();
  expect(page).toContain("parent or legal guardian");
  expect(page).toContain("https://freesunshine.app/terms");

  // The box is the agreement: without it nothing changes.
  expect((await agree(t, link, "")).status).toBe(400);
  expect((await sync(t, tok, ID[0]!)).settings.guardian).toBe("needed");

  expect((await agree(t, link)).status).toBe(200);
  t.sent.length = 0;
  expect((await sync(t, tok, ID[1]!)).settings).toMatchObject({ age: "teen" });
  expect(t.sent.map((m) => m.to)).toEqual(["mom@example.com"]);
});

test("a teen's first partner is the parent, then anyone", async () => {
  const { t, tok } = await teen();
  expect((await t.call("POST", "/v1/partners", { email: "alex@example.com" }, tok)).status).toBe(400);
  await t.call("POST", "/v1/partners", { email: "mom@example.com" }, tok);
  const second = await t.call("POST", "/v1/partners", { email: "friend@example.com" }, tok);
  expect(second.status).toBe(409);
  expect(await second.json()).toEqual({ error: "guardian_first" });
  await agree(t, lastLink(t));
  expect((await t.call("POST", "/v1/partners", { email: "friend@example.com" }, tok)).status).toBe(201);
  expect(t.sent.at(-1)!.subject).toContain("accountability partner");
});

test("when the parent stops, nobody gets reports", async () => {
  const { t, tok } = await teen();
  await t.call("POST", "/v1/partners", { email: "mom@example.com" }, tok);
  const mom = lastLink(t);
  await agree(t, mom);
  await withPartner(t, tok, "friend@example.com");
  await t.app.request(`/p/stop/${mom}`, { method: "POST" });
  expect((await sync(t, tok, ID[2]!)).settings.guardian).toBe("needed");
  t.advance(3 * 24 * 60);
  await runScheduler(t.deps);
  expect(t.sent).toHaveLength(0);
  expect((await t.call("POST", "/v1/reports/send-now", undefined, tok)).status).toBe(409);
});

test("a partner from before must agree again as the parent", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  await t.call("PUT", "/v1/age", { group: "teen" }, tok);
  t.advance(25 * 60);
  expect((await t.call("POST", "/v1/partners", { email: "pat@example.com" }, tok)).status).toBe(201);
  await agree(t, lastLink(t));
  expect((await sync(t, tok, ID[0]!)).settings.guardian).toBeUndefined();
});

test("a teen account doesn't become an adult one by answering again", async () => {
  const { t, tok } = await teen();
  expect(await (await t.call("PUT", "/v1/age", { group: "adult" }, tok)).json()).toMatchObject({ age: "teen", guardian: "needed" });
  expect((await t.call("PUT", "/v1/age", { group: "child" }, tok)).status).toBe(400);
});

test("teens in the EU and UK can't join yet; adults can", async () => {
  const { t, tok } = await teen({ country: () => "GB" });
  expect(await (await t.app.request("/v1/age-rules")).json()).toEqual({ min_age: 13, teens: false });
  expect((await sync(t, tok, ID[0]!)).settings).toMatchObject({ age: "teen", guardian: "region" });
  expect((await t.call("POST", "/v1/partners", { email: "mom@example.com" }, tok)).status).toBe(403);
  const us = setup({ country: () => "US" });
  expect(await (await us.app.request("/v1/age-rules")).json()).toEqual({ min_age: 13, teens: true });
  expect(await (await setup().app.request("/v1/age-rules")).json()).toEqual({ min_age: 13, teens: true });
});
