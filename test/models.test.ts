import { describe, expect, test } from "bun:test";
import { type ModelManifest, type ModelStore, parseManifests } from "../src/models";
import { registered, setup } from "./helpers";

const manifest: ModelManifest = { name: "FreepikNSFW", version: "15b85477e4", key: "FreepikNSFW-15b85477e4.soulairmodel", sha256: "ab".repeat(32), bytes: 5 };
const mobilenet: ModelManifest = { name: "MobileNetNSFW", version: "57278dd5a1", key: "MobileNetNSFW-57278dd5a1.soulairmodel", sha256: "cd".repeat(32), bytes: 3 };
const bytes = new TextEncoder().encode("hello");
const small = new TextEncoder().encode("abc");
const store: ModelStore = {
  manifests: async () => ({ stage2: manifest, mobilenet }),
  open: async (key) =>
    key === manifest.key ? new Blob([bytes]).stream() : key === mobilenet.key ? new Blob([small]).stream() : null,
};

describe("models", () => {
  test("no store: 404, and nothing without a token", async () => {
    const t = setup();
    const tok = await registered(t);
    expect((await t.call("GET", "/v1/model", undefined, tok)).status).toBe(404);
    expect((await t.call("GET", "/v1/model")).status).toBe(401);
  });

  test("describes the model with a download URL on the public base", async () => {
    const t = setup({ models: store });
    const tok = await registered(t);
    const r = await t.call("GET", "/v1/model", undefined, tok);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({
      name: "FreepikNSFW", version: "15b85477e4", url: "https://sun.test/v1/model/FreepikNSFW-15b85477e4.soulairmodel",
      sha256: "ab".repeat(32), bytes: 5,
    });
  });

  test("streams the named bundle, and only that one", async () => {
    const t = setup({ models: store });
    const tok = await registered(t);
    const r = await t.call("GET", `/v1/model/${manifest.key}`, undefined, tok);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("application/octet-stream");
    expect(r.headers.get("content-length")).toBe("5");
    expect(r.headers.get("etag")).toBe(`"${"ab".repeat(32)}"`);
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(bytes);
    expect((await t.call("GET", "/v1/model/other.soulairmodel", undefined, tok)).status).toBe(404);
    expect((await t.call("GET", `/v1/model/${manifest.key}`)).status).toBe(401);
  });

  test("a slot names its own model; an unknown slot is a 404", async () => {
    const t = setup({ models: store });
    const tok = await registered(t);
    const r = await t.call("GET", "/v1/model?slot=mobilenet", undefined, tok);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({
      name: "MobileNetNSFW", version: "57278dd5a1", url: "https://sun.test/v1/model/MobileNetNSFW-57278dd5a1.soulairmodel",
      sha256: "cd".repeat(32), bytes: 3,
    });
    expect(((await (await t.call("GET", "/v1/model?slot=stage2", undefined, tok)).json()) as ModelManifest).name).toBe("FreepikNSFW");
    expect((await t.call("GET", "/v1/model?slot=other", undefined, tok)).status).toBe(404);
  });

  test("features=1 asks for the version with features, and a developerOnly entry is for developers", async () => {
    const entry = (name: string, developerOnly?: boolean): ModelManifest => ({ ...manifest, name, key: name, developerOnly });
    let manifests: Record<string, ModelManifest> = {
      stage2: manifest, "stage2-features": entry("WithFeatures", true), "freepik-head": entry("FreepikHead", true),
    };
    const t = setup({ models: { ...store, manifests: async () => manifests }, developerEmails: ["alex@example.com"] });
    const developer = await registered(t);
    const other = await registered(t, "pat");
    const asked = async (query: string, tok: string) => {
      const r = await t.call("GET", `/v1/model?${query}`, undefined, tok);
      return r.status === 200 ? (await r.json()).name : r.status;
    };
    expect(await asked("slot=stage2&features=1", developer)).toBe("WithFeatures");
    expect(await asked("slot=stage2", developer)).toBe("FreepikNSFW");
    expect(await asked("slot=freepik-head", developer)).toBe("FreepikHead");
    // Everyone else keeps the model they have, and the head's slot is empty for them.
    expect(await asked("slot=stage2&features=1", other)).toBe("FreepikNSFW");
    expect(await asked("slot=freepik-head", other)).toBe(404);
    // Without the flag it's for everyone who can run it; a slot with no such version answers with its own.
    manifests = { ...manifests, "stage2-features": entry("WithFeatures") };
    expect(await asked("slot=stage2&features=1", other)).toBe("WithFeatures");
    manifests = { stage2: manifest };
    expect(await asked("slot=stage2&features=1", developer)).toBe("FreepikNSFW");
    expect(await asked("slot=other&features=1", developer)).toBe(404);
  });

  test("streams every slot's bundle with its own size and tag", async () => {
    const t = setup({ models: store });
    const tok = await registered(t);
    const r = await t.call("GET", `/v1/model/${mobilenet.key}`, undefined, tok);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-length")).toBe("3");
    expect(r.headers.get("etag")).toBe(`"${"cd".repeat(32)}"`);
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(small);
  });

  test("an empty manifest has no model", async () => {
    const t = setup({ models: { manifests: async () => ({}), open: async () => null } });
    const tok = await registered(t);
    expect((await t.call("GET", "/v1/model", undefined, tok)).status).toBe(404);
  });
});

