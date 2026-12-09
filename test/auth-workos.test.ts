import { expect, test } from "bun:test";
import { b64url, sha256 } from "../src/util";
import { setup } from "./helpers";

const verifier = "v".repeat(43);
const fakeWorkos = (ok: boolean | "throw" = true, email = "alex@example.com") =>
  (async (url: string | URL | Request, init?: RequestInit) => {
    if (ok === "throw") throw new Error("network");
    expect(String(url)).toBe("https://api.workos.com/user_management/authenticate");
    const b = JSON.parse(String(init!.body));
    expect(b).toMatchObject({ client_id: "client_1", client_secret: "sk_1", grant_type: "authorization_code", code: "wcode" });
    return ok
      ? Response.json({ user: { id: "user_wos_1", email, first_name: "Alex" } })
      : new Response("no", { status: 400 });
  }) as typeof fetch;

const managed = (ok: boolean | "throw" = true) =>
  setup({ mode: "managed", password: undefined, workos: { clientId: "client_1", apiKey: "sk_1", appRedirect: "sunshine://auth", fetch: fakeWorkos(ok) } });

const cookieFrom = (r: Response) => r.headers.get("set-cookie")!.split(";")[0]!;

async function signIn(t: ReturnType<typeof managed>, name = "iPhone", fetchOverride?: typeof fetch) {
  if (fetchOverride) t.deps.workos!.fetch = fetchOverride;
  const challenge = b64url(await sha256(verifier));
  const start = await t.app.request(`/v1/auth/workos/start?challenge=${challenge}&platform=ios&name=${encodeURIComponent(name)}`);
  expect(start.status).toBe(302);
  const authorize = new URL(start.headers.get("location")!);
  expect(authorize.origin + authorize.pathname).toBe("https://api.workos.com/user_management/authorize");
  expect(authorize.searchParams.get("provider")).toBe("authkit");
  expect(authorize.searchParams.get("redirect_uri")).toBe("https://sun.test/v1/auth/workos/callback");
  const cb = await t.app.request(`/v1/auth/workos/callback?code=wcode&state=${authorize.searchParams.get("state")}`, {
    headers: { cookie: cookieFrom(start) },
  });
  expect(cb.status).toBe(302);
  expect(cb.headers.get("cache-control")).toBe("no-store");
  const back = new URL(cb.headers.get("location")!);
  expect(back.protocol).toBe("sunshine:");
  return back.searchParams.get("code")!;
}

test("info reports managed + workos and local routes are absent", async () => {
  const t = managed();
  expect(await (await t.call("GET", "/v1/info")).json()).toEqual({ mode: "managed", auth: "workos", version: "test" });
  expect((await t.call("POST", "/v1/auth/login", {})).status).toBe(401);
});

test("full PKCE sign-in issues a device token; code is single-use", async () => {
  const t = managed();
  const code = await signIn(t);
  const r = await t.call("POST", "/v1/auth/workos/token", { code, verifier });
  expect(r.status).toBe(200);
  const { token } = (await r.json()) as { token: string };
  expect(((await (await t.call("GET", "/v1/settings", undefined, token)).json()) as { name: string }).name).toBe("Alex");
  expect((await t.call("POST", "/v1/auth/workos/token", { code, verifier })).status).toBe(400);
});

test("wrong verifier and expired code are rejected", async () => {
  const t = managed();
  const code = await signIn(t);
  expect((await t.call("POST", "/v1/auth/workos/token", { code, verifier: "w".repeat(43) })).status).toBe(400);
  t.advance(6);
  expect((await t.call("POST", "/v1/auth/workos/token", { code, verifier })).status).toBe(400);
});

test("signing in twice reuses the same user", async () => {
  const t = managed();
  await t.call("POST", "/v1/auth/workos/token", { code: await signIn(t), verifier });
  await t.call("POST", "/v1/auth/workos/token", { code: await signIn(t), verifier });
  expect((await t.deps.db.first<{ n: number }>("SELECT COUNT(*) AS n FROM users"))!.n).toBe(1);
});

test("WorkOS failure is a 502 page", async () => {
  const t = managed(false);
  const challenge = b64url(await sha256(verifier));
  const start = await t.app.request(`/v1/auth/workos/start?challenge=${challenge}&platform=ios&name=iPhone`);
  const state = new URL(start.headers.get("location")!).searchParams.get("state");
  const cb = await t.app.request(`/v1/auth/workos/callback?code=wcode&state=${state}`, { headers: { cookie: cookieFrom(start) } });
  expect(cb.status).toBe(502);
});

async function startOnly(t: ReturnType<typeof managed>) {
  const challenge = b64url(await sha256(verifier));
  const start = await t.app.request(`/v1/auth/workos/start?challenge=${challenge}&platform=ios&name=iPhone`);
  return { state: new URL(start.headers.get("location")!).searchParams.get("state")!, cookie: cookieFrom(start) };
}

