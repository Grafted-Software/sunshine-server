# Sunshine server v1 — design

Date: 2026-10-20
Status: approved in brainstorming, pending spec review
Scope: the server and the device↔server contract. Each client (iOS, Android, Windows) gets its own spec built against this contract.

## Goals

- Minimum friction for the user and their accountability partner.
- Reporting and person-to-person accountability over exhaustive tracking.
- Cheap to run. The managed service is free to users (ministry, not for profit).
- Screenshots never leave the device.

## Decisions

| Topic | Decision |
|---|---|
| Image inference | On device only. The server runs no model. |
| What leaves the device | Event labels and scores only. No image, no OCR text. |
| Judgment | Device combines classifier, OS nudity check, domain list, and keyword hits into one score. Server-held thresholds pick the tier. TypeSafe Jev is retired. |
| Monitoring scope | The current Jev `NORMAL_VERDICT` list: sexual material, nudity, bikini, underwear, scantily clad person. One category: `sexual`. A test mode adds a harmless `test` category (dogs) on top; see Test mode. |
| Partner delivery | Email only. Scheduled digest plus an immediate email for urgent events. No partner app in v1. |
| Hosting | One TypeScript (Hono) codebase. Managed: Cloudflare Workers + D1 + Cron Triggers + WorkOS. Self-hosted: Docker (Bun + SQLite) with local users. Managed is the default; self-hosting is a privacy choice offered at onboarding and in settings, Bitwarden style. |
| Retention | Events and gaps live only until the digest that reports them is sent. Reports are kept 3 months. |
| iOS capture | ScreenCaptureKit session (existing) plus gap reporting. On-device VPN deferred to v2.0 (needs an LLC and an organization developer account). |
| Python server | Replaced. `llm-test` stays frozen as an archive. |

## Architecture

```
Device (iOS now; Android, Windows later)
  capture frame every 5 s
    → perceptual hash unchanged? drop
    → NSFW classifier (+ SensitiveContentAnalysis on iOS when enabled)
    → OCR → adult-domain list + keyword hits (OCR text discarded)
    → score → tier none | digest | urgent (thresholds from server)
  local queue → POST /v1/sync (urgent: immediately; otherwise batched every 15 min)
  the app's sync body carries a heartbeat (the Safari extension's does not)
        │ HTTPS, bearer device token
        ▼
Server (TypeScript / Hono)
  managed:      Cloudflare Workers + D1 + Cron Triggers, WorkOS AuthKit
  self-hosted:  Docker (Bun + SQLite + setInterval), local users
  urgent event → email partners now
  scheduler (every 15 min) → digests, gap detection, retries, cleanup
        ▼
  partner inbox (Resend HTTP API; SMTP also available in Docker)
```

Platform differences live behind three small adapters, each with one implementation per platform:

- **db**: D1 or `bun:sqlite`. Both are SQLite, so they share one migrations folder and the same SQL.
- **auth**: WorkOS or local credentials. Both end by issuing the same device token.
- **mail**: Resend on both platforms. SMTP is Docker-only.

The scheduler entry point is a single function. Cloudflare calls it from Cron Triggers, and Docker calls it from `setInterval`.

## API

All routes except `/v1/info`, the login routes, and the `/p/*` partner links require `Authorization: Bearer <device token>`.

