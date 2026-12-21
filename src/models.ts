import type { Hono } from "hono";
import type { Deps } from "./deps";
import type { Env } from "./http";
import { getUser, isDeveloper } from "./users";

/**
 * One downloadable model: the app fetches `key` and checks `sha256` before it trusts the file. `developerOnly`: offered
 * to the accounts in `DEVELOPER_EMAILS` alone (a model on trial); drop it from the manifest to offer it to everyone.
 */
export type ModelManifest = {
  name: string; version: string; key: string; sha256: string; bytes: number; developerOnly?: boolean;
};

/**
 * The manifest's slots: `stage2` (Freepik, what the app asked for first) and `mobilenet`
 * (GantMan's MobileNet, the small alternative). A slot the manifest lacks is a 404.
 */
export type ModelManifests = Partial<Record<string, ModelManifest>>;

/** Where the bundles live: R2 on the managed server, a directory on a self-hosted one. */
export type ModelStore = {
  manifests(): Promise<ModelManifests>;
  /** The bundle's bytes, or null when there is no such object. */
  open(key: string): Promise<ReadableStream<Uint8Array> | null>;
  /**
   * A client's detection tuning as stored (`tuning-<client>.json`), or the shared `tuning.json`
   * without a client; null when there is none.
   */
  tuning?(client?: string): Promise<string | null>;
  /** A public download (`downloads/<file>` in R2, such as the Windows installer), or null when there is none. */
  download?(file: string): Promise<{ body: ReadableStream<Uint8Array>; size: number } | null>;
};

const MANIFEST = "models/manifest.json";
/** `config/tuning.json`, or `config/tuning-windows.json` for one client. */
export const tuningFile = (client?: string) => (client ? `tuning-${client}.json` : "tuning.json");
/** Client names are short and plain, so they can only name a file in the config folder. */
export const CLIENT = /^[a-z0-9-]{1,20}$/;

/** A manifest that isn't JSON (an empty upload, say) is no manifest, not a 500 on every model check. */
export const parseManifests = (text: string): ModelManifests => {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" ? (parsed as ModelManifests) : {};
  } catch {
    return {};
  }
};

/** A minimal R2 bucket binding (the project declares its own binding types, as db-d1.ts does for D1). */
export type R2BucketLike = {
  get(key: string): Promise<{ body: ReadableStream<Uint8Array>; size: number; text(): Promise<string> } | null>;
};

export const r2Models = (bucket: R2BucketLike): ModelStore => ({
  manifests: async () => {
    const object = await bucket.get(MANIFEST);
    return object ? parseManifests(await object.text()) : {};
  },
  open: async (key) => (await bucket.get(`models/${key}`))?.body ?? null,
  tuning: async (client) => (await bucket.get(`config/${tuningFile(client)}`))?.text() ?? null,
  download: async (file) => {
    const object = await bucket.get(`downloads/${file}`);
    return object ? { body: object.body, size: object.size } : null;
  },
});

const hex = (buffer: ArrayBuffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, "0")).join("");

/**
 * Behind the device token, like every /v1 route:
 * GET /v1/model?slot= describes a slot's current model (`stage2` when no slot is given); with `features=1`, from a
 *   client that can run it, `<slot>-features` when the manifest offers this account one, else the slot's own,
 * GET /v1/model/:key streams any bundle the manifest names.
 */
export function modelRoutes(app: Hono<Env>, deps: Deps) {
  app.get("/v1/model", async (c) => {
    const slot = c.req.query("slot") ?? "stage2";
    const manifests = (await deps.models?.manifests()) ?? {};
    let developer: boolean | undefined;
    const offered = async (name: string) => {
      const entry = manifests[name];
      if (!entry?.developerOnly) return entry;
      developer ??= isDeveloper(await getUser(deps, c.get("device").user_id), deps);
      return developer ? entry : undefined;
    };
    const m = (c.req.query("features") === "1" ? await offered(`${slot}-features`) : undefined) ?? (await offered(slot));
    if (!m) return c.json({ error: "no_model" }, 404);
    return c.json({ name: m.name, version: m.version, url: `${deps.publicUrl}/v1/model/${m.key}`, sha256: m.sha256, bytes: m.bytes });
  });

  app.get("/v1/model/:key", async (c) => {
    const key = c.req.param("key");
    const m = Object.values((await deps.models?.manifests()) ?? {}).find((entry) => entry?.key === key);
    if (!m) return c.json({ error: "not_found" }, 404);
    const body = await deps.models!.open(key);
    if (!body) return c.json({ error: "not_found" }, 404);
    return c.body(body, 200, {
      "Content-Type": "application/octet-stream",
      "Content-Length": String(m.bytes),
      "Cache-Control": "private, max-age=86400",
      ETag: `"${m.sha256}"`,
    });
  });

  /**
   * GET /v1/config?client=: the detection tuning a client applies on top of its built-in defaults
   * (a JSON object; the client checks every field). Each client has its own file
   * (`tuning-ios.json`, `tuning-windows.json`), so they're tuned separately; without one, or
   * without `client` (iOS before 1.6.4), the shared `tuning.json`. Clients ask with If-None-Match
   * and get a 304 when nothing changed. No tuning, or one that isn't a JSON object: 404.
   */
  app.get("/v1/config", async (c) => {
    const client = c.req.query("client");
    const own = client && CLIENT.test(client) ? await deps.models?.tuning?.(client) : null;
    const text = own ?? (await deps.models?.tuning?.());
    if (!text) return c.json({ error: "no_config" }, 404);
    try {
      const parsed: unknown = JSON.parse(text);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return c.json({ error: "no_config" }, 404);
    } catch {
      return c.json({ error: "no_config" }, 404);
    }
    const etag = `"${hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))}"`;
    const headers = { ETag: etag, "Cache-Control": "private, no-cache" };
    if (c.req.header("if-none-match") === etag) return c.body(null, 304, headers);
    return c.body(text, 200, { ...headers, "Content-Type": "application/json" });
  });
}
