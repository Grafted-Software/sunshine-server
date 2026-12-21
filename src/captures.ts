import type { Hono } from "hono";
import { z } from "zod";
import type { Deps } from "./deps";
import { body, type Env } from "./http";
import { getUser, isDeveloper } from "./users";
import { iso } from "./util";

/**
 * Where uploaded flagged captures go: the private R2 bucket `sunshine-dev-captures` on the managed server
 * (`DEV_CAPTURES`), a directory on a self-hosted one (`DEV_CAPTURE_DIR`).
 */
export type CaptureStore = { put(key: string, data: Uint8Array, contentType: string): Promise<void> };

/** The route that takes a bigger body than the rest of the API (`app.ts`). */
export const CAPTURE_PATH = "/v1/dev/captures";
/** A JPEG of at most about 1.5 MB, base64 in JSON. */
export const CAPTURE_MAX_BODY = 2 * 1024 * 1024 + 64 * 1024;
const MAX_IMAGE_B64 = 2 * 1024 * 1024;

const Meta = z.record(
  z.string().max(40),
  z.union([z.string().max(4000), z.number().finite(), z.boolean(), z.null()]),
).refine((m) => Object.keys(m).length <= 40);

const Post = z.object({
  platform: z.enum(["ios", "macos", "windows", "android"]),
  /** What saw it: `screen`, `safari-image`, `safari-frame`. */
  channel: z.string().regex(/^[a-z0-9-]{1,32}$/),
  /** JPEG, base64 (standard alphabet). */
  image: z.string().min(4).max(MAX_IMAGE_B64),
  /** Scores and settings when it flagged, as the client logs them (no screen text). */
  meta: Meta.optional(),
});

const JPEG = [0xff, 0xd8, 0xff];

const decode = (b64: string): Uint8Array | null => {
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
};

/**
 * Settings → Developer → Upload flagged captures (Dec 21, 2026; off by default): a client sends each capture that
 * reached the account's review level, with its scores, so a false alarm can be looked at even when nobody saw the
 * notification. Only for the accounts in `DEVELOPER_EMAILS`: everyone else gets a 403, so for every other user a
 * screenshot still never leaves the device. Stored as `flagged/<date>/<time>-<platform>-<channel>-<id>.jpg` plus a
 * `.json` beside it; the bucket deletes them after 14 days (its lifecycle rule).
 */
export function captureRoutes(app: Hono<Env>, deps: Deps) {
  app.post(CAPTURE_PATH, async (c) => {
    const device = c.get("device");
    const user = await getUser(deps, device.user_id);
    if (!isDeveloper(user, deps)) return c.json({ error: "forbidden" }, 403);
    if (!deps.captures) return c.json({ error: "not_configured" }, 404);
    if (!(await deps.syncLimiter.limit(`cap:${device.id}`))) return c.json({ error: "rate_limited" }, 429);
    const b = await body(c, Post);
    const image = b && decode(b.image);
    if (!b || !image || !JPEG.every((v, i) => image[i] === v)) return c.json({ error: "invalid" }, 400);
    const now = deps.now();
    const at = iso(now);
    const id = crypto.randomUUID().slice(0, 8);
    const key = `flagged/${at.slice(0, 10)}/${at.slice(11, 19).replaceAll(":", "")}-${b.platform}-${b.channel}-${id}`;
    const meta = { ...b.meta, received_at: at, platform: b.platform, channel: b.channel, device_id: device.id, bytes: image.length };
    await deps.captures.put(`${key}.jpg`, image, "image/jpeg");
    await deps.captures.put(`${key}.json`, new TextEncoder().encode(JSON.stringify(meta, null, 2)), "application/json");
    deps.log({ capture: "stored", platform: b.platform, channel: b.channel, bytes: image.length });
    return c.json({ key: `${key}.jpg` }, 201);
  });
}