| Route | Purpose |
|---|---|
| `GET /v1/info` | `{mode: "managed" \| "self", auth: "workos" \| "local", version}`. The app uses it to choose the login screen. |
| `GET /v1/auth/workos/start`, `GET /v1/auth/workos/callback` | Managed sign-in. The app opens it with `ASWebAuthenticationSession`, using PKCE. The callback redirects to `APP_REDIRECT?code=…` with a one-time code, or `APP_REDIRECT?error=…` if sign-in failed. |
| `POST /v1/auth/workos/token` | App exchanges the one-time code plus PKCE verifier for a device token. |
| `POST /v1/auth/register` | Self-hosted only. The first user can always register. Afterwards registration returns 403 unless `OPEN_SIGNUP=1`. |
| `POST /v1/auth/login` | Self-hosted. `{username, password, device: {platform, name}}` → `{token}`. |
| `POST /v1/sync` | Heartbeat plus events. Body below. |
| `GET /v1/settings`, `PUT /v1/settings` | Digest frequency (`daily` or `weekly`), digest hour, time zone, `thresholds: {digest, urgent}`, `test_until` (read-only). |
| `POST /v1/test-mode` | Turns test mode on for 60 minutes. Returns `{test_until}`. Calling it again restarts the 60 minutes. |
| `DELETE /v1/test-mode` | Turns test mode off early. |
| `POST /v1/monitoring` | `{source: screen\|safari\|account\|apps, state: off\|on, count?, previous?}` → `{ok, emailed}`. Always adds a digest change line. On `off`, emails active partners ("<name> turned off monitoring") unless `monitoring_off_emailed_at` is under 30 minutes old; a failed send is not retried. v1.4: `count` (int 0–500) is required for `apps` and rejected (400) for other sources; `previous` (0–500) is optional and apps-only. The server decides removals: `baseline` = `apps_blocking` ? max(`previous` ?? 0, `blocked_apps`) : `previous` ?? 0; for `on`, `count` < `baseline` is a removal ("Removed N apps from blocking (M → K)", subject "<name> removed apps from blocking") and emails. `apps` off is always "App blocking turned off" (subject "<name> turned off app blocking") and emails; `apps` on writes "App blocking turned on (K apps)" or, with `previous` < `count`, "Blocked apps: M → K", with no email. Counts read "1 app" / "N apps". `blocked_apps` = `count`; `apps_blocking` = `count` > 0 (0 on a plain off). Emails share the 30-minute gate; the key is `off:<source>:<user>:<minute>:<partner>`. |
| `GET /v1/partners`, `POST /v1/partners`, `DELETE /v1/partners/:id` | Partner emails. Adding a partner sends a confirmation email. |
| `GET /p/confirm/:token` | Partner confirms. They receive nothing until they confirm. |
| `GET /p/stop/:token` | Stop link in every partner email. |
| `GET /v1/devices` | The user's signed-in devices. |
| `DELETE /v1/devices/:id` | Sign a device out and stop gap tracking for it. The removal is listed in the next digest. |
| `DELETE /v1/account` | Deletes the user and all their rows. All partners are emailed. Required by App Store rules. |

Partner links: GET shows a confirm or stop button; the action happens on POST so email link scanners can't trigger it. Confirm only activates a `pending` partner (it never reactivates a stopped one).

### `POST /v1/sync` body

Defined in `contract/sync.schema.json` (JSON Schema). Clients validate against it in their own tests.

```json
{
  "heartbeat": { "at": "2026-10-20T21:41:00Z", "sharing": true, "os": "iOS 27.1", "app_version": "1.2.0" },
  "events": [
    {
      "id": "uuid generated on device",
      "at": "2026-10-20T21:40:55Z",
      "source": "com.apple.mobilesafari | example.com | unknown",
      "category": "sexual",
      "score": 0.93,
      "tier": "urgent",
      "channel": "screen"
    }
  ],
  "safari_seen_at": "2026-10-20T21:30:00Z"
}
```

- v1.3: `heartbeat` is optional. Without it (the Safari extension), the server skips `recordHeartbeat`: no change to `devices` (including `last_sync_at`) or `gaps`, so a Safari-only sync can neither close nor prevent a stale gap.
- v1.3: `channel` is optional (`screen` default, or `safari`) and is stored in `pending_events.channel`. For `safari`, `source` is the domain.
- v1.3: `safari_seen_at` is optional. The server sets `users.safari_seen_at` to the later of the stored value and this value (clamped to server now).
- `events` may be empty. It is capped at 500 per request.
- `category` is `sexual` or `test`. The server rejects `test` events when test mode is off.
- `tier` is `digest` or `urgent`. The device never sends `none` events.
- The response is `{settings}`, so the device picks up threshold changes on its next sync.
- Retries are safe: an event `id` already in `pending_events` is ignored.

### Default thresholds

These are starting values for the pilot and will be tuned from the pilot results.

- `digest`: 0.60
- `urgent`: 0.90

## Data model

The same migrations run on D1 and SQLite.

```
users          id, external_id, email, name, tz, digest_freq, digest_hour, threshold_digest, threshold_urgent,
               test_until, settings_changes(json), created_at,
               monitoring_off_emailed_at                       -- added in migration 0003
               safari_seen_at, safari_enabled, safari_enabled_at  -- added in migration 0004; safari_enabled and safari_enabled_at follow POST /v1/monitoring source=safari (on sets the time, off clears it)
               blocked_apps, apps_blocking                     -- added in migration 0005; follow POST /v1/monitoring source=apps
credentials    user_id, username, pw_hash                      -- self-hosted only, argon2
devices        id, user_id, platform, name, token_hash, sharing, last_sync_at
partners       id, user_id, email, status(pending|active|stopped), token, invited_at  -- invited_at added in migration 0002
login_codes    code_hash, user_id, challenge, platform, name, expires_at   -- 5-minute PKCE hand-off
pending_events id, user_id, device_id, at, source, category, score, tier, emailed_at, email_attempts,
               channel                                         -- added in migration 0004
gaps           id, device_id, started_at, ended_at             -- partial unique index gaps_open: one open gap per device
reports        id, user_id, period_start, period_end, sent_at,
               flags_digest, flags_urgent, flags_test, minutes_off, emails_ok, emails_failed
```

