import { expect, test } from "bun:test";
import { registered, setup, withPartner } from "./helpers";

test("adding a partner sends a confirm email and leaves them pending", async () => {
  const t = setup();
  const tok = await registered(t);
  const r = await t.call("POST", "/v1/partners", { email: "Pat@Example.com" }, tok);
  expect(r.status).toBe(201);
  expect(t.sent).toHaveLength(1);
  expect(t.sent[0]!.to).toBe("pat@example.com");
  expect(t.sent[0]!.subject).toContain("Alex");
  expect(t.sent[0]!.text).toContain("https://sun.test/p/confirm/");
  const list = (await (await t.call("GET", "/v1/partners", undefined, tok)).json()) as { items: { status: string }[] };
  expect(list.items[0]!.status).toBe("pending");
});

test("GET confirm page does not confirm; POST does", async () => {
  const t = setup();
  const tok = await registered(t);
  await t.call("POST", "/v1/partners", { email: "pat@example.com" }, tok);
  const link = t.sent[0]!.text.match(/\/p\/confirm\/([\w-]+)/)![1];
  const page = await t.app.request(`/p/confirm/${link}`);
  expect(page.status).toBe(200);
  expect(await page.text()).toContain("<form method=\"post\"");
  const status = async () =>
    ((await (await t.call("GET", "/v1/partners", undefined, tok)).json()) as { items: { status: string }[] }).items[0]!.status;
  expect(await status()).toBe("pending");
  expect((await t.app.request(`/p/confirm/${link}`, { method: "POST" })).status).toBe(200);
  expect(await status()).toBe("active");
});

test("stop link stops a partner; unknown token is 404", async () => {
  const t = setup();
  const tok = await registered(t);
  const link = await withPartner(t, tok);
  await t.app.request(`/p/stop/${link}`, { method: "POST" });
  const list = (await (await t.call("GET", "/v1/partners", undefined, tok)).json()) as { items: { status: string }[] };
  expect(list.items[0]!.status).toBe("stopped");
  expect((await t.app.request("/p/stop/nope", { method: "POST" })).status).toBe(404);
});

test("removing an active partner emails them", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  const { items } = (await (await t.call("GET", "/v1/partners", undefined, tok)).json()) as { items: { id: string }[] };
  expect((await t.call("DELETE", `/v1/partners/${items[0]!.id}`, undefined, tok)).status).toBe(204);
  expect(t.sent).toHaveLength(1);
  expect(t.sent[0]!.to).toBe("pat@example.com");
  expect(t.sent[0]!.subject).toBe("Alex removed you as an accountability partner");
  expect(t.sent[0]!.text).not.toContain("/p/stop/");
});

const listStatus = async (t: ReturnType<typeof setup>, tok: string) =>
  ((await (await t.call("GET", "/v1/partners", undefined, tok)).json()) as { items: { status: string }[] }).items[0]?.status;

test("a stopped partner's old confirm link cannot reactivate them", async () => {
  const t = setup();
  const tok = await registered(t);
  const link = await withPartner(t, tok);
  await t.app.request(`/p/stop/${link}`, { method: "POST" });
  expect((await t.app.request(`/p/confirm/${link}`, { method: "POST" })).status).toBe(404);
  expect(await listStatus(t, tok)).toBe("stopped");
});

test("GET stop page does not stop the partner", async () => {
  const t = setup();
  const tok = await registered(t);
  const link = await withPartner(t, tok);
  expect((await t.app.request(`/p/stop/${link}`)).status).toBe(200);
  expect(await listStatus(t, tok)).toBe("active");
});

test("removing an active partner fails with 502 and keeps them if the email fails", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  const { items } = (await (await t.call("GET", "/v1/partners", undefined, tok)).json()) as { items: { id: string }[] };
  t.setMailFail(true);
  expect((await t.call("DELETE", `/v1/partners/${items[0]!.id}`, undefined, tok)).status).toBe(502);
  expect(await listStatus(t, tok)).toBe("active");
});

test("removing a pending partner sends no email", async () => {
  const t = setup();
  const tok = await registered(t);
  await t.call("POST", "/v1/partners", { email: "pat@example.com" }, tok);
  t.sent.length = 0;
  const { items } = (await (await t.call("GET", "/v1/partners", undefined, tok)).json()) as { items: { id: string }[] };
  expect((await t.call("DELETE", `/v1/partners/${items[0]!.id}`, undefined, tok)).status).toBe(204);
  expect(t.sent).toHaveLength(0);
});

test("re-adding an active partner sends nothing; failed confirm email is 502", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  expect((await t.call("POST", "/v1/partners", { email: "pat@example.com" }, tok)).status).toBe(200);
  expect(t.sent).toHaveLength(0);
  t.setMailFail(true);
  expect((await t.call("POST", "/v1/partners", { email: "sam@example.com" }, tok)).status).toBe(502);
});

test("at most 5 partners; another user's partner cannot be deleted", async () => {
  const t = setup();
  const tok = await registered(t);
  for (let i = 0; i < 5; i++) await t.call("POST", "/v1/partners", { email: `p${i}@example.com` }, tok);
  expect((await t.call("POST", "/v1/partners", { email: "p6@example.com" }, tok)).status).toBe(409);
  const other = await registered(t, "other");
  const { items } = (await (await t.call("GET", "/v1/partners", undefined, tok)).json()) as { items: { id: string }[] };
  expect((await t.call("DELETE", `/v1/partners/${items[0]!.id}`, undefined, other)).status).toBe(404);
});

test("re-inviting within 24h is throttled with no email; after 24h it sends", async () => {
  const t = setup();
  const tok = await registered(t);
  await t.call("POST", "/v1/partners", { email: "pat@example.com" }, tok);
  t.sent.length = 0;
  t.advance(23 * 60);
  const r = await t.call("POST", "/v1/partners", { email: "pat@example.com" }, tok);
  expect(r.status).toBe(429);
  expect(await r.json()).toEqual({ error: "invite_throttled" });
  expect(t.sent).toHaveLength(0);
  t.advance(61);
  expect((await t.call("POST", "/v1/partners", { email: "pat@example.com" }, tok)).status).toBe(201);
  expect(t.sent).toHaveLength(1);
});

test("a failed invite email does not start the 24h re-invite throttle", async () => {
  const t = setup();
  const tok = await registered(t);
  t.setMailFail(true);
  expect((await t.call("POST", "/v1/partners", { email: "pat@example.com" }, tok)).status).toBe(502);
  t.setMailFail(false);
  const r = await t.call("POST", "/v1/partners", { email: "pat@example.com" }, tok);
  expect(r.status).toBe(201);
  expect(t.sent).toHaveLength(1);
});
