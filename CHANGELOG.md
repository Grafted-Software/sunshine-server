# Changelog: Sunshine server

All dates are 2026. New entries go at the top.

## Ages 13 to 17, and a terms page (Dec 24)
- Sunshine asks for an age group. `GET /v1/age-rules` (public) says the minimum age and whether teens can join from the
  caller's country (`cf-ipcountry`; not in the EU, EEA or UK). `PUT /v1/age {group: adult|teen}` stores the answer
  (migration `0012_age.sql`). Accounts from before the question have none and work as they did.
- A teen's reports are held until a parent or guardian confirms as a partner, on a page with a box to tick. While held,
  events are dropped on arrival and no partner is emailed (`NOT_HELD` in `users.ts`). The settings say so:
  `age`, and `guardian: needed|region`. If the parent stops or is removed, everything is held again.
- A teen can't change to an adult through the API. At 18 they write to support, who changes `users.age_group`.
- The reports themselves are the same as an adult's.
- `/terms` is new, and the privacy policy covers teens.

## The Safari setup page says whether Safari is monitored (Dec 23)
- `GET /safari-check?v=2` shows what Sunshine's Safari extension answers on it: "Safari is monitored", or that Allow in
  Private Browsing is still off, or, after 8 seconds without an answer, that Sunshine can't see the page. A button goes
  back to the app. The page is still static, without a script: the extension's content script sets `data-sunshine` on
  `<html>` and the styles do the rest. It never says anything to the server.
- The apps from Dec 23 on open it, on iPhone and Mac. The older ones still get the page that says to open a Private tab
  next, which they need for their own proof. A self-hosted server has to be updated for the new page to show.

## Models offered to developer accounts first, and the head's slots (Dec 21)
- A manifest entry with `"developerOnly": true` is offered only to the accounts in `DEVELOPER_EMAILS`; everyone else gets
  a 404 for that slot, as if it weren't there. Removing the field offers it to everyone.
- `GET /v1/model?slot=<slot>&features=1` answers with `<slot>-features` when this account is offered one, else with the
  slot's own model. The apps ask for Freepik this way: its other version also outputs the features the head reads
  (slot `freepik-head`). Clients that don't send it get what they always did.
- README: the tuning's `stage2.headVeto`, `headMedium`, `headHigh` and their `safari.` twins, off by default.

## Developer accounts can upload flagged captures (Dec 21)
- `POST /v1/dev/captures` (`src/captures.ts`) takes a JPEG and its scores from an app with Settings → Developer →
  Upload flagged captures on (off by default), so a false alarm can be looked at even when the owner missed the
  notification. Only accounts in `DEVELOPER_EMAILS`; every other account gets a 403, so its screenshots still never
  leave the device. Stored in the private R2 bucket `sunshine-dev-captures` (binding `DEV_CAPTURES`, 14-day lifecycle),
  or `DEV_CAPTURE_DIR` on Docker. The route takes bodies up to about 2 MB; the rest of the API keeps its 1 MB limit.

## CPU cap of 5 seconds per invocation (Dec 18)
- `wrangler.toml` sets `[limits] cpu_ms = 5000` (the Workers Paid default is 30 s). A runaway loop now fails with error 1102 after 5 s of CPU instead of
  billing up to 30 s per request, cron run or queue batch. Peak CPU over the last 30 days was 35 ms, so normal traffic is far below the cap.

## No seam in the Shield, and the old sun icon gone everywhere (Dec 18)
- The Shield's two halves were drawn as separately clipped shapes, which left a thin line down the middle. The
  generator now paints the whole shield in one colour and lays the other half over it; `site/shield.svg`, the favicon,
  `icon.png`, `apple-touch-icon.png` and the report's shield are redrawn from it.
- The email footer logo (`assets/email-logo.png`, served at `/email/logo.png`) and the social preview (`site/og.png`)
  still showed the old sun icon; they now show the dune icon and the dune Shield.
- Browsers and mail clients keep the old images (the email images are served `immutable`), so every page and email now
  links them with `?v=2`. Bump the number when an icon changes again.