describe("config", () => {
  const tuning = '{"version":"2026-10-24.1","stage2":{"model":"mobilenet"}}';
  const withTuning = (text: string | null): ModelStore => ({ ...store, tuning: async () => text });
  const get = (t: ReturnType<typeof setup>, tok: string, etag?: string) =>
    t.app.request("/v1/config", {
      headers: { authorization: `Bearer ${tok}`, ...(etag ? { "if-none-match": etag } : {}) },
    });

  test("serves the tuning as stored, with an ETag; 304 when it hasn't changed", async () => {
    const t = setup({ models: withTuning(tuning) });
    const tok = await registered(t);
    const r = await get(t, tok);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("application/json");
    expect(await r.text()).toBe(tuning);
    const etag = r.headers.get("etag")!;
    expect(etag).toMatch(/^"[0-9a-f]{64}"$/);
    expect((await get(t, tok, etag)).status).toBe(304);
    expect((await get(t, tok, '"other"')).status).toBe(200);
    expect((await t.call("GET", "/v1/config")).status).toBe(401);
  });

  test("no tuning, or one that isn't a JSON object, is a 404", async () => {
    for (const text of [null, "", "not json", "[1,2]", "null"]) {
      const t = setup({ models: withTuning(text) });
      const tok = await registered(t);
      expect((await get(t, tok)).status).toBe(404);
    }
    const t = setup({ models: store });
    expect((await get(t, await registered(t))).status).toBe(404);
  });

  test("each client gets its own file, else the shared one", async () => {
    const files: Record<string, string> = { "tuning.json": '{"version":"shared"}', "tuning-windows.json": '{"version":"win"}' };
    const asked: (string | undefined)[] = [];
    const t = setup({
      models: { ...store, tuning: async (client) => (asked.push(client), files[client ? `tuning-${client}.json` : "tuning.json"] ?? null) },
    });
    const tok = await registered(t);
    const version = async (query: string) => (await (await t.call("GET", `/v1/config${query}`, undefined, tok)).json()).version;
    expect(await version("?client=windows")).toBe("win");
    expect(await version("?client=ios")).toBe("shared");
    expect(await version("")).toBe("shared");
    // A name that could leave the config folder is never looked up.
    asked.length = 0;
    expect(await version("?client=../models/manifest")).toBe("shared");
    expect(asked).toEqual([undefined]);
  });

  test("an unreadable manifest means no model, not a 500", () => {
    expect(parseManifests("")).toEqual({});
    expect(parseManifests("{")).toEqual({});
    expect(parseManifests('{"stage2":{"name":"x"}}')).toEqual({ stage2: { name: "x" } } as never);
  });
});
