import pkg from "../package.json";
import { createApp } from "./app";
import { type D1Database, d1Db } from "./db-d1";
import type { Deps } from "./deps";
import { cfLimiter, type RateLimitBinding } from "./limiter";
import { cloudflareMail, resendMail, type SendEmailBinding } from "./mail";
import { type R2BucketLike, r2Models } from "./models";
import { checkOff } from "./offs";
import { runScheduler, sendQueuedDigest } from "./scheduler";

type Env = {
  DB: D1Database;
  SYNC_LIMIT: RateLimitBinding;
  AUTH_LIMIT: RateLimitBinding;
  /** `send_email` binding (wrangler.toml): Cloudflare Email Sending. Absent: mail goes through Resend with RESEND_API_KEY. */
  EMAIL?: SendEmailBinding;
  RESEND_API_KEY?: string;
  MAIL_FROM: string;
  PUBLIC_URL: string;
  /** Comma-separated old host names (wrangler.toml `[vars]`): `soulair.graftedsoftware.com` since the Nov 16 move. */
  PUBLIC_URL_ALIASES?: string;
  /** Base URL for email links and the logo (wrangler.toml `[vars]`, `https://freesunshine.app`). Absent: PUBLIC_URL. */
  EMAIL_URL?: string;
  WORKOS_CLIENT_ID: string;
  WORKOS_API_KEY: string;
  APP_REDIRECT: string;
  /** Secret, comma-separated: the accounts that see Settings → Developer (`Deps.developerEmails`). */
  DEVELOPER_EMAILS?: string;
  /** R2 bucket `soulair-models` (wrangler.toml): models/manifest.json and the bundles it names. */
  MODELS?: R2BucketLike;
  /** R2 bucket `sunshine-dev-captures` (wrangler.toml): developers' uploaded flagged captures (`captures.ts`). */
  DEV_CAPTURES?: R2PutBucket;
  /** Queue `soulair-digests` (wrangler.toml). Absent: the scheduler sends up to schedulerBudget.digests per run itself. */
  DIGEST_QUEUE?: QueueBinding;
  /** The website's Donate destination (wrangler.toml `[vars]`); empty until the payment link exists. */
  DONATE_URL?: string;
};

/** A due digest, or (Dec 15) a device off's grace check, sent with a delay. */
type DigestJob = { userId: string } | { offId: string };
type QueueBinding = { sendBatch(messages: { body: DigestJob; delaySeconds?: number }[]): Promise<unknown> };
type QueueBatch = { messages: { body: DigestJob; ack(): void; retry(): void }[] };

/** sendBatch takes at most 100 messages per call. */
const cfQueue = (q: QueueBinding) => ({
  send: async (userIds: string[]) => {
    for (let i = 0; i < userIds.length; i += 100)
      await q.sendBatch(userIds.slice(i, i + 100).map((userId) => ({ body: { userId } })));
  },
});

type R2PutBucket = { put(key: string, value: Uint8Array, options: { httpMetadata: { contentType: string } }): Promise<unknown> };

const log = (line: Record<string, unknown>) => console.log(JSON.stringify(line));

const hostList = (s: string | undefined) => (s ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);

const deps = (env: Env): Deps => ({
  db: d1Db(env.DB),
  mail: env.EMAIL
    ? cloudflareMail(env.EMAIL, env.MAIL_FROM, log)
    : resendMail(env.RESEND_API_KEY ?? "", env.MAIL_FROM, undefined, log),
  now: () => new Date(),
  mode: "managed",
  publicUrl: env.PUBLIC_URL.replace(/\/$/, ""),
  publicUrlAliases: hostList(env.PUBLIC_URL_ALIASES),
  emailUrl: env.EMAIL_URL?.replace(/\/$/, "") || undefined,
  version: pkg.version,
  openSignup: false,
  reportRetentionDays: 90,
  schedulerBudget: { digests: 4, urgentRetries: 4 },
  digestQueue: env.DIGEST_QUEUE ? cfQueue(env.DIGEST_QUEUE) : undefined,
  offCheck: env.DIGEST_QUEUE ? async (offId, delaySeconds) => { await env.DIGEST_QUEUE!.sendBatch([{ body: { offId }, delaySeconds }]); } : undefined,
  syncLimiter: cfLimiter(env.SYNC_LIMIT),
  authLimiter: cfLimiter(env.AUTH_LIMIT),
  workos: { clientId: env.WORKOS_CLIENT_ID, apiKey: env.WORKOS_API_KEY, appRedirect: env.APP_REDIRECT, fetch: ((i, init) => fetch(i, init)) as typeof fetch },
  models: env.MODELS ? r2Models(env.MODELS) : undefined,
  donateUrl: env.DONATE_URL || undefined,
  clientIp: (c) => c.req.header("cf-connecting-ip") ?? "unknown",
  country: (c) => c.req.header("cf-ipcountry"),
  developerEmails: hostList(env.DEVELOPER_EMAILS),
  captures: env.DEV_CAPTURES
    ? { put: async (key, data, contentType) => { await env.DEV_CAPTURES!.put(key, data, { httpMetadata: { contentType } }); } }
    : undefined,
  log,
});

export default {
  fetch: (req: Request, env: Env) => createApp(deps(env)).fetch(req),
  scheduled: (_e: unknown, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }) => ctx.waitUntil(runScheduler(deps(env))),
  // Each consumer invocation gets its own query and subrequest limits; max_batch_size in wrangler.toml keeps a batch
  // inside Free's 50 (a digest is about 6 queries plus one email per partner).
  queue: async (batch: QueueBatch, env: Env) => {
    const d = deps(env);
    for (const m of batch.messages) {
      try {
        if ("offId" in m.body) await checkOff(d, m.body.offId);
        else await sendQueuedDigest(d, m.body.userId);
        m.ack();
      } catch (err) {
        log({ queue: "digest", error: err instanceof Error ? err.name : "unknown" });
        m.retry();
      }
    }
  },
};
