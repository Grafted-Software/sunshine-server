import { expect, test } from "bun:test";
import { setup } from "./helpers";
import type { ModelStore } from "../src/models";

const store = (installer: string | null): ModelStore => ({
  manifests: async () => ({}),
  open: async () => null,
  download: async (file) =>
    installer !== null && file === "SunshineSetup.exe"
      ? { body: new Response(installer).body!, size: installer.length }
      : null,
});

test("GET /donate redirects to the donate URL when one is set", async () => {
  const r = await setup({ donateUrl: "https://donate.example/sunshine" }).app.request("/donate");
  expect(r.status).toBe(302);
  expect(r.headers.get("location")).toBe("https://donate.example/sunshine");
});

test("GET /donate without a URL says giving opens soon, with the contact address", async () => {
  const r = await setup().app.request("/donate");
  expect(r.status).toBe(200);
  const h = await r.text();
  expect(h).toContain("Online giving opens soon");
  expect(h).toContain("sunshine@graftedsoftware.com");
});

test("GET /download/windows streams the installer as an attachment", async () => {
  const r = await setup({ models: store("MZ-installer") }).app.request("/download/windows");
  expect(r.status).toBe(200);
  expect(r.headers.get("content-disposition")).toBe('attachment; filename="SunshineSetup.exe"');
  expect(r.headers.get("content-length")).toBe("12");
  expect(await r.text()).toBe("MZ-installer");
});

test("GET /download/windows without an installer goes to the support page", async () => {
  for (const models of [undefined, store(null)]) {
    const r = await setup({ models }).app.request("/download/windows");
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe("/support#windows");
  }
});

test("GET /download/mac streams the disk image, or goes to the support page without one", async () => {
  const dmg: ModelStore = { manifests: async () => ({}), open: async () => null, download: async (f) => (f === "Sunshine.dmg" ? { body: new Response("dmg").body!, size: 3 } : null) };
  const r = await setup({ models: dmg }).app.request("/download/mac");
  expect(r.status).toBe(200);
  expect(r.headers.get("content-type")).toBe("application/x-apple-diskimage");
  expect(r.headers.get("content-disposition")).toBe('attachment; filename="Sunshine.dmg"');
  expect(await r.text()).toBe("dmg");
  const none = await setup({ models: store("MZ") }).app.request("/download/mac");
  expect(none.status).toBe(302);
  expect(none.headers.get("location")).toBe("/support");
});

test("GET /download/android streams the APK, or goes to the support page's Android section without one", async () => {
  const apk: ModelStore = { manifests: async () => ({}), open: async () => null, download: async (f) => (f === "Sunshine.apk" ? { body: new Response("apk").body!, size: 3 } : null) };
  const r = await setup({ models: apk }).app.request("/download/android");
  expect(r.status).toBe(200);
  expect(r.headers.get("content-type")).toBe("application/vnd.android.package-archive");
  expect(r.headers.get("content-disposition")).toBe('attachment; filename="Sunshine.apk"');
  expect(await r.text()).toBe("apk");
  const none = await setup({ models: store("MZ") }).app.request("/download/android");
  expect(none.status).toBe(302);
  expect(none.headers.get("location")).toBe("/support#android");
});
