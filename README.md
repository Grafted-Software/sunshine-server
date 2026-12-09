# Sunshine server

Receives label-only events from Sunshine devices and emails accountability partners.
Screenshots never leave the device. The server stores events only until the digest that reports them is sent,
and keeps report counts for 90 days.

One codebase, two ways to run it:

| | Managed (default) | Self-hosted |
|---|---|---|
| Runtime | Cloudflare Workers + D1 | Docker (Bun + SQLite) |
| Sign-in | WorkOS AuthKit | Username + password |
| Mail | Resend | Resend or SMTP |

API contract for clients: `contract/sync.schema.json` (regenerate with `bun run contract`).
Design: `docs/superpowers/specs/2026-10-20-server-v1-design.md`.

## Develop

```bash
bun install
bun test
bunx tsc --noEmit
```

## Self-host with Docker

1. `cp .env.example .env` and fill in `PUBLIC_URL`, `MAIL_FROM`, and how to send mail: your own `RESEND_API_KEY`
   (a send-only key from [resend.com](https://resend.com), with `MAIL_FROM` on a domain you verified there) or an
   `SMTP_URL`. Partner invites, digests and alerts are all email, so one of the two is required.
2. `docker compose up -d --build`. The server listens on `127.0.0.1:8092` only (see `BIND_ADDR` below).
3. Put HTTPS in front of it. For example, with a Cloudflare Tunnel:
   `cloudflared tunnel --url http://127.0.0.1:8092` (quick test), or a named tunnel for production.
   Caddy (`reverse_proxy 127.0.0.1:8092`) also works.
4. Set `TRUST_PROXY` to match step 3. The server uses it to find the client address for rate limiting:
   - `cloudflare`: behind a Cloudflare Tunnel. Uses `CF-Connecting-IP`.
   - `1`: behind exactly one reverse proxy that appends `X-Forwarded-For` (Caddy, nginx/NPM). Uses the last entry only, since earlier ones are client-supplied.
   - `0` (default): the port is published directly. Uses the socket address and ignores proxy headers.

   A wrong value lets clients spoof their address (or puts every client behind the proxy's one address).
5. `BIND_ADDR` is the host address the port is published on (default `127.0.0.1`). Set it to a LAN or Tailscale address to reach the server without a proxy (phones then connect over plain `http://`).
6. Data lives in a SQLite file at `DB_PATH` (default `/data/sunshine.db`) on the `sunshine-data` Docker volume. Back that volume up. `PORT` (default 8080) is the container port; `BIND_ADDR` only changes the host side.
7. In the app, choose **Use a different server** on the sign-in screen and enter your `PUBLIC_URL`. The first account you create is yours.
   Set `OPEN_SIGNUP=1` to let others register.
8. Models and tuning. Without them a self-hosted server still works: clients use their built-in tuning, and Windows
   uses the models its installer ships. The iOS and Mac apps, though, download Marqo, the vision add-on and Freepik
   from the server they're signed in to, so without `MODEL_DIR` they run only the built-in LOVOO model and Apple's
   checks, which catch less. To serve them, put `manifest.json` and the bundles it names in a directory, mount it
   and set `MODEL_DIR` to it (see `docker-compose.yml` and `.env.example`). The manifest has one entry per slot,
   `{"stage2": {name, version, key, sha256, bytes}, "soulair-vision": {...}, "mobilenet": {...}}`. The app downloads a slot from
   `GET /v1/model?slot=<slot>` with its device token and checks the SHA-256. Bundles are built with the app repo's
   `scripts/export-freepik-coreml.py`, `scripts/export-soulair-vision-coreml.py`, `scripts/export-mobilenet-coreml.py`
   and `scripts/pack-model.py`. Tuning files go in the same directory ("Detection tuning" below).

## Deploy the managed service (Cloudflare)

Runs on the Workers **free** plan at pilot scale. Each request makes 5 to 11 D1 queries, under the free cap of 50. Each 15-minute cron sends at most 4 reports and retries at most 4 urgent emails (`schedulerBudget` in `src/worker.ts`); anything left goes out on the next run.

1. Create a D1 database named `soulair` (dashboard → Storage & databases → D1, or `bunx wrangler d1 create soulair`). Put its id in `wrangler.toml` as `database_id`.
2. Connect the repo with Workers Builds (dashboard → Workers & Pages → Create → Import a repository):
   - Root directory: `/`
   - Build command: leave empty
   - Deploy command: `npx wrangler d1 migrations apply DB --remote && npx wrangler deploy`. The migrations run on every deploy and are no-ops when nothing is new.
3. Worker → Settings → Variables and secrets:
   - Text: `PUBLIC_URL` = `https://sunshine.graftedsoftware.com` (the first custom domain in `wrangler.toml`; no trailing slash; `soulair.graftedsoftware.com` until Nov 16, now listed in `PUBLIC_URL_ALIASES`), and `MAIL_FROM` = `Sunshine Accountability <reports@graftedsoftware.com>`
   - Secrets: `RESEND_API_KEY`, `WORKOS_CLIENT_ID`, `WORKOS_API_KEY`
   - Optional secret: `DEVELOPER_EMAILS`, comma-separated. Only these accounts get `developer: true` in `GET /v1/settings`, and the iOS app (1.7.13 on) shows Settings → Developer only to them, or in a debug build. The Docker server reads the same variable.

   `keep_vars = true` in `wrangler.toml` keeps these across deploys.
4. WorkOS dashboard: add the redirect URI `<PUBLIC_URL>/v1/auth/workos/callback`. A sign-in an app starts on a host in `PUBLIC_URL_ALIASES` (wrangler.toml `[vars]`, comma-separated) is sent to `PUBLIC_URL` first, so only that host's callback is needed.
5. Models for the app come from the R2 bucket `soulair-models` (`[[r2_buckets]]` in `wrangler.toml`, binding `MODELS`): `models/manifest.json` (`{"stage2": {name, version, key, sha256, bytes}, "mobilenet": {...}}`, one entry per slot) and the bundles it names under `models/`. To ship a new model, build it with the app repo's `scripts/export-freepik-coreml.py` (slot `stage2`), `scripts/export-mobilenet-coreml.py` (slot `mobilenet`) or the Codemagic workflow `soulair-vision-coreml` (slot `soulair-vision`, the iOS stage 1 add-on, `SoulairVision-<version>.soulairmodel`) and `scripts/pack-model.py`, then
   `bunx wrangler r2 object put --remote soulair-models/models/<key> --file <bundle>` and upload the new `manifest.json` the same way. The apps' detection tuning (`GET /v1/config`) is `soulair-models/config/tuning-ios.json`, `config/tuning-windows.json` and the shared `config/tuning.json`, uploaded the same way (`--content-type application/json`); see "Detection tuning" below (`--remote` matters: without it wrangler 4 writes to a local simulation and reports success). The dashboard's R2 upload works too. No deploy needed: the app sees the new version on its next check.

   **The closer look for iOS 1.7.0 to 1.7.5.** iOS 1.7.6 turns Safari's closer look on by itself; 1.7.0 to 1.7.5 have it off unless the file says otherwise, and the live `tuning-ios.json` (`2026-12-02.1` as of Dec 2: also `stage1.sensitive: false`, so Apple's check no longer counts on screen share) doesn't. To give those phones the closer look, add `"closerLook": true` under `safari` in the live `tuning-ios.json` (and in `tuning.json` if it is still a copy of it), give it a new `version`, and upload it. Those builds then also run Freepik under the gate on every image whose whole Marqo score reaches 0.05, only to log it (about 80% of Safari images in field testing; they have no `safari.closerLookLogUnder`), and they don't have Freepik's neutral overruling the add-on (`safari.neutralOverrules`, 1.7.6), so on them an add-on or swimsuit-label flag still counts when Freepik calls the image neutral. field testing asks for one read of `avail=` on the oldest iPhone supported first.

To try the Worker locally against a local D1: `cp .dev.vars.example .dev.vars`,
`bunx wrangler d1 migrations apply DB --local`, then `bunx wrangler dev --local --port 8788 --test-scheduled`. `wrangler dev` needs Node; it does not run under the Bun runtime.

## Detection tuning

Each client has its own file, so each is tuned separately: `GET /v1/config?client=ios` serves `config/tuning-ios.json` `?client=windows` serves `config/tuning-windows.json`, and `?client=macos` (the Mac client, Dec 7) serves `config/tuning-macos.json`, which starts as a copy of the iOS file because the Mac runs the iOS detector, and `?client=android` (the Android client, in development from Dec 9) serves `config/tuning-android.json`, which reads the Windows fields because Android runs the Windows client's Rust core (no `ocr.*` or `windowCheckSeconds`: it reads on-screen text through Android's accessibility service); a client without its own file, and iOS before 1.6.4 (no `client`), get the shared `config/tuning.json` (today a copy of the iOS file). Managed: R2 `soulair-models/config/…`. Self-hosted: `MODEL_DIR/tuning-<client>.json` and `MODEL_DIR/tuning.json`. Start from `config/tuning-ios.example.json`, `config/tuning-windows.example.json` and `config/tuning-android.example.json`, which hold each client's built-in defaults.

The iOS app asks once per launch and right after sign-in (and on **Sync now** in its Developer page); the Windows client on its first sync after a start (on a new install, right after sign-in) and then daily. Each applies the JSON on top of its built-in defaults, so tuning changes without a build. Fields share a name and meaning across clients where they apply: both read `version`, `sampleIntervalSeconds`, `episodeWindowSeconds`, `levels` and `keywords`; the table below is iOS's, and Windows' own fields follow it. Design a new field for every client: see "Client parity" in `CLAUDE.md`.

Every field is optional; a missing, out-of-range or misspelt value keeps the app's built-in default. A file that isn't valid JSON, or has a value of the wrong type (`"2"` where a number goes, say), is rejected whole and the app keeps the last good one; Developer → Server tuning then says "the server's tuning isn't valid".

| Field | Values | What it sets |
|---|---|---|
| `version` | any text | Shown in the app's Developer page and logged as `tuning=` |
| `stage2.mode` | `off`, `flags`, `always`, `freepik` (stage 2 only) | Whether and when the stage 2 model runs on screen share |
| `stage2.model` | `freepik`, `mobilenet` | Which stage 2 model; the app downloads it if needed |
| `stage2.twoCrops`, `stage2.neuralEngineOnly` | true / false | Second crop; Neural Engine and CPU only |
| `stage2.suggestiveWeight` | 0 to 1 | How much the suggestive class counts in the stage 2 score |
| `stage2.neutralOverrules` | true / false (true) | Screen share: when stage 2 is Freepik and gave a verdict this frame, a swimwear, underwear or revealing flag from the soulair-vision add-on, or Vision's swimsuit label, counts for nothing if Freepik calls the crop that signal peaked on neutral at `stage2.neutralOverrulesFrom` or above; such a crop stage 2 didn't look at gets one look (logged `s2sug=`), in `flags` mode too when the frame was under stage 2's gate (for the neutral verdict alone, within the per-minute cap: `s2sug=capped` past it). Freepik's own scores, its suggestive class included, are untouched; without a fresh verdict the signals count as before (iOS 1.7.6). Since 1.7.0 the add-on and the label made all 3 Safari alerts, and in field testing the add-on's underwear output flagged two images Freepik had called neutral at 1.00. Windows reads the same field |
| `stage2.neutralOverrulesFrom` | 0 to 1 (0.95) | Freepik's P(neutral) from which `stage2.neutralOverrules` applies on screen share (iOS 1.7.6). In field testing, 96% of Freepik's looks at real browsing were neutral at 0.95 or more; on stock photos 0.95 dropped 19% of swimwear and 9% of underwear reports and 10 of 18 flags on neutral photos (0.99: 10%, 3%, 7). Windows reads the same field |
| `stage2.explicitMarqoFloor` | 0 to 1 (0.15; 0 turns it off) | Screen share (iOS 1.7.9; field testing): stage 2's explicit part (Freepik's medium + high) counts only when Marqo's best crop on the frame reaches this. Below it, that part counts for nothing, as in Safari, where Freepik counts only from Marqo 0.15 (`safari.closerLookGate`). Its suggestive class and its neutral are untouched, and without Marqo (the add-on off, or stage 2 alone) there is no gate. In field testing Freepik alone, at 0.60–0.77 with Marqo 0.07, reported a YouTube Short of a man talking. Windows reads the same field |
| `stage2.urgentNeedsBoth` | true / false (true) | Screen share (iOS 1.7.9): stage 2 at Urgent counts as Urgent only when Marqo reaches the level's concerning cut-off on the crop stage 2 judged; otherwise just under Urgent. As `safari.urgentNeedsBoth` in Safari; Windows reads the same field |
| `stage2.lowCounts` | true / false (false) | Screen share (iOS 1.7.9): stage 2's suggestive class (Freepik's "low") counts through the level's swimwear cut-offs. Off, as in Safari, where it has only ever been logged; swimwear then counts through Vision's swimsuit label and the add-on. iOS only: Windows has no swimsuit label, so its P(low) keeps counting. Until 1.7.9 it counted on screen share |
| `stage2.skipUnderFloor` | true / false (true) | Screen share and the Mac (app, Dec 7, 2026; battery): in `always` mode stage 2 doesn't run on a frame where Marqo stayed under `stage2.explicitMarqoFloor` on every crop, where its explicit part would count for nothing; the frame scores as if stage 2 had said 0 (`s2=skipped`), and Freepik's neutral rule still asks for its own look. A field of its own because builds before it read an unknown `stage2.mode` as `flags`. Windows has the same effect from its `flags` mode, whose Marqo gate (`stage2.marqoGate`, 0.15) is the floor |
| `stage1.neuralEngineOnly` | true / false (false) | Screen share and the Mac (app, Dec 7, 2026): Marqo and the add-on run on the Neural Engine and CPU only, as `stage2.neuralEngineOnly` does for stage 2; for a battery A/B. Windows runs its models on the CPU |
| `stage1.crops` | `tiles`, `pictures` | What stage 1 classifies besides the whole frame |
| `stage1.soulairVision` | true / false (true) | Whether the soulair-vision add-on runs and counts in stage 1 (iOS 1.6.6; downloaded from slot `soulair-vision`). Its cut-offs: `levels.medium\|high.soulairVisionDigest`, `.soulairVisionUrgent` (0 to 1, digest < urgent; 0.60, 0.80), as on Windows; revealing on High has its own `levels.high.soulairVisionRevealingDigest`, `.soulairVisionRevealingUrgent` (0.75, 0.90) |
| `stage1.swimsuitLabelSupport` | 0 to 1 (0.20) | The soulair-vision add-on's swimwear or underwear output Vision's swimsuit label needs before it counts, on screen share and in Safari (iOS, the build after 1.6.6). 0 lets the label count alone. Nov 7 Safari eval at 0.20: men in swim shorts 16% → 8% flagged on High, women's swimwear 94% → 89% (0.30 cost 11 points). iOS only: Windows has no swimsuit label |
| `stage1.nsfwModel`, `stage1.sensitive` | true / false (false, true; the NSFW model was on until iOS 1.7.9) | Screen share: the built-in NSFW model runs; Sensitive Content Analysis runs. From iOS 1.7.9, as in Safari, the NSFW model is off and the check's yes counts only when the explicit score that counts (stage 2's, after its rules) is 0.30 or more. Turn the check off with `stage1.sensitive: false`, as `safari.sensitive: false` does in Safari |
| `stage1.explicit` | `lovoo`, `both`, `strict`, `marqo` (`marqo` from iOS 1.7.9, as in Safari; `both` before) | Screen share: how stage 1's explicit image score combines the built-in NSFW model with Marqo's score from the add-on's run: lovoo alone, their geometric mean, the lower, or Marqo alone. Stage 2 replaces it whenever it runs (iOS 1.6.6) |
| `safari.tiles`, `.nsfwModel`, `.sensitive`, `.soulairVision`, `.explicit` | as above (true, false, true, true, `marqo`) | The Safari handler's stage 1 (its only stage when `closerLook` is off): tiles for long images, and the same switches. `explicit` is its Marqo check: lovoo alone flagged about a fifth of neutral photos there, and on Safari's blind evaluation Marqo alone flagged as few as `both` and caught more of the explicit set. lovoo off still runs when the add-on's model isn't there (iOS 1.6.6). Live in R2 since `2026-10-25.3` (`explicit: marqo`); the live file has had `sensitive: false` since `2026-11-10.1` (Apple's Sensitive Content Analysis decided 3 of 8 false alerts in field testing, and Apple's documentation says the framework isn't for reporting on someone's behaviour) |
| `safari.closerLook` | true / false (true) | A second stage in the Safari handler: Marqo only chooses which images get a closer look, and the Freepik graded model decides the explicit score (iOS 1.6.7). On by default from iOS 1.7.6; 1.6.7 to 1.7.5 default to off and take it from this file (see "The closer look for iOS 1.7.0 to 1.7.5" above). The handler needs the Freepik model, which the app downloads from slot `stage2` and shares through its App Group; if it's missing or can't load, Marqo's score counts, capped just under urgent. Windows has its own Freepik second stage (`stage2.*` below), so no parity gap |
| `safari.closerLookGate` | 0 to 1 (0.15) | Marqo's score on the whole image from which Freepik's closer look counts (iOS 1.6.7). 0.15, as Windows' `stage2.marqoGate`, in iOS 1.7.0; it was 0.05 in 1.6.8 and 1.6.9, where Freepik alone reported a neutral video twice (field testing). From 0.05 to the gate, 1.7.0 to 1.7.5 still run Freepik and log its verdict (`s2under=`) without counting it; from 1.7.6 Freepik looks there only when `safari.closerLookLogUnder` is on, or when a suggestive flag asks (`safari.neutralOverrules`), and its verdict there still never counts for the explicit score |
| `safari.closerLookLogUnder` | true / false (false) | Freepik also looks at images whose whole Marqo score is between 0.05 and the gate, and logs its verdict (`s2under=`) without counting it (iOS 1.7.6; 1.7.0 to 1.7.5 always do this when the closer look is on). Off by default because, with the closer look on for every user, it runs Freepik on about 80% of Safari images only to log (716 of 889 lines in field testing). iOS only: Windows has no logged-only look |
| `safari.reportedImageDays` | 0 to 60 (7) | Days an image Safari reported isn't scored or reported again; seen again, it shows its content warning again if it was urgent (iOS 1.7.10; field testing). 0 turns it off. iOS only: Windows and screen share have no image address |
| `safari.neutralOverrules` | true / false (true) | In Safari, a swimwear, underwear or revealing flag from the soulair-vision add-on, or Vision's swimsuit label, counts for nothing when Freepik has looked at the same image and calls it neutral at `safari.neutralOverrulesFrom` or above (logged `overruled=`; the rule's state is `nv:` in `cfg=`). A flag on an image Freepik hasn't looked at asks it to, under the gate too (`s2asked=1`); that verdict only overrules, never flags. Freepik's own scores are untouched; without its verdict (closer look off, model missing or failed, or MobileNet as the model) the signals count as before (iOS 1.7.6). Since 1.7.0 the add-on and the label made all 3 Safari alerts, and in field testing the add-on's underwear output flagged two images Freepik had called neutral at 1.00. Screen share and Windows read `stage2.neutralOverrules` |
| `safari.neutralOverrulesFrom` | 0 to 1 (0.95) | Freepik's P(neutral) from which `safari.neutralOverrules` applies (iOS 1.7.6). In field testing, 96% of Freepik's looks at real browsing were neutral at 0.95 or more; on stock photos 0.95 dropped 19% of swimwear and 9% of underwear reports and 10 of 18 flags on neutral photos (0.99: 10%, 3%, 7). Screen share and Windows read `stage2.neutralOverrulesFrom` |
| `safari.urgentNeedsBoth` | true / false (true) | Freepik at Urgent counts as Urgent only when Marqo's best tile reaches the level's concerning cut-off; otherwise it stops just under Urgent, so it's concerning and needs its second look (iOS 1.7.0). Windows reads `stage2.urgentNeedsBoth` for the same rule |
| `safari.closerLookGateWhole` | true / false (true) | The gate compares Marqo's whole-image score, not the best of the image and its tiles (iOS 1.6.8). In field testing a tile alone sent 157 of 339 gated images to Freepik, including a false flag. iOS only: Windows has no tiles |
| `safari.closerLookUnits` | `cpu`, `all` (`cpu`) | Core ML compute units for the closer look in the Safari handler. CPU only by default, because iOS 27 counts Neural Engine memory against the handler (iOS 1.6.7) |
| `safari.closerLookRelease` | true / false (false) | Free the Freepik model after each closer look, instead of keeping it loaded while the handler lives (iOS 1.6.7) |
| `safari.labelSupportWhole` | true / false (true) | In Safari, Vision's swimsuit label takes the add-on's swimwear or underwear support (`stage1.swimsuitLabelSupport`) from the whole image, not its best tile (iOS 1.6.8). A clothed photo was reported as swimwear on a tile's support of 0.45 with 0.12 on the whole image. iOS only: Windows has no swimsuit label |
| `safari.addOnWhole` | true / false (true) | In Safari, the soulair-vision add-on's own outputs (swimwear, underwear, revealing) count from the whole image, not its best tile (iOS 1.6.8). Three false alerts in field testing came from a tile alone (0.62–0.65 on a tile, 0.02–0.11 on the whole image). iOS only: Windows has no tiles |
| `stage1.fineGrid` | true / false | Half-size tiles on large screens |
| `sampleIntervalSeconds` | iOS 1 to 5 (5 from Dec 7, 2026; 2 before); Windows 2 to 30 (5, doubled on Battery Saver) | Time between sampled frames (iOS, the Mac) or scans (Windows). Every client is at 5 s from Dec 7; a held capture is looked at again 4 s after it on all three |
| `stillRecheckSeconds` | 0 to 120 (0 never) | How often an unchanged screen is scored again |
| `urgentNeedsTwoCaptures` | true / false | Urgent needs two captures about one interval apart; a lone capture at Urgent isn't reported (iOS 1.7.6; before, it went in for review). iOS Safari (1.6.6, Nov 2) reads it too: a flagged image or video frame is held, and urgent only if its second look agrees (the image still on screen 3 s later, or the video's next frame). Gone by then, it isn't reported; with no answer from the page at all, it goes in for review |
| `reviewNeedsTwoCaptures` | true / false (true) | A capture at review level isn't reported unless another flagged capture came within the same window (iOS 1.6.6; Windows reads it too). iOS Safari (Nov 2): unless the image or frame's second look is flagged too. Safari's page text (keywords) isn't held: from iOS 1.7.6 the page sends it only once it has stayed on screen 3 s |
| `nextCaptureConfirms` | true / false (true) | Only the next capture confirms a held one: a capture that scored under review level drops the hold, so flagged, clean, flagged isn't a pair (iOS 1.7.11 screen share and Windows beta.14; field testing, Dec 3). false brings back the old rule, where any two flagged captures within the window pair. Safari doesn't read it: its second look is already the same image 3 s later |
| `episodeWindowSeconds` | 0 to 600 | Flags closer than this share one event (what partners are sent; the device warns on every urgent capture regardless) |
| `levels.<low\|medium\|high>.digest`, `.urgent` | 0 to 1, digest ≤ urgent (Low 0.75 / 0.95, Medium 0.60 / 0.90, High 0.60 / 0.80) | The explicit score's cut-offs for that level. High reports from 0.60 since Nov 6 (built into the next iOS and Windows builds; older builds take it from this field), not its stored 0.45 |
| (no field) | | Suggestive content (swimwear, underwear, revealing clothes; Windows' Freepik "low" class) is never urgent from the next iOS and Windows builds: its score stops just under the level's urgent cut-off |
| `levels.<level>.suggestiveDigest`, `.suggestiveUrgent` | 0 to 1, digest < urgent | Swimwear and scant clothing's cut-offs for that level (none on Low by default) |
| `keywords.explicit`, `keywords.context` | lists of words, `word*` for a word start | Replace the app's keyword lists. A `context` word read in an image counts only with the image's support; in Safari from iOS 1.7.6 that support is Freepik's score when Freepik decided the image, none under the gate, and the detector's own score without the model, as Apple's check and screen share already do (no field; in field testing a word took its support from Marqo's 0.31 on an image Freepik called neutral at 1.00) |
| `keywords.needSupport` | true / false (true) | A listed word in text counts only with support (iOS 1.7.7, Windows 0.1.0-beta.12; field testing: in the logs a word in page text alone made 18 alerts, at most one judged right). It counts in the site's address (the domain; explicit words anywhere, ambiguous ones at a label's start), as an explicit word typed in a search, or with an image score of 0.30. Without support it's logged (`kw=~porn`) and nothing is sent. Where the search and the image come from: iOS Safari reads the address's query (`q`, `query`, `search`, `search_query` and a few engines' own keys) and takes an image or video frame on the same host within two minutes, either order (Freepik's score where it decided, none under the gate); iOS screen share takes the frame's image score and has no search; Windows reads a search page's window title (Google, Bing, DuckDuckGo, Yahoo, Brave, Ecosia, Startpage) and takes the scan's image score. false: an explicit word counts on its own, as before. Ambiguous words need support either way. Alerts from a search say `found: search` ("in a search" in the emails) |
| `models[]` | `{id, name, slot, title, classes, suggestiveWeight, note}` | Stage 2 models: an id the apps don't have adds a model; a built-in id (`freepik`, `mobilenet`) replaces that one's definition |
| `models[].classes` | the model's labels onto `neutral`, `low`, `medium`, `high` | How its classes count: low is suggestive (at the suggestive weight), medium plus high explicit |
| `models[].suggestiveWeight` | 0 to 1 | That model's suggestive weight, unless `stage2.suggestiveWeight` is set on the device in Developer |