test("callback without the starting browser's cookie is rejected", async () => {
  const t = managed();
  const { state } = await startOnly(t);
  expect((await t.app.request(`/v1/auth/workos/callback?code=wcode&state=${state}`)).status).toBe(400);
  expect((await t.app.request(`/v1/auth/workos/callback?code=wcode&state=${state}`, { headers: { cookie: "sunshine_auth=other" } })).status).toBe(400);
  expect((await t.deps.db.first<{ n: number }>("SELECT COUNT(*) AS n FROM login_codes"))!.n).toBe(0);
});

test("a cancelled sign-in redirects to the app with the error", async () => {
  const t = managed();
  const r = await t.app.request("/v1/auth/workos/callback?error=access_denied");
  expect(r.status).toBe(302);
  expect(r.headers.get("location")).toBe("sunshine://auth?error=access_denied");
});

test("garbage state is rejected", async () => {
  const t = managed();
  expect((await t.app.request("/v1/auth/workos/callback?code=wcode&state=%%%")).status).toBe(400);
  expect((await t.app.request("/v1/auth/workos/callback?code=wcode&state=e30")).status).toBe(400);
});

test("a throwing WorkOS fetch is a 502 and creates no login code", async () => {
  const t = managed("throw");
  const { state, cookie } = await startOnly(t);
  expect((await t.app.request(`/v1/auth/workos/callback?code=wcode&state=${state}`, { headers: { cookie } })).status).toBe(502);
  expect((await t.deps.db.first<{ n: number }>("SELECT COUNT(*) AS n FROM login_codes"))!.n).toBe(0);
});

test("a changed WorkOS email updates the same user", async () => {
  const t = managed();
  await signIn(t);
  await signIn(t, "iPhone", fakeWorkos(true, "new@example.com"));
  expect((await t.deps.db.first<{ n: number }>("SELECT COUNT(*) AS n FROM users"))!.n).toBe(1);
  expect((await t.deps.db.first<{ email: string }>("SELECT email FROM users"))!.email).toBe("new@example.com");
});

test("the callback is rate limited", async () => {
  const t = managed();
  t.deps.authLimiter.limit = async () => false;
  expect((await t.app.request("/v1/auth/workos/callback?code=wcode&state=x")).status).toBe(429);
});

test("UTF-8 device names survive the state round trip", async () => {
  const t = managed();
  const name = "Alex\u2019s iPhone";
  await t.call("POST", "/v1/auth/workos/token", { code: await signIn(t, name), verifier });
  expect((await t.deps.db.first<{ name: string }>("SELECT name FROM devices"))!.name).toBe(name);
});

test("concurrent redemption of one code yields exactly one device", async () => {
  const t = managed();
  const code = await signIn(t);
  const rs = await Promise.all([1, 2, 3].map(() => t.call("POST", "/v1/auth/workos/token", { code, verifier })));
  expect(rs.map((r) => r.status).sort()).toEqual([200, 400, 400]);
  expect((await t.deps.db.first<{ n: number }>("SELECT COUNT(*) AS n FROM devices"))!.n).toBe(1);
});

test("a sign-in started on an old host name starts again on PUBLIC_URL", async () => {
  const t = managed();
  t.deps.publicUrlAliases = ["soulair.example.org"];
  const challenge = b64url(await sha256(verifier));
  const query = `?challenge=${challenge}&platform=ios&name=iPhone`;
  const old = await t.app.request(`https://soulair.example.org/v1/auth/workos/start${query}`);
  expect(old.status).toBe(302);
  expect(old.headers.get("location")).toBe(`https://sun.test/v1/auth/workos/start${query}`);
  expect(old.headers.get("set-cookie")).toBeNull();
  // Any other host (a proxy's internal name, the test's own) starts as before: no loop.
  const other = await t.app.request(`http://internal:8092/v1/auth/workos/start${query}`);
  expect(new URL(other.headers.get("location")!).origin).toBe("https://api.workos.com");
});

test("account deletion deletes the WorkOS user too, and a WorkOS failure doesn't block it", async () => {
  for (const status of [204, 500]) {
    const t = managed();
    const token = ((await (await t.call("POST", "/v1/auth/workos/token", { code: await signIn(t), verifier })).json()) as { token: string }).token;
    const calls: { url: string; method?: string; auth?: string | null }[] = [];
    t.deps.workos!.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method, auth: new Headers(init?.headers).get("authorization") });
      return new Response(null, { status });
    }) as typeof fetch;
    expect((await t.call("DELETE", "/v1/account", undefined, token)).status).toBe(204);
    expect(calls).toEqual([{ url: "https://api.workos.com/user_management/users/user_wos_1", method: "DELETE", auth: "Bearer sk_1" }]);
    expect((await t.deps.db.first<{ n: number }>("SELECT COUNT(*) AS n FROM users"))!.n).toBe(0);
  }
});
