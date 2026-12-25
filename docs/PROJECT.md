# Sunshine server: project summary

The Sunshine accountability app (called Soulair from Oct to Nov 16; several identifiers keep that name) is described in the app repo's `docs/PROJECT.md` (GitHub `Grafted-Software/sunshine-app`). This server receives **label-only** events from devices and emails accountability partners. It never receives screenshots or page content.

## One codebase, two deployments

| | Managed (planned default) | Self-hosted |
|---|---|---|
| Runtime | Cloudflare Workers + D1 (`src/worker.ts`, `wrangler.toml`) | Docker: Bun + SQLite (`src/server.ts`, `Dockerfile`, `docker-compose.yml`) |
| Sign-in | WorkOS AuthKit with PKCE and a cookie nonce (`auth-workos.ts`) | Username and password (`auth-local.ts`) |
| Mail | Cloudflare Email Sending (`send_email` binding) | Resend or SMTP (`mail.ts`, `mail-smtp.ts`) |

## What it does
- **Accounts:** auth, bearer tokens, devices, and account deletion (`users.ts`, `account.ts`).
- **Partners** (`partners.ts`):
  - invite by email, with confirm and stop links (HTML pages);
  - re-invites are limited to one per 24 h;
  - a failed send doesn't start that 24 h clock.
