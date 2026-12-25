import pkg from "../package.json";
import { getConnInfo } from "hono/bun";
import { createApp } from "./app";
import { sqliteDb } from "./db-sqlite";
import type { Deps } from "./deps";
import { memoryLimiter } from "./limiter";
import { resendMail } from "./mail";
import { smtpMail } from "./mail-smtp";
import { type ModelStore, parseManifests, tuningFile } from "./models";
import { checkOff } from "./offs";
import { runScheduler } from "./scheduler";

const env = process.env;
const need = (k: string) => {
  const v = env[k];
  if (!v) throw new Error(`${k} is required`);
  return v;
};
const from = need("MAIL_FROM");
const retention = Number(env.REPORT_RETENTION_DAYS || 90);
if (!Number.isInteger(retention) || retention < 1) throw new Error("REPORT_RETENTION_DAYS must be a positive integer");
const log = (line: Record<string, unknown>) => console.log(JSON.stringify(line));

/**
 * MODEL_DIR holds manifest.json ({"stage2": {name, version, key, sha256, bytes}, "mobilenet": {...}}),
 * the bundles it names, and optionally tuning.json and tuning-<client>.json (GET /v1/config).
 */
const fileModels = (dir: string): ModelStore => ({
  manifests: async () => {
    const file = Bun.file(`${dir}/manifest.json`);
    return (await file.exists()) ? parseManifests(await file.text()) : {};
  },
  tuning: async (client) => {
    const file = Bun.file(`${dir}/${tuningFile(client)}`);
    return (await file.exists()) ? file.text() : null;
  },
  open: async (key) => {
    if (key.includes("/") || key.includes("..")) return null;
    const file = Bun.file(`${dir}/${key}`);
    return (await file.exists()) ? file.stream() : null;
  },
});

const deps: Deps = {
  db: sqliteDb(env.DB_PATH ?? "/data/sunshine.db"),
  mail: env.SMTP_URL ? smtpMail(env.SMTP_URL, from, undefined, log) : resendMail(need("RESEND_API_KEY"), from, undefined, log),
  now: () => new Date(),
  mode: "self",
  publicUrl: need("PUBLIC_URL").replace(/\/$/, ""),
  version: pkg.version,
  openSignup: env.OPEN_SIGNUP === "1",
  reportRetentionDays: retention,
  syncLimiter: memoryLimiter(30),
  authLimiter: memoryLimiter(10),
  password: { hash: (p) => Bun.password.hash(p), verify: (p, h) => Bun.password.verify(p, h) },
  models: env.MODEL_DIR ? fileModels(env.MODEL_DIR) : undefined,
  // TRUST_PROXY: "cloudflare" = behind a Cloudflare Tunnel; "1" = behind exactly one reverse proxy that appends
  // X-Forwarded-For (Caddy, nginx/NPM), so only its last entry is trustworthy; anything else = published directly.
  clientIp: (c) =>
    env.TRUST_PROXY === "cloudflare"
      ? (c.req.header("cf-connecting-ip") ?? "unknown")
      : env.TRUST_PROXY === "1"
        ? (c.req.header("x-forwarded-for")?.split(",").pop()?.trim() || "unknown")
        : (getConnInfo(c).remote.address ?? "unknown"),
  country: (c) => (env.TRUST_PROXY === "cloudflare" ? c.req.header("cf-ipcountry") : undefined),
  // Lost on a restart; the scheduler's backstop sends it within 15 minutes then.
  offCheck: async (offId, delaySeconds) => {
    setTimeout(() => checkOff(deps, offId).catch((e) => log({ off_check: "error", error: e instanceof Error ? e.name : "unknown" })), delaySeconds * 1000);
  },
  // DEV_CAPTURE_DIR: where a developer account's uploaded flagged captures go (`captures.ts`). Unset = not stored.
  captures: env.DEV_CAPTURE_DIR
    ? { put: async (key, data) => { await Bun.write(`${env.DEV_CAPTURE_DIR}/${key}`, data); } }
    : undefined,
  developerEmails: (env.DEVELOPER_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean),
  log,
};

let running: Promise<void> | null = null;
const tick = () => {
  if (running) return;
  running = runScheduler(deps)
    .catch((e) => log({ scheduler: "error", error: e instanceof Error ? e.name : "unknown" }))
    .finally(() => { running = null; });
};
const timer = setInterval(tick, 15 * 60_000);
tick();

process.on("SIGTERM", async () => {
  clearInterval(timer);
  await running;
  process.exit(0);
});

const app = createApp(deps);
// Hono's getConnInfo reads the Bun server from c.env, so pass it through.
export default { port: Number(env.PORT || 8080), fetch: (req: Request, server: unknown) => app.fetch(req, server) };