- Device tokens are 32 random bytes; only the SHA-256 hash is stored. Partner link tokens are stored as-is because every partner email embeds the stop link; they only grant confirm or stop for that partner.
- `pending_events` and `gaps` are deleted when the digest covering them is sent successfully.
- `reports` rows are deleted after 3 months. Self-hosters can change this with `REPORT_RETENTION_DAYS` (default 90).
- Trends are the list of a user's reports. There is no separate trends table.

## Flows

### Urgent event

1. A sync arrives with `tier: urgent`.
2. The server inserts the event into `pending_events`.
3. The server emails every active partner: time, source, category, score.
4. On success it sets `emailed_at`. On failure it leaves `emailed_at` null, and the scheduler retries.
5. A sync emails at most 3 urgent events inline. The rest are left with `emailed_at` null for the scheduler retry, so one large sync can't hold the request open.

### Digest

The scheduler runs every 15 minutes. For each user whose digest hour has passed in their time zone and who has no report for the current period:

1. Build the digest from that user's `pending_events` and closed `gaps`. Contents: counts by tier, a list of events with time and source, "Screen sharing off" windows (or "Screen sharing was on the whole time."), and any settings changes. Safari-channel events read "Safari — <domain>". If `safari_enabled` and `safari_seen_at` is in the period: "Safari monitoring active (last seen <time>)". If `safari_enabled`, `safari_enabled_at` is at least 3 days before the period end, and `safari_seen_at` is null or over 3 days old: "The Safari extension hasn't reported in N days — it may be turned off in iOS Settings." (a null `safari_seen_at` reads "hasn't reported yet"). v1.4: if `apps_blocking` is 1 and `blocked_apps` > 0: "App blocking on (K apps)". Otherwise, if it was ever on (`blocked_apps` > 0, or an "App blocking turned off" or removed-everything change line this period): "App blocking off". The urgent email's "Where:" reads "Safari — <domain>" for the safari channel.
2. Email all active partners.
3. On success, in one transaction: insert a `reports` row, then delete only the events and gaps the digest reported (rows that arrived after the build stay for the next one).
4. The digest counts as sent, and is committed, if at least one partner received it. If no partner is active, it is skipped and the data is kept.
5. If every send fails, change nothing. The next run retries.

### Gaps

- A device has at most one open gap (`gaps_open` index); every open-gap insert is `ON CONFLICT DO NOTHING`.
- A sync with `sharing: false` opens a gap if none is open. A sync with `sharing: true` closes the open gap.
- The scheduler opens a gap for any device whose last sync (or creation time, if it never synced) is more than 30 minutes ago, back-dated to that time. The next sync closes it.
- Opening a gap uses the device's clamped clock; closing one uses server time, so a set-back device clock can't shorten a gap.
- Removing a device deletes its gaps, so the change line records the off-time first (`Device removed: <name> (screen sharing off 5h 0m since the last report)`). With no devices signed in, the digest says "No devices are signed in."
- Gaps never trigger an immediate email. They appear only in the digest. Locking the phone ends sharing on iOS, so immediate gap emails would spam the partner.

### Accountability notices

Partners get an immediate email when:

- they are removed by the user (the email goes to the removed partner);
- the user deletes their account (the email goes to all partners).

Removing an active partner returns 502 and keeps the row if the notice can't be sent, so the user can retry. Account deletion proceeds even if notices fail.

Threshold and digest-schedule changes are listed in the next digest. Thresholds are rounded to 2 decimals on `PUT /v1/settings`, so 0.604 and 0.60 are the same setting. To make that possible, `PUT /v1/settings` records a change line that the digest includes. Device removals are recorded the same way. Both are stored in the `settings_changes` JSON array on `users`, which is cleared when the digest sends.

### Test mode

Test mode lets a user and partner check the whole pipeline with a harmless subject: pictures of dogs.