- **Age groups** (`age.ts`, Dec 24, migration `0012_age.sql`): 13 and up. A teen's reports are held until a parent or guardian confirms as their first partner, and stop if that partner does (`NOT_HELD` in `users.ts` guards sync, every partner email and the digest). Teens can't join from the EU, EEA or UK until a lawyer has looked. Every client asks before sign-in, so nothing is collected from someone under 13. `site/terms.html` and `site/privacy.html` describe this: change them together.
- **Safari setup page** (`safari-check.ts`): public, static `GET /safari-check`, which the iPhone and Mac apps open in Safari during onboarding. It has no JS and never communicates with the app. From Dec 23 they open `?v=2`: Sunshine's Safari extension answers on the page (`data-sunshine` on `<html>`: `on` or `private-off`) and the page's styles show it, or that no answer came. Without `v=2`, the older apps' page ("Open a private tab next", with steps).
- **Reports list** (`alerts.ts`): `GET /v1/reports` gives the user their own alerts of the last 30 days (pending and reported, from `pending_events` and `alerts`), worded by `emails.ts`'s `where`/`what`/`evidence`/`confidence`, with `status` emailed|next_report|reported. The digest copies reported events into `alerts`; the scheduler prunes them after `ALERT_RETENTION_DAYS`. Each item says `false_alarm` and `false_alarm_locked`. **False alarms** (Nov 5, migration `0009_false_alarm.sql`): `POST /v1/reports/:id/false-alarm {false_alarm: bool}` marks or unmarks one (not test events) only before its report goes out (409 after); the report shows the mark to the partners.
- **Sync** (`sync.ts`, `contract.ts`): `POST /v1/sync` takes events `{id, at, source, category, tier, channel: screen|safari}` plus what decided each one (Nov 3, all optional, labels only: `trigger` explicit|suggestive|nudity_check|keyword|test, stored as `cause`; `detail` the kind of suggestive content or the listed word; `found` image|video|page_text|address|screen|screen_text|window_title; `looks` 1|2; `agreement` two_models|one_model; `shielded` true when Sunshine Shield covered the screens, stored at digest level and noted in reports (Dec 17); a malformed value is dropped, not the event), an optional heartbeat, and an optional `safari_seen_at`. `contract/sync.schema.json` is generated with `bun run contract`.
- **Emails** (`emails.ts`, `email-layout.ts`): every email is multipart/alternative, plain text plus branded HTML from one shared layout. The HTML loads the logo from the public `GET /email/logo.png` (`EMAIL_URL`, else `PUBLIC_URL`, + `/email/logo.png`; stop and confirm links use the same base, `https://freesunshine.app` on the managed server since Dec 15; base64 in the generated `src/email-logo.ts`; `bun run email-logo` regenerates it from `assets/email-logo.png`). Confidence is shown as a percentage.
- **Urgent emails** (`urgent.ts`): sent right away for urgent-tier events, with retries (Resend idempotency keys on Docker; Cloudflare Email Sending has none, so a retry after a send that threw can deliver twice).
- **Monitoring changes** (`monitoring.ts`): `POST /v1/monitoring` with `{source: screen|safari|account|apps, state: on|off, count?, previous?}`.
  - Every call records a change line for the digest.
  - `off` for safari or apps (and an apps removal) emails all partners at once, at most once every 30 minutes per user, with a per-partner idempotency key. Screen sharing off from a phone is recorded only, never emailed.
  - **Device offs** (`offs.ts`, Dec 15, migration `0010_device_offs.sql`): a sign-out (`account` off, any device) or screen off from a computer or Android (deliberate: Quit, uninstall, permission or service off) opens a row in `device_offs` instead of a change line. Partners are emailed only if the device is still off after `OFF_GRACE_SECONDS` (120): a delayed message on the `soulair-digests` queue on the Worker, a timer on Docker, and the scheduler's backstop for any check that didn't run. The same 30-minute limit applies. A sign-in from the same install ends a sign-out; screen on or a sharing heartbeat ends a screen off. Every off is an issue in the next report with how long it lasted, however short (the owner's call); one still open is reported as "still off" until it ends.
  - For apps, a lower count is reported as a removal.
- **Lost sign-in** (`account.ts`, Dec 16): public `POST /v1/devices/lost-sign-in` with `{install_id, platform}`, sent by a client whose token was refused (401) or is gone at launch after setup (a wiped keychain). It opens a `signed_out` device off like a Settings sign-out, so partners are emailed only if it is still signed out after 2 minutes; a sign-in on that install ends it. Ignored for an unknown install or a device that synced in the last minute; always answers `{ok: true}`. All clients (iOS, Mac, Windows, Android) send it.
- **Scheduler** (`scheduler.ts`, `digest.ts`): daily or weekly digests in the user's time zone, plus monitoring gaps, retries and retention.
  - **Retention:** an event is kept only until the digest that reports it; report counts are kept 90 days.
  - **Devices** (Dec 15): every report, all clear included, ends with each device by kind (iPhone, iPad, Mac, Windows PC, Android, numbered when there are two; never the device's own name) and its status: Monitoring, Off, asleep or offline (quiet since its last check-in while monitoring; Dec 16), Not monitoring or Signed out since, and for a phone its last check-in.
  - **Content:** alerts (flagged events) and issues only (`digestIssues` in `digest.ts`, `issueLine` in `emails.ts`): Safari off or not reporting, app blocking off, apps removed, device offs (signed out, computer or Android monitoring off), Screen Time access revoked, sensitivity changes. Nothing else is listed; no alerts or issues gives an "All clear" report.
- **Settings and test mode** (`settings.ts`): thresholds, digest frequency and hour. Test mode adds to real monitoring; its alerts email the user alone and stay out of the report and the Reports list (Dec 17).
- **Rate limits** (`limiter.ts`): keyed on the client IP from the entry point. `TRUST_PROXY` is `0`, `1` or `cloudflare`.

## The website (Dec 6)
The managed Worker also serves Sunshine's website from `site/` (static assets, answered before the Worker runs): the landing page at `/`, `/privacy` (the App Store privacy policy URL), `/terms`, `/support` (the support URL) and `/self-host` (hosting options and a copyable agent prompt, which follows README "Self-host with Docker": change them together). `/donate` redirects to `DONATE_URL` and `/download/windows` streams the Windows installer from R2 (`src/site.ts`). The privacy policy lists what the server stores, so a change to what a client sends, or to retention, updates `site/privacy.html` in the same work. Never add a file to `site/` named after an API path. `site/llms.txt`, `site/sitemap.xml`, the IndexNow key file (`site/<32 hex>.txt`, used to tell Bing and other IndexNow engines a page changed) and the pages' Open Graph and JSON-LD tags describe the product for search engines and chatbots: keep their facts (platforms, price, partner limit) in step with the pages.

The website's address is `https://freesunshine.app` from Dec 14 (the API stays on `sunshine.graftedsoftware.com`, which the apps call). Two Cloudflare Redirect Rules, set in the dashboard (Rules → Redirect Rules), not in this repo: on the graftedsoftware.com zone, `sunshine.` and `soulair.graftedsoftware.com` send every path except `/v1/*`, `/p/*`, `/email/*` and `/safari-check` to the same path on freesunshine.app (301, query kept); on the freesunshine.app zone, `www` goes to the apex. A new API path outside those prefixes must be added to the first rule's exceptions, or the old host will redirect it. Contact address: team@freesunshine.app (Cloudflare Email Routing).

App updates (Dec 14): `GET /updates/<file>` serves what the Mac and Windows apps' updaters fetch, from R2 `soulair-models/downloads/updates/`: `appcast.xml` (the Mac app's Sparkle feed), `windows.json` (the Windows agent's manifest) and the versioned files they name, `Sunshine-<version>.dmg` and `SunshineSetup-<version>.exe` (cached as immutable, so a version's file is never replaced; publish a new version instead). Any other name is a 404. The apps ask `https://freesunshine.app/updates/…` whatever server they sync with, without a token or any identifier. Both feeds are signed with the update key (Ed25519) and the apps check the signature, so this route only serves files; the app repo's `docs/UPDATES.md` covers publishing.

## Models for the app (Oct 23)

`GET /v1/model?slot=` (device token) describes one of the app's stage 2 models: `{name, version, url, sha256, bytes}`, with `url` on `PUBLIC_URL` at `/v1/model/<key>`, which streams the bundle. Slots (Oct 24): `stage2` is Freepik and the default without `slot`; `mobilenet` is GantMan's MobileNetV2. The manifest holds one entry per slot; `/v1/model/<key>` serves any key it names; a manifest that isn't JSON reads as empty. `GET /v1/config` (Oct 24) serves the apps' detection tuning (R2 `config/tuning.json`, or `MODEL_DIR/tuning.json`) with a SHA-256 ETag and 304 on `If-None-Match`; README "Detection tuning" lists the fields. Each client has its own file (`?client=ios` → `config/tuning-ios.json`, `?client=windows` → `tuning-windows.json`, else the shared `tuning.json`). Windows models are manifest slots `win-marqo` and `win-freepik` (plain ONNX). From Dec 21 `features=1` asks for `<slot>-features` (Freepik with its features as a second output), `freepik-head` is the head that reads them, and an entry with `developerOnly: true` is offered only to `DEVELOPER_EMAILS`. The managed Worker reads them from the R2 bucket `soulair-models` (binding `MODELS`: `models/manifest.json` and the bundles it names); a self-hosted server reads `MODEL_DIR` (`src/server.ts`). Without either, `/v1/model` is 404 and the app keeps its built-in detection. `src/models.ts`, `test/models.test.ts`.

## Schema
- **Migrations** `0001_init` → `0005_apps`:
  - partner `invited_at`;
  - `monitoring_off_emailed_at`;
  - the Safari channel, `safari_seen_at` and `safari_enabled`;
  - `blocked_apps` and `apps_blocking`.
- **Version:** SQLite `user_version` = 5.

## Pilot (retired)


## Develop
```bash
bun install
bun test           # 175 tests
bunx tsc --noEmit
```
