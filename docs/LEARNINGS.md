# Learnings (as of Oct 24, 2026)

- **Don't trust client IP headers by default.** Spoofable `X-Forwarded-For` broke rate limiting, so the client IP now comes from each entry point, set by `TRUST_PROXY`. Behind exactly one proxy, use only the last XFF entry.
- **WorkOS hand-off.** Bind the code to the browser with a cookie nonce (`sunshine_auth`, path `/v1/auth/workos`), and make it atomically single-use. Otherwise a leaked code can be replayed.
- **Idempotency keys must be per recipient.** One shared Resend key across partners meant only one partner was emailed.
- **Scope deletes.** Digest deletes must cover only the events that digest reported. A device clock set backwards must not be able to erase gaps.
- **A failed invite email** must not start the 24 h re-invite throttle.
- **The 30-minute "off" gate** is shared by all sources (screen, safari, account, apps). Partners can't be spammed, but a second distinct "off" within 30 minutes only shows in the digest.
- **Email timing:** the first test event can arrive before the partner confirms. Continuous testing also keeps a single 120 s episode open, so only one email goes out. Explain this before calling it a bug.
- **Pilot operations:**
  - The auto-mode classifier blocks writes into the pilot DB through `docker exec`. Don't work around it.
  - The container restarts on its own after a reboot.
- **Shared migrations** for SQLite and D1 work well. Only ever add new ones.
- **R2 writes from a cloud session: use the S3 API** (Oct 24). With R2 read only, `wrangler r2 object put` answered 403; after the token got bucket-item write, the REST object PUT still did. The S3 endpoint `https://<account>.r2.cloudflarestorage.com` worked with the same token: access key = its id (`GET /accounts/<id>/tokens/verify`), secret = SHA-256 of the token. Read every object back after an upload: one made from the dashboard on a phone stored `manifest.json` as 0 bytes, so a bad manifest now reads as no models instead of a 500.
- **One tuning file per client** (Oct 24, `?client=`): iOS and Windows score with different models, so the same cut-off can mean different things; separate files let each be tuned on its own evidence. Keep field names and meanings shared (the app repo's parity rule), range-check in each client, not here: the server serves the file as stored. When adding a client file, copy the shared one byte for byte first if the client used it before, so its ETag doesn't change.
