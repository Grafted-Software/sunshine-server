# Sunshine server (GitHub `Grafted-Software/sunshine-server`)

Start here in a new session. Read these files first:

- `docs/PROJECT.md`: what the server does, its architecture and how to deploy it.
- `CHANGELOG.md`: what shipped.
- `docs/LEARNINGS.md`: gotchas found so far.
- `docs/ROADMAP.md`: next steps and future scope.

The apps are `Grafted-Software/sunshine-app`. Its `docs/PROJECT.md` covers the whole product.

## Rules

- **Tests.** Run `bun test` and `bunx tsc --noEmit` before every commit.
- **Migrations.** `migrations/000N_*.sql` are shared by SQLite (Docker) and D1 (managed). Only ever add new files; never edit one that has shipped.
- **Brand.** Every user and partner string says "Sunshine" (long form "Sunshine Accountability", used for the mail sender name). Identifiers stay as they are: the `sunshine_auth` cookie, the DB file, the Docker service and container names, the `sunshine://` deep link, and the names from the Soulair months (the Worker `soulair-server`, the D1 database `soulair`, the R2 bucket `soulair-models`, the queue `soulair-digests`, the `soulair-vision` model slot, the `soulairVision*` tuning fields and `.soulairmodel` bundles). Stored change lines from before keep their old text in the DB; `issueLine` rewords "Signed out of Soulair".
- **Domain.** The website is `freesunshine.app` (Dec 14); the old host's website paths redirect there by a Cloudflare rule (docs/PROJECT.md "The website"). The managed API is `sunshine.graftedsoftware.com` (`PUBLIC_URL`). `soulair.graftedsoftware.com` stays routed to the same Worker and listed in `PUBLIC_URL_ALIASES` for good: older apps sync on it, and emails sent before Nov 16, 2026 carry links on it.
- **Self-hosting.** The Docker build (`Dockerfile`, `docker-compose.yml`, README "Self-host with Docker") is supported. Keep it building and keep `.env.example` in step with what the server reads.
- **Client parity.** Every client (iOS, Mac, Windows, later Android) gets the same detection behaviour and server features. A new tuning field, model slot or endpoint is designed for all of them, and documented with which clients read it (README "Detection tuning").
- **Public repository.** Never commit or print secrets (Resend, WorkOS, Cloudflare), user data or live tuning files; live tuning stays in R2. Outside pull requests aren't accepted yet (CONTRIBUTING.md).
