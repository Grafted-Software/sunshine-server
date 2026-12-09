import { expect, test } from "bun:test";
import { device, registered, setup, withPartner } from "./helpers";

test("list and remove a device; removal is recorded and its token stops working", async () => {
  const t = setup();
  const tok = await registered(t);
  const r2 = await t.call("POST", "/v1/auth/login", { username: "alex", password: "correct horse battery", device: { ...device, name: "PC" } });
  const tok2 = ((await r2.json()) as { token: string }).token;
  const { items } = (await (await t.call("GET", "/v1/devices", undefined, tok)).json()) as { items: { id: string; name: string }[] };
  expect(items.map((d) => d.name).sort()).toEqual(["PC", "Test iPhone"]);
  const pc = items.find((d) => d.name === "PC")!;
  expect((await t.call("DELETE", `/v1/devices/${pc.id}`, undefined, tok)).status).toBe(204);
  expect((await t.call("GET", "/v1/settings", undefined, tok2)).status).toBe(401);
  const changes = (await t.deps.db.first<{ settings_changes: string }>("SELECT settings_changes FROM users"))!.settings_changes;
  expect(changes).toContain("Device removed: PC");
});

test("account deletion emails partners and removes every row", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  await t.call("POST", "/v1/sync", { heartbeat: { at: "2026-10-20T12:00:00.000Z", sharing: false, os: "x", app_version: "1" }, events: [] }, tok);
  expect((await t.call("DELETE", "/v1/account", undefined, tok)).status).toBe(204);
  expect(t.sent.map((m) => m.subject)).toEqual(["Alex deleted their Sunshine account"]);
  for (const table of ["users", "credentials", "devices", "partners", "pending_events", "gaps", "reports", "login_codes"])
    expect((await t.deps.db.first<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`))!.n).toBe(0);
});

test("account deletion still succeeds when a partner email fails", async () => {
  const t = setup();
  const tok = await registered(t);
  await withPartner(t, tok);
  t.setMailFail(true);
  expect((await t.call("DELETE", "/v1/account", undefined, tok)).status).toBe(204);
  expect((await t.deps.db.first<{ n: number }>("SELECT COUNT(*) AS n FROM users"))!.n).toBe(0);
});

test("cannot remove another user's device", async () => {
  const t = setup();
  const a = await registered(t, "aaa");
  const b = await registered(t, "bbb");
  const { items } = (await (await t.call("GET", "/v1/devices", undefined, a)).json()) as { items: { id: string }[] };
  expect((await t.call("DELETE", `/v1/devices/${items[0]!.id}`, undefined, b)).status).toBe(404);
});

test("removing a device records its off-time in the change line", async () => {
  const t = setup();
  const tok = await registered(t);
  const hb = (sharing: boolean, at: string) => ({ heartbeat: { at, sharing, os: "x", app_version: "1" }, events: [] });
  await t.call("POST", "/v1/sync", hb(false, "2026-10-20T12:00:00.000Z"), tok);
  t.setTime("2026-10-20T17:00:00.000Z");
  await t.call("POST", "/v1/sync", hb(true, "2026-10-20T17:00:00.000Z"), tok);
  const { items } = (await (await t.call("GET", "/v1/devices", undefined, tok)).json()) as { items: { id: string }[] };
  const r2 = await t.call("POST", "/v1/auth/login", { username: "alex", password: "correct horse battery", device: { ...device, name: "PC" } });
  const tok2 = ((await r2.json()) as { token: string }).token;
  expect((await t.call("DELETE", `/v1/devices/${items[0]!.id}`, undefined, tok2)).status).toBe(204);
  const changes = (await t.deps.db.first<{ settings_changes: string }>("SELECT settings_changes FROM users"))!.settings_changes;
  expect(changes).toContain("Device removed: Test iPhone (screen sharing off 5h 0m since the last report)");
});

test("signing in again from the same install reuses its device row", async () => {
  const t = setup();
  const device = { platform: "ios", name: "Alex's iPhone", install_id: "8F2C1A6E-1111-4C2B-9D3E-ABCDEF012345" };
  expect((await t.call("POST", "/v1/auth/register", { username: "alex", password: "correct horse battery", name: "Alex", email: "alex@example.com", device })).status).toBe(201);
  const r = await t.call("POST", "/v1/auth/login", { username: "alex", password: "correct horse battery", device: { ...device, name: "iPad" } });
  const { token } = (await r.json()) as { token: string };
  const list = (await (await t.call("GET", "/v1/devices", undefined, token)).json()) as { items: { name: string }[] };
  const devices = list.items;
  expect(devices.length).toBe(1);
  expect(devices[0]!.name).toBe("iPad");
});

test("a different install still adds a device", async () => {
  const t = setup();
  const device = { platform: "ios", name: "iPhone", install_id: "aaaaaaaa-1111" };
  await t.call("POST", "/v1/auth/register", { username: "alex", password: "correct horse battery", name: "Alex", email: "alex@example.com", device });
  const r = await t.call("POST", "/v1/auth/login", { username: "alex", password: "correct horse battery", device: { ...device, install_id: "bbbbbbbb-2222" } });
  const { token } = (await r.json()) as { token: string };
  const list = (await (await t.call("GET", "/v1/devices", undefined, token)).json()) as { items: unknown[] };
  expect(list.items.length).toBe(2);
});

test("reusing a device row is reported; a rename is an issue; another platform gets its own row", async () => {
  const t = setup();
  const device = { platform: "ios", name: "iPhone", install_id: "cccccccc-3333" };
  await t.call("POST", "/v1/auth/register", { username: "alex", password: "correct horse battery", name: "Alex", email: "alex@example.com", device });
  await t.call("POST", "/v1/auth/login", { username: "alex", password: "correct horse battery", device });
  await t.call("POST", "/v1/auth/login", { username: "alex", password: "correct horse battery", device: { ...device, name: "Other" } });
  const r = await t.call("POST", "/v1/auth/login", { username: "alex", password: "correct horse battery", device: { ...device, platform: "android" } });
  const { token } = (await r.json()) as { token: string };
  const list = (await (await t.call("GET", "/v1/devices", undefined, token)).json()) as { items: unknown[] };
  expect(list.items.length).toBe(2);
  const lines = (JSON.parse((await t.deps.db.first<{ settings_changes: string }>("SELECT settings_changes FROM users"))!.settings_changes) as { text: string }[]).map((c) => c.text);
  expect(lines).toContain("Signed in again on iPhone");
  expect(lines).toContain("Device re-registered: iPhone → Other");
});

test("a Mac signs in as its own platform", async () => {
  const t = setup();
  const device = { platform: "macos", name: "MacBook", install_id: "dddddddd-4444" };
  const r = await t.call("POST", "/v1/auth/register", { username: "alex", password: "correct horse battery", name: "Alex", email: "alex@example.com", device });
  expect(r.status).toBe(201);
  const { token } = (await r.json()) as { token: string };
  const list = (await (await t.call("GET", "/v1/devices", undefined, token)).json()) as { items: { platform: string }[] };
  expect(list.items.map((d) => d.platform)).toEqual(["macos"]);
});
