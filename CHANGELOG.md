# Changelog: Sunshine server

All dates are 2026. New entries go at the top.

## Android client prep (Dec 9)
- An Android device's screen off emails partners and goes in the digest, as on Windows and Mac: the Android client
  monitors through an accessibility service that stays on, so turning it off is deliberate. Its alerts and change lines
  say "Android".
- `GET /v1/config?client=android` serves `tuning-android.json`; built-in defaults in `config/tuning-android.example.json`
  (the Windows fields, without `ocr.*` and `windowCheckSeconds`).

## Open source (Dec 9)
The server is published under the Apache License 2.0. At release it runs the managed service at
sunshine.graftedsoftware.com (Cloudflare Workers, D1, WorkOS) and self-hosts with Docker (Bun, SQLite, username and
password sign-in, mail through your own Resend key or SMTP).

Earlier history is not part of the public repository.
