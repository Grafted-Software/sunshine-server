import type { Context } from "hono";
import type { Db } from "./db";
import type { Mail } from "./mail";
import type { CaptureStore } from "./captures";
import type { ModelStore } from "./models";

export type Limiter = { limit(key: string): Promise<boolean> };

export type Deps = {
  db: Db;
  mail: Mail;
  now: () => Date;
  /** Client address for rate limiting. Each entry point decides which headers to trust. */
  clientIp: (c: Context) => string;
  /** Two-letter country of the request, when the entry point can tell (Cloudflare). Decides whether teens can join (age.ts). */
  country?: (c: Context) => string | undefined;
  mode: "managed" | "self";
  /** Public base URL, no trailing slash. Used in partner email links. */
  publicUrl: string;
  /**
   * Other host names this server answers on (an old domain kept for apps that still use it), lowercase, no port. A
   * WorkOS sign-in started on one is sent to `publicUrl` first, so its cookie is on the host the callback returns to.
   */
  publicUrlAliases?: string[];
  /**
   * Base URL for links and the logo in emails, no trailing slash: the website's host (`https://freesunshine.app` on the
   * managed server since Dec 15). Absent: `publicUrl`. Every host serves the same `/p/*` and `/email/*` paths.
   */
  emailUrl?: string;
  version: string;
  openSignup: boolean;
  reportRetentionDays: number;
  /**
   * Per scheduler run: most digests sent and urgent emails retried. The Worker keeps these small so one cron
   * invocation stays under the free plan's 50 D1 queries (a digest is about 6; a retry about 4). The rest wait 15 min.
   */
  schedulerBudget?: { digests: number; urgentRetries: number };
  /**
   * Managed only, optional: when set, the scheduler queues every due digest (user ids) instead of sending up to
   * `schedulerBudget.digests` itself, and the queue consumer sends them with `sendQueuedDigest`.
   */
  digestQueue?: { send(userIds: string[]): Promise<void> };
  /**
   * Runs `checkOff(offId)` after `delaySeconds` (offs.ts): a delayed queue message on the Worker, a timer on Docker.
   * Absent (tests): the scheduler's backstop runs due checks every 15 minutes.
   */
  offCheck?: (offId: string, delaySeconds: number) => Promise<void>;
  syncLimiter: Limiter;
  authLimiter: Limiter;
  /** Self-hosted only. */
  password?: { hash(p: string): Promise<string>; verify(p: string, h: string): Promise<boolean> };
  /** Managed only. */
  workos?: { clientId: string; apiKey: string; appRedirect: string; fetch: typeof fetch };
  /** Downloadable models for the app (GET /v1/model). Absent: the app keeps its built-in detection. */
  models?: ModelStore;
  /** Where the website's Donate button goes (GET /donate). Absent: /donate says giving opens soon. */
  donateUrl?: string;
  /** Lowercased emails of the accounts that see Settings → Developer in the app (`DEVELOPER_EMAILS`, comma-separated). */
  developerEmails?: string[];
  /** Settings → Developer → Upload flagged captures (`POST /v1/dev/captures`). Absent: the route answers 404. */
  captures?: CaptureStore;
  log: (line: Record<string, unknown>) => void;
};