## The dune Shield on the website and in reports (Dec 18)
- The owner picked the "dune" Shield (a sand-amber shield, cream outline, white sun) as Sunshine's icon. The landing
  page's hero shows it (`site/shield.svg`) in place of the app icon; `icon.png`, `apple-touch-icon.png` and the
  favicon are the new icon (the first two in its dark version, the owner's default), and the report's shield (`assets/email-shield.*`, regenerated into `src/email-logo.ts`)
  is the dune shield without its sun.

## Shielded alerts say what Shield did (Dec 18)
- The owner wanted the Shield mark on shielded alerts and a clearer sign the screens were covered on their own until
  the content passed. A shielded alert in the report gets a "Shielded" badge and a green box with the Shield mark
  (no sun; `/email/shield.png`, from `assets/email-shield.png` via `bun run email-logo`): "Covered automatically" and
  the owner's reworded note, one line (Dec 18): "Sunshine Shield automatically blocked all screens and audio during
  this event until the content was gone. But we still recommend checking in with [name]." The text version and the
  Reports list's `note` say the same.

## Test mode reaches only the user (Dec 17)
- The owner: "test email to the user only, not in flagged events". A test event's urgent email goes to the user's own
  address (no stop link, no reply-to), never to partners (`urgent.ts`). Test events stay out of the partners' report
  (`digest.ts`; `reports.flags_test` still counts them) and out of `GET /v1/reports` (`alerts.ts`).

## Sunshine Shield alerts (Dec 17)
- Events take an optional `shielded: true` (Windows 0.3.3, Sunshine Shield): the alert was seen while Shield covered
  every screen and muted audio. It's stored at digest level whatever tier the app sent, so it never sends an urgent
  email, and the report and the app's Reports list (`note`) carry the owner's line under it: "Sunshine Shield
  automatically blocked all screens and audio during this event, but we still recommend you check in with [name]."
  Migration `0011_shield.sql` adds `shielded` to `pending_events` and `alerts`.

## Lost sign-ins are reported and graced (Dec 16)
- New public `POST /v1/devices/lost-sign-in` (`account.ts`): a client whose token was refused or wiped (a Mac keychain
  reset took one on Dec 16, and nothing reached partners) reports it by its install ID. It's a sign-out like one from
  Settings: an issue in the report, and partners are emailed only if it's still signed out after 2 minutes. Signing in
  on that install ends it. Ignored for an unknown install or a device that synced in the last minute; the answer is the
  same either way, and it's rate-limited per IP like sign-in.

## Quiet computers read "Off, asleep or offline" (Dec 16)
- In the report's Devices list, a computer or Android that was monitoring when it last checked in and has been quiet for
  30 minutes now reads "Off, asleep or offline, last checked in …" instead of "Not monitoring". A shutdown or sleep sends
  nothing, so a powered-off PC was shown as not monitoring. "Not monitoring" stays for a device whose last check-in said
  it wasn't (`offs.ts` `deviceStatus`).

## Device list in reports; short offs aren't emailed (Dec 15)
- Every report ends with a Devices list: each device by kind (iPhone, iPad, Mac, Windows PC, Android; never its own
  name) with its status (Monitoring, Not monitoring, Signed out since, or a phone's last check-in).
- A sign-out on any device, or monitoring turned off on a computer or Android, is now a device off (`offs.ts`, migration
  `0010_device_offs.sql`). Partners get the "turned off" email only if it's still off 2 minutes later, so signing out
  and straight back in no longer emails them. Every off is still an issue in the report, with how long it lasted
  ("Mac: signed out of Sunshine for 40 s") or that it hasn't ended.
- "No signed-in devices" no longer counts a device that signed out.
- Server only: every client (iOS, Mac, Windows, Android) already sends the sign-out, the screen off and on, and its
  sharing heartbeat.

## Email links on freesunshine.app (Dec 15)
- The stop and confirm links and the logo in every partner email now use the website's host, `https://freesunshine.app`
  (new `EMAIL_URL` var in `wrangler.toml`; without it, `PUBLIC_URL` as before). The API stays on
  `sunshine.graftedsoftware.com`, and `/p/*` keeps answering there and on `soulair.graftedsoftware.com`, so links in
  emails already sent still work.

## Search and AI discoverability (Dec 14)
- Every page has Open Graph and large Twitter card tags with a new 1200x630 share image (`site/og.png`, the hero).
- Home and Pricing carry FAQPage structured data built from their visible questions; the app's SoftwareApplication data
  adds Android, the download links, the Apache 2.0 licence and the GitHub repos.
- An IndexNow key file lets us ping Bing and other IndexNow engines when pages change.
- New `site/llms.txt`: a plain summary of Sunshine and its pages for chatbots and agents. The sitemap has lastmod dates.
- The home title and description name Android, and Pricing counts Android among the free devices.

## Home page redesign and dark mode (Dec 14)
- The home page follows the system's dark mode: the same night sky and sunrise, with a modern grey page, lighter grey
  cards and grey-white text below it.
- New "Be free from sin" letter above How Sunshine works; the "Let the light in" mission section is gone. Steps 2 to 4
  are now Start monitoring (a feature list naming the detection models), Add a partner and Be free.
- What your partner sees: a sample alert email beside the kinds of email a partner can get.
- Get Sunshine: one card with a column per platform and its detection features, then a self-host strip. The donate card
  is gone from the home page (Donate stays in the footer).
- The nav pill is frosted glass that takes on the colour behind it; in light mode it turns light over the cream page.

## App updates from /updates/ (Dec 14)
- `GET /updates/<file>` serves the Mac app's Sparkle appcast (`appcast.xml`), the Windows agent's manifest
  (`windows.json`) and the versioned `Sunshine-<version>.dmg` / `SunshineSetup-<version>.exe` they name, from R2
  `downloads/updates/`. Only those names; plain public GETs with no token or identifier. The feeds are signed with the
  update key and the apps check them.
- The privacy page says the Mac and Windows apps check freesunshine.app for updates without any identifier.

## Partner emails through Cloudflare, from reports@freesunshine.app (Dec 14)
- The managed Worker sends through Cloudflare Email Sending (`send_email` binding `EMAIL`, Workers Paid) from
  `Sunshine Accountability <reports@freesunshine.app>`. `MAIL_FROM` moved from a dashboard var into `wrangler.toml`,
  and the binding only lets that address send. No open pixel and no link rewriting; message previews are off on the
  sending domain so report text isn't kept in the dashboard.
- freesunshine.app DNS: Cloudflare added `cf-bounce` MX/SPF/DKIM; the Brevo DKIM, verification and SPF entries are gone,
  and DMARC is `p=none` without Brevo's report address. Aligned through DKIM `d=freesunshine.app`.
- `brevoMail` is removed. Docker keeps Resend or SMTP; the Worker falls back to Resend only if the binding is missing.
- Cloudflare has no idempotency key, so an urgent-email retry after a send that threw can arrive twice.
- The privacy page lists Cloudflare, not Resend, as the email processor.
- WorkOS (Production) sends sign-in emails (verification, codes, password reset) through its Cloudflare custom email
  provider from `noreply@freesunshine.app`, instead of WorkOS's own workos-mail.com. Dashboard setting, no code.

## Contact address team@freesunshine.app (Dec 14)
- The site and docs give `team@freesunshine.app` (was `sunshine@freesunshine.app` for an hour; both forward).

## Website on freesunshine.app (Dec 14)
- The website moved to `https://freesunshine.app` (custom domains `freesunshine.app` and `www.freesunshine.app` on the
  Worker). Cloudflare Redirect Rules send `www` and the old hosts' website paths there with a 301, path and query kept;
  `/v1/*`, `/p/*`, `/email/*` and `/safari-check` still answer on `sunshine.graftedsoftware.com` and
  `soulair.graftedsoftware.com`, so no app or old email link breaks (docs/PROJECT.md "The website").
- Canonical links, sitemap and robots point at freesunshine.app; the contact address is `sunshine@freesunshine.app`.
- `brevoMail` in `src/mail.ts` sends through Brevo when the `BREVO_API_KEY` secret is set. It ran for one evening and
  was turned off: Brevo's free plan adds an open-tracking image and routes every link, the stop link included, through
  its tracking domain, which Sunshine doesn't allow. The managed service is back on Resend from
  `Sunshine Accountability <sunshine@graftedsoftware.com>` (Resend's plan has no room for another domain).

## Partner emails from sunshine@ (Dec 14)
- Partner emails (reports, alerts, invites) now come from `Sunshine Accountability <sunshine@graftedsoftware.com>`
  instead of `reports@`. `MAIL_FROM` is a dashboard var (`keep_vars`), so the change is live without a deploy; the
  README's setup line says so. graftedsoftware.com is verified in Resend.

## Website: the app's view of Privacy and Support (Dec 12)
- An App Store audit found the app's Privacy and Support links reached Donate and Pricing, which Apple can read as a
  way around In-App Purchase (3.1.1). Opened with `?from=app` (iOS 1.7.14 and Mac send it), `site/in-app.js` marks
  the page before it paints, and `styles.css` hides the Donate, Pricing, Self-host, Home and GitHub links and the
  support page's "Supporting Sunshine" section. Links between the two pages keep the flag. Plain visits are unchanged.

## iOS lock grace in the tuning (Dec 11)
- `lockGrace.mode` and `lockGrace.backstopSeconds` in `tuning-ios.json` (README "Detection tuning"): the iOS build of
  Dec 11 leaves the monitored apps open through a lock (All open) by default so a video's audio keeps playing, and
  reads these to change that without a build. Live R2 `config/tuning-ios.json` is `2026-12-11.1` with `all` and 60 s.
  No code change: `GET /v1/config` serves the file as is. iOS only.

## Landing page redesign (Dec 10)
The home page is flat and matte: no glow, blur or shadow, 1px warm lines, light only. Other pages are unchanged.
- A floating pill nav (How it works, Privacy, Pricing, Self-host, Support, GitHub, Get Sunshine).
- The hero is a night sky with crisp stars (`site/stars.svg`) over most of the first screen, the sunrise coming in near
  the bottom. The amber button is the visitor's platform download (Mac when unknown); the other two sit in pills below.
- "How Sunshine Works" is a cream panel that always peeks above the fold, with four steps on an amber rail. The hero's
  contents scale with the window's height so the peek holds on short windows.
- The footer is a flat sunrise of rolling hills in five layers (`site/footer/*.svg`), each at its own scroll depth.
  `scripts/home-art.py` draws the stars and the footer layers.
- `node scripts/serve-site.mjs` serves `site/` locally the way Cloudflare does (clean URLs, the `_headers` CSP).

## Android client prep (Dec 9)
- An Android device's screen off emails partners and goes in the digest, as on Windows and Mac: the Android client
  monitors through an accessibility service that stays on, so turning it off is deliberate. Its alerts and change lines
  say "Android".
- `GET /v1/config?client=android` serves `tuning-android.json`; built-in defaults in `config/tuning-android.example.json`
  (the Windows fields, without `ocr.*` and `windowCheckSeconds`).

## Self-hosting page (Dec 9)
The website has a `/self-host` page: what the server does, why and how to host it with Docker, how Docker differs from
the Workers build Grafted Software runs, the detection-model limit on a self-hosted server, and a prompt to copy into an
AI agent (`site/self-host.js`). Linked from every header and footer, and
from a "Self-hostable options" panel on the home page. Keep its prompts in step with README "Self-host with Docker".

## Open source (Dec 9)
The server is published under the Apache License 2.0. At release it runs the managed service at
sunshine.graftedsoftware.com (Cloudflare Workers, D1, WorkOS) and self-hosts with Docker (Bun, SQLite, username and
password sign-in, mail through your own Resend key or SMTP).

Earlier history is not part of the public repository.