**Windows fields** (`tuning-windows.json`; built-in defaults in `config/tuning-windows.example.json`). Settings → Developer on a pre-release build overrides each one on that PC. The Android client reads the same fields from `tuning-android.json`, except `ocr.*` and `windowCheckSeconds`.

| Field | Values (default) | What it sets |
|---|---|---|
| `sampleIntervalSeconds` | 2 to 30 (5) | Time between scans, doubled with Battery Saver on |
| `stage2.mode` | `off`, `flags` (default), `always` | Off: Marqo alone (can't reach urgent). Flags: a closer look when Marqo or the skin share passes its gate; and, from Windows 0.1.0-beta.11 while `stage2.neutralOverrules` is in force (the rule on, Freepik, a level with add-on cut-offs), when the soulair-vision add-on reaches its own concerning cut-off, a cue the spot's neutral back-off never holds back, so Freepik can overrule the flag (a spot whose add-on flag was overruled in the last 30 s isn't asked again). Always: every newly scored photo |
| `stage2.model` | `freepik` (default), `mobilenet` | The closer-look model; MobileNet is downloaded from slot `win-mobilenet` when chosen |
| `stage2.marqoGate`, `stage2.skinGate` | 0.05 to 1 (0.15, 0.35) | What sends a photo for a closer look in Flags mode |
| `stage2.perMinute` | 1 to 60 (6) | The closer look's budget. Past it queued photos wait for the next free look, and one dropped from the full queue counts on Marqo alone (and the add-on), as without a closer look; except that from Windows 0.1.0-beta.11 the add-on counts 0 for a photo at a spot whose add-on flag a closer look overruled in the last 30 s (`stage2.neutralOverrules`) |
| `stage2.keepLoadedSeconds` | 10 to 600 (150 from beta.15; 60 before) | How long the closer-look model stays loaded after its last use |
| `stage2.backoffMarqoHits` | true / false (false) | A Marqo hit also waits out a spot's back-off on moving content, as the skin cue does |
| `stage2.urgentNeedsBoth` | true / false (true) | The closer look at Urgent counts as Urgent only when Marqo reaches the level's concerning cut-off on that photo; otherwise it stops just under Urgent (Windows 0.1.0-beta.10). iOS reads `safari.urgentNeedsBoth` for the same rule |
| `stage2.neutralOverrules` | true / false (true) | The soulair-vision add-on's swimwear, underwear or revealing part counts 0 when the closer look is Freepik and calls the photo neutral at `stage2.neutralOverrulesFrom` or above. Freepik's own explicit and suggestive parts are untouched; without a closer look, or with MobileNet, the add-on counts as before (Windows 0.1.0-beta.11). One thing stands in for a closer look: when a look overrules an add-on flag, that verdict holds at that spot of the screen for 30 s, during which the add-on asks for no further look there and photos there without a verdict of their own count the add-on 0, so a video Freepik keeps overruling costs about two looks a minute and isn't reported in between. Before, a test expected swimwear at concerning beside a closer look that said 98% neutral; the same rule as iOS, from field testing, where the add-on flagged two images Freepik had called neutral at 1.00. iOS reads the same field on screen share and `safari.neutralOverrules` in Safari |
| `stage2.neutralOverrulesFrom` | 0 to 1 (0.95) | Freepik's P(neutral) from which `stage2.neutralOverrules` applies (Windows 0.1.0-beta.11). Measured on Freepik in field testing: 96% of its looks at real browsing were neutral at 0.95 or more. iOS reads the same field on screen share and `safari.neutralOverrulesFrom` in Safari |
| `stage2.explicitMarqoFloor` | 0 to 1 (0.15; 0 turns it off) | The closer look's explicit part counts only when Marqo on the same region reaches this (Windows 0.1.0-beta.13). The skin cue (`stage2.skinGate`) sends Freepik regions whatever Marqo says, and there Freepik alone decided. Its suggestive part (P(low)) and its neutral are untouched. iOS reads the same field for screen share |
| `ocr.intervalSeconds`, `ocr.afterTitleSeconds` | 5 to 300 (30), 0 to 120 (10) | How often on-screen text is read; how soon a new window title brings a read forward |
| `windowCheckSeconds` | 0 to 300 (30; 0 never) | With no photo on screen, how often the foreground window is scored |
| `urgentNeedsTwoCaptures`, `reviewNeedsTwoCaptures` | true / false (true, true) | A report needs two captures, as on iOS: a lone flagged scan isn't reported at any level (beta.11; before, a lone urgent one went in for review); two flagged scans within about 13.5 s report as scored. A held scan is looked at again 3 s later (1.5 s from beta.7 to beta.10) |
| `nextCaptureConfirms` | true / false (true) | Only the next look confirms a held scan: a scan that looked and scored under review level drops the hold (beta.14, as iOS 1.7.11). A scan that lost the capture or still has a closer look queued doesn't count as clean |
| `stage1.soulairVision` | true / false (true) | Whether the soulair-vision add-on counts: the Windows Marqo model's swimwear, underwear and revealing outputs, on Medium and High (revealing on High only). Only a Marqo model trained with the add-on has them (`win-marqo`, `marqo-soulair-384`; the app repo's `windows/scripts/train-suggestive`). false switches it off without a build. `stage1.suggestiveHead`, its earlier name, still reads |
| `levels.medium\|high.soulairVisionDigest`, `.soulairVisionUrgent` | 0 to 1, digest < urgent (0.60, 0.80) | The soulair-vision add-on's own cut-offs on that level (never on Low). Its scale isn't Freepik's, so it doesn't use the suggestive pair. Picked on the blind eval (the app repo's `eval_summary --vision-cuts`) |
| `levels.high.soulairVisionRevealingDigest`, `.soulairVisionRevealingUrgent` | 0 to 1, digest < urgent (0.75, 0.90) | The add-on's revealing output's own cut-offs, on High only (Medium and Low never count it). Raised from the shared 0.60 / 0.80 on Nov 5 after a 0.66 revealing on a neutral image reported at 55%. iOS reads the same fields (next build after 1.6.6) |

**Windows models.** The Windows client runs ONNX models from manifest slots `win-marqo`, `win-freepik` and, when chosen as the closer look, `win-mobilenet` (plain `.onnx` files, not packed bundles; key `<name>-<version>.onnx`, `version` the first 10 hex of the file's SHA-256; MobileNet is built by the app repo's `windows/scripts/export-mobilenet-onnx.py`). It asks on its first sync after a start (on a new install, right after sign-in) and daily, skips the download on a metered connection, checks size and SHA-256, and falls back to the installer's copies until a download is in. To update one: build it with the app repo's `windows/scripts/export-models.py`, upload it to `soulair-models/models/<key>`, read it back, then point the slot in `models/manifest.json` at it.

**Adding a stage 2 model without an app build:**
1. Convert it to Core ML with an image input (Vision scales the crop to the model's size, squashed, not cropped) and a classifier output whose labels you know. Pack it with the app repo's `scripts/pack-model.py <package> <Name> <version> <bundle>`.
2. Upload the bundle to `soulair-models/models/<Name>-<version>.soulairmodel` and add a slot to `models/manifest.json`: `"<slot>": {name, version, key, sha256, bytes}` (the packer prints them).
3. Add an entry to `models` in `config/tuning.json`: `{"id": "<id>", "name": "<Name>", "slot": "<slot>", "title": "<Picker title>", "classes": {"<label>": "neutral|low|medium|high", …}}`. Apps show it in Developer → Stage 2 model on their next sync; `stage2.model: "<id>"` makes it the default, and apps download it on their next launch.

Ids are lowercase letters, digits and dashes (up to 24); names letters and digits (up to 40). An entry missing `id`, `name`, `slot` or a valid `classes` map is ignored. If `stage2.model` names a model that isn't there, apps use Freepik.

A user's level is still the preset pair stored in their settings (Low 0.75/0.95, Medium 0.60/0.90, High 0.45/0.80); `levels` changes what that level scores at, not which level they're on. A setting changed in an app's Developer page wins over the file on that device until **Reset tuning**.

## License

Apache License 2.0 ([LICENSE](LICENSE), [NOTICE](NOTICE)). The Sunshine name and icon are not covered by the license;
see [TRADEMARKS.md](TRADEMARKS.md). Security reports: [SECURITY.md](SECURITY.md). The apps are in
[sunshine-app](https://github.com/Grafted-Software/sunshine-app).
