# Roadmap and open items (as of Oct 24, 2026)

## Deferred fixes
- **De-duplicate urgent emails across channels.** The same incident seen by both the screen and Safari channels sends two urgent emails. Coalesce per user within the episode window.
- **Lost "apps off" while offline.** An app-blocking toggle-off sent while the phone is offline is never re-sent. Queue `POST /v1/monitoring` on the client, or reconcile from the heartbeat.
- **Race on the shared queue at sign-out** (client and server). Events queued by the Safari extension can sync after sign-out.
- ~~**A "Safari monitoring turned on" line on every sign-in.** Safari is always on in iOS 1.4.1, so consider making `safari_enabled` implicit for clients ≥ 1.4.1.~~ Fixed Dec 4: an "on" while already on writes nothing.
- **Partial partner failure.** When some partners' emails fail, `monitoring_off_emailed_at` is still set. Those partners only see it in the digest.
- **Limiter order.** The limiter runs before body validation. Low priority.
- **Docs:** clean up the README notes on the wrangler/PUBLIC_URL chicken-and-egg problem and Workers Paid subrequest caps.

## Managed launch (in progress, Oct 22)
Done: Worker `soulair-server` deployed through Workers Builds on `soulair.graftedsoftware.com` (free plan), D1 `soulair` migrated, Resend and WorkOS (staging) secrets set, and the WorkOS redirect URI accepted. Left: an end-to-end sign-in from the iOS 1.5.7 build, confirming the cron runs, switching to WorkOS **production** keys before real users, and optionally moving the API to `api.soulair…` if a landing page needs the root.

1. Cloudflare Workers Paid plan, plus D1 database creation and migrations (`wrangler d1 migrations apply`).
2. WorkOS production project: redirect URIs and `APP_REDIRECT=sunshine://auth`. **Run a real end-to-end sign-in test**; it has only been mocked so far.
3. Resend domain for `graftedsoftware.com`, which is already used by the pilot.
4. Point the iOS app's `ServerConfig.managedURL` at the managed host.
5. Monitoring, alerts and backups for D1.

## Detection tuning (Oct 24)
- ~~Per-platform tuning~~ Done Oct 24: one file per client (`?client=`). Once every iOS build in use sends `client`, the shared `tuning.json` can go.
- ~~ONNX model slots for Windows~~ Done Oct 24: `win-marqo`, `win-freepik`. Next: a MobileNet ONNX slot, so Windows can run the model iOS prefers.
- **A staleness issue** in the digest for a Windows device with no heartbeat in over 24 h.

## Future scope
- **Android and Mac clients** (Windows is in beta) against `contract/sync.schema.json`, each reading `GET /v1/config` and `GET /v1/model`. Version the schema when it changes.
- **Partner-side features:** a partner approving removals (option C, previously out of scope) and per-partner digest preferences.
- **v2.0:** VPN or content-filter coverage (client side; the server needs only new event sources).
