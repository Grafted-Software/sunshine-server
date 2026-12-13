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
 */
export const WINDOWS_INSTALLER = "SunshineSetup.exe";
export const MAC_DMG = "Sunshine.dmg";
export const ANDROID_APK = "Sunshine.apk";

const SOON =
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
  `<title>Donate · Sunshine</title><link rel="stylesheet" href="/styles.css"><body class="plain"><main class="narrow">` +
  `<p><a class="wordmark-link" href="/">sunshine</a></p><h1>Online giving opens soon</h1>` +
  `<p>To support Sunshine before then, email <a href="mailto:sunshine@graftedsoftware.com">sunshine@graftedsoftware.com</a>.</p>` +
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
}
