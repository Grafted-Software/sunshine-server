import type { Hono } from "hono";
import type { Deps } from "./deps";
import type { Env } from "./http";

/**
 * The website's two dynamic links (the pages themselves are static files in `site/`, served by the Worker's assets
 * before any route here runs; a self-hosted server has no website).
 * GET /donate: to the payment provider's page, so the provider can change without touching the site.
 * GET /download/windows: the Windows installer from R2 (`downloads/SunshineSetup.exe`); without one, the support page.
 * GET /download/mac (Dec 7): the notarized Mac disk image from R2 (`downloads/Sunshine.dmg`, made by Codemagic's
 * `mac-release`); without one, the support page.
 * GET /download/android (Dec 13): the beta APK from R2 (`downloads/Sunshine.apk`, signed with the beta key); without
 * one, the support page's Android section.
 * GET /updates/<file> (Dec 14): what the Mac and Windows apps' updaters fetch, from R2 `downloads/updates/<file>`:
 * the Mac appcast (`appcast.xml`, for Sparkle), the Windows manifest (`windows.json`) and the versioned installers
 * they name (`Sunshine-<version>.dmg`, `SunshineSetup-<version>.exe`). Both are signed with the update key, so the
 * apps check them and this route only serves files. A plain public GET: no token, no device id, nothing logged.
 */
export const WINDOWS_INSTALLER = "SunshineSetup.exe";
export const MAC_DMG = "Sunshine.dmg";
export const ANDROID_APK = "Sunshine.apk";

/** The only names /updates/ serves, each with its type and how long a cache may keep it. */
const UPDATE_FILES: [RegExp, string, string][] = [
  [/^appcast\.xml$/, "application/xml; charset=utf-8", "public, max-age=300"],
  [/^windows\.json$/, "application/json; charset=utf-8", "public, max-age=300"],
  [/^Sunshine-[0-9A-Za-z.-]{1,40}\.dmg$/, "application/x-apple-diskimage", "public, max-age=31536000, immutable"],
  [/^SunshineSetup-[0-9A-Za-z.-]{1,40}\.exe$/, "application/vnd.microsoft.portable-executable", "public, max-age=31536000, immutable"],
];

const SOON =
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
  `<title>Donate · Sunshine</title><link rel="stylesheet" href="/styles.css"><body class="plain"><main class="narrow">` +
  `<p><a class="wordmark-link" href="/">sunshine</a></p><h1>Online giving opens soon</h1>` +
  `<p>To support Sunshine before then, email <a href="mailto:team@freesunshine.app">team@freesunshine.app</a>.</p>` +
  `</main>`;

export function siteRoutes(app: Hono<Env>, deps: Deps) {
  app.get("/donate", (c) => {
    c.header("Cache-Control", "no-store");
    return deps.donateUrl ? c.redirect(deps.donateUrl, 302) : c.html(SOON);
  });

  const download = (path: string, name: string, type: string, fallback: string) =>
    app.get(path, async (c) => {
      const file = await deps.models?.download?.(name);
      if (!file) return c.redirect(fallback, 302);
      return c.body(file.body, 200, {
        "Content-Type": type,
        "Content-Length": String(file.size),
        "Content-Disposition": `attachment; filename="${name}"`,
        "Cache-Control": "public, max-age=300",
      });
    });
  download("/download/windows", WINDOWS_INSTALLER, "application/vnd.microsoft.portable-executable", "/support#windows");
  download("/download/mac", MAC_DMG, "application/x-apple-diskimage", "/support");
  download("/download/android", ANDROID_APK, "application/vnd.android.package-archive", "/support#android");

  app.get("/updates/:file", async (c) => {
    const name = c.req.param("file");
    const rule = UPDATE_FILES.find(([pattern]) => pattern.test(name));
    if (!rule || name.includes("..")) return c.json({ error: "not_found" }, 404);
    const file = await deps.models?.download?.(`updates/${name}`);
    if (!file) return c.json({ error: "not_found" }, 404);
    return c.body(file.body, 200, { "Content-Type": rule[1], "Content-Length": String(file.size), "Cache-Control": rule[2] });
  });
}
