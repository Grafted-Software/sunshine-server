import type { Context, MiddlewareHandler } from "hono";
import type { z } from "zod";
import type { Deps } from "./deps";
import { sha256hex } from "./util";

export type Device = { id: string; user_id: string };
export type Env = { Variables: { device: Device; clientIp: string } };

export async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T | null> {
  const r = schema.safeParse(await c.req.json().catch(() => undefined));
  return r.success ? r.data : null;
}

export const ip = (c: Context<Env>) => c.get("clientIp");

export function bearer(deps: Deps): MiddlewareHandler<Env> {
  return async (c, next) => {
    const h = c.req.header("authorization") ?? "";
    const token = h.startsWith("Bearer ") ? h.slice(7) : "";
    const d = token
      ? await deps.db.first<Device>("SELECT id, user_id FROM devices WHERE token_hash = ?", [await sha256hex(token)])
      : null;
    if (!d) return c.json({ error: "unauthorized" }, 401);
    c.set("device", d);
    await next();
  };
}