- It is **additive**. The device keeps running every `sexual` check and also runs a `test` check. Real monitoring never turns off.
- On the device, the test check uses the Vision framework's built-in classifier (`VNClassifyImageRequest`) score for the dog label, a keyword hit on "dog" in the OCR text, and one test domain (`example.com`). The same thresholds apply.
- On the server, `POST /v1/test-mode` sets `users.test_until` to now + 60 minutes. Test mode ends on its own at that time. The device learns the state from the `settings` returned by `/v1/sync`.
- Test events go through the normal flows: urgent `test` events email partners immediately and digest `test` events appear in the digest. Every test email has a `[TEST]` subject prefix.
- Each test-mode window (start and end) is recorded in `settings_changes`, so the digest shows a line like "Test mode on 2:10–3:10pm".
- `test` events count separately in reports (`flags_test`) and do not count toward `flags_digest` or `flags_urgent`.

## Failure handling

| Failure | Behavior |
|---|---|
| Device offline | Events wait in the device queue (cap 500; the oldest digest-tier events are dropped first). On reconnect, urgent events are sent first. The offline time shows up as a gap. |
| Urgent email fails | The scheduler retries every 15 minutes, up to 6 attempts (`email_attempts`). After that the event counts toward `emails_failed` in the next report. |
| Digest email fails | Nothing is deleted. The next scheduler run retries. |
| Duplicate sync | The event-`id` primary key ignores repeats while the event is pending. A duplicate arriving after its digest was sent is possible and accepted. |
| D1 or SQLite write error on sync | Return 503. The device keeps the events in its queue and retries. |

## Security

- HTTPS only. Managed: Cloudflare. Self-hosted: put the server behind Caddy or a Cloudflare Tunnel (documented). `docker-compose.yml` publishes the port on `127.0.0.1` only, so the proxy or tunnel is the only way in.
- Passwords use argon2 (`Bun.password`).
- Login is rate limited per IP and per username; sync is rate limited per device. Managed: the Workers rate-limiting binding. Docker: an in-memory limiter.
- The client IP comes from the entry point. Managed: `CF-Connecting-IP`. Docker: `TRUST_PROXY` = `cloudflare` (`CF-Connecting-IP`), `1` (last `X-Forwarded-For` entry, for exactly one reverse proxy), or `0` (socket address, the default).
- WorkOS sign-in uses PKCE. The flow is also bound to the browser that started it by a nonce in the `sunshine_auth` cookie, so a callback replayed from another browser is rejected. The callback can return `?error=` instead of a code.
- The SMTP adapter dedupes in-process on the idempotency key, so a retry while a send is in flight doesn't double-send. (Resend dedupes server-side with the same key.)
- Abuse limits: 1 MiB request bodies, 10 devices per user, 5000 pending events per user (extra events are dropped and the sync still succeeds), one partner invite per address per 24h (429 `invite_throttled`), 100 urgent retries per scheduler run, and at most 50 events listed per digest section (counts still cover all of them).
- No CORS and no web dashboard in v1.
- Logs contain no content: an 8-character user-id prefix, route, status, counts, and email result. Managed logs go to Workers Logs. Docker logs go to stdout and rely on Docker's log rotation. Nothing is logged to the database.

## Testing

- One `bun test` suite runs against the Hono app with the SQLite adapter. It covers:
  - sync validation and idempotency
  - urgent email and retry
  - digest roll-up and deletion
  - gap open and close, including the stale-device case
  - partner confirm and stop
  - account deletion notices
  - test mode: on, auto-expiry, `[TEST]` prefix, `test` events rejected when off, separate counts
  - report retention cleanup
- `contract/sync.schema.json` is the shared contract. Server tests validate fixtures against it.
- A wrangler preview deploy is the D1 smoke test.
- A fake mail adapter in tests records the messages it would send.

## Repository layout (`sunshine-server`)

```
src/            Hono app, routes, scheduler, adapters (db, auth, mail)
migrations/     SQL shared by D1 and SQLite
contract/       sync.schema.json
test/           bun test suite
Dockerfile      Bun image for self-hosting
docker-compose.yml
wrangler.toml   Cloudflare deploy
```


## Out of scope for v1

- On-device VPN or domain filter (v2.0, needs an LLC and an organization developer account)
- Safari Web Extension
- Partner app, SMS, push to partners
- Categories beyond `sexual` (and the `test` category)
- Web dashboard
- Android and Windows clients (separate specs, same contract)

## Open items for client specs

- Pick and evaluate the on-device NSFW model on screenshots. Use the images in `llm-test/data/` as the first evaluation set. Check each model's license.
- iOS: confirm the exact Vision classifier label for dogs on a device, and the score threshold that catches dog photos on screen.
- iOS: SensitiveContentAnalysis entitlement and the onboarding step that asks the user to enable Sensitive Content Warnings.
- iOS: settings and onboarding screen for managed vs self-hosted, with an honest privacy explanation. In both modes, only labels and scores leave the device. What differs is who holds the reports.
