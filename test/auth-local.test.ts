import { expect, test } from "bun:test";
import { device, registered, setup } from "./helpers";

test("info needs no token and reports self mode", async () => {
  const t = setup();
  const r = await t.call("GET", "/v1/info");
  expect(r.status).toBe(200);
  expect(await r.json()).toEqual({ mode: "self", auth: "local", version: "test" });
});

test("first registrant succeeds; later ones need OPEN_SIGNUP", async () => {
  const t = setup({ openSignup: false });
  await registered(t, "first");
  const r = await t.call("POST", "/v1/auth/register", { username: "second", password: "correct horse battery", name: "B", device });
  expect(r.status).toBe(403);
});

test("duplicate username is 409, weak password is 400", async () => {
  const t = setup();
  await registered(t, "alex");
  expect((await t.call("POST", "/v1/auth/register", { username: "alex", password: "correct horse battery", name: "A", device })).status).toBe(409);
  expect((await t.call("POST", "/v1/auth/register", { username: "x1x", password: "short", name: "A", device })).status).toBe(400);
});

test("login issues a working token; wrong password is 401", async () => {
  const t = setup();
  await registered(t);
  expect((await t.call("POST", "/v1/auth/login", { username: "alex", password: "nope nope nope", device })).status).toBe(401);
  const r = await t.call("POST", "/v1/auth/login", { username: "alex", password: "correct horse battery", device });
  const { token } = (await r.json()) as { token: string };
  expect((await t.call("GET", "/v1/settings", undefined, token)).status).toBe(200);
});

test("protected routes reject missing or bad tokens", async () => {
  const t = setup();
  expect((await t.call("GET", "/v1/settings")).status).toBe(401);
  expect((await t.call("GET", "/v1/settings", undefined, "garbage")).status).toBe(401);
});

test("auth rate limit returns 429", async () => {
  const t = setup({ authLimiter: { limit: async () => false } });
  expect((await t.call("POST", "/v1/auth/login", { username: "a", password: "b", device })).status).toBe(429);
});

test("limiter is keyed by the entry point's client IP and by username", async () => {
  const keys: string[] = [];
  const t = setup({ clientIp: () => "9.9.9.9", authLimiter: { limit: async (k) => (keys.push(k), true) } });
  await registered(t);
  await t.call("POST", "/v1/auth/login", { username: "alex", password: "correct horse battery", device });
  expect(keys).toContain("ip:9.9.9.9");
  expect(keys).toContain("user:alex");
});

test("client-supplied forwarding headers are ignored", async () => {
  const keys: string[] = [];
  const t = setup({ clientIp: () => "1.1.1.1", authLimiter: { limit: async (k) => (keys.push(k), true) } });
  await t.app.request("/v1/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "6.6.6.6", "cf-connecting-ip": "7.7.7.7" },
    body: JSON.stringify({ username: "alex", password: "correct horse battery", device }),
  });
  expect(keys).toContain("ip:1.1.1.1");
  expect(keys.some((k) => k.includes("6.6.6.6") || k.includes("7.7.7.7"))).toBe(false);
});

test("per-username limit returns 429 even when the IP is allowed", async () => {
  const t = setup({ authLimiter: { limit: async (k) => !k.startsWith("user:") } });
  const r = await t.call("POST", "/v1/auth/login", { username: "alex", password: "correct horse battery", device });
  expect(r.status).toBe(429);
});

test("an unexpected throw returns a generic 500 and logs only the error name", async () => {
  const lines: Record<string, unknown>[] = [];
  const base = setup().deps.db;
  const t = setup({ db: { ...base, first: async () => { throw new Error("secret@example.org"); } }, log: (l) => lines.push(l) });
  const r = await t.call("POST", "/v1/auth/login", { username: "a", password: "correct horse battery", device });
  expect(r.status).toBe(500);
  expect(await r.json()).toEqual({ error: "internal" });
  expect(JSON.stringify(lines)).not.toContain("secret@example.org");
});

test("an account has no device limit", async () => {
  const t = setup();
  await registered(t); // device 1
  const login = () => t.call("POST", "/v1/auth/login", { username: "alex", password: "correct horse battery", device });
  for (let i = 0; i < 14; i++) expect((await login()).status).toBe(200);
});

test("a 2 MiB body is rejected with 413", async () => {
  const t = setup();
  const r = await t.app.request("/v1/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "a", password: "x".repeat(2 * 1024 * 1024), device }),
  });
  expect(r.status).toBe(413);
  expect(await r.json()).toEqual({ error: "too_large" });
});
