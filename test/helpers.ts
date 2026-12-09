import { createApp } from "../src/app";
import { sqliteDb } from "../src/db-sqlite";
import type { Deps } from "../src/deps";
import type { Message } from "../src/mail";

export const device = { platform: "ios", name: "Test iPhone" } as const;

export function setup(over: Partial<Deps> = {}) {
  const sent: Message[] = [];
  const state = { failMail: false, t: new Date("2026-10-20T12:00:00.000Z") };
  const deps: Deps = {
    db: sqliteDb(":memory:"),
    mail: { send: async (m) => (state.failMail ? false : (sent.push(m), true)) },
    now: () => state.t,
    clientIp: () => "127.0.0.1",
    mode: "self",
    publicUrl: "https://sun.test",
    version: "test",
    openSignup: true,
    reportRetentionDays: 90,
    syncLimiter: { limit: async () => true },
    authLimiter: { limit: async () => true },
    password: { hash: async (p) => `h:${p}`, verify: async (p, h) => h === `h:${p}` },
    log: () => {},
    ...over,
  };
  const app = createApp(deps);
  const call = (method: string, path: string, body?: unknown, token?: string) =>
    app.request(path, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  return {
    deps, app, sent, call,
    setTime: (s: string) => { state.t = new Date(s); },
    advance: (min: number) => { state.t = new Date(state.t.getTime() + min * 60_000); },
    setMailFail: (v: boolean) => { state.failMail = v; },
  };
}
export type T = ReturnType<typeof setup>;

export async function registered(t: T, username = "alex") {
  const r = await t.call("POST", "/v1/auth/register", {
    username, password: "correct horse battery", name: "Alex", email: `${username}@example.com`, device,
  });
  if (r.status !== 201) throw new Error(`register failed ${r.status}`);
  return ((await r.json()) as { token: string }).token;
}

/** Invites and confirms a partner, then clears the sent-mail list. Returns the partner's link token. */
export async function withPartner(t: T, token: string, email = "pat@example.com") {
  await t.call("POST", "/v1/partners", { email }, token);
  const link = t.sent.at(-1)!.text.match(/\/p\/confirm\/([\w-]+)/)![1]!;
  await t.app.request(`/p/confirm/${link}`, { method: "POST" });
  t.sent.length = 0;
  return link;
}

/** Counts calls to the db from now on, the way D1 counts them against its per-invocation limit (a batch is one). */
export function countQueries(t: T) {
  const c = { n: 0 };
  const db = t.deps.db;
  for (const k of ["all", "first", "run", "batch"] as const) {
    const orig = db[k].bind(db) as (...a: never[]) => Promise<unknown>;
    (db as unknown as Record<string, unknown>)[k] = (...a: never[]) => (c.n++, orig(...a));
  }
  return c;
}
