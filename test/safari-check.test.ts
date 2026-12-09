import { expect, test } from "bun:test";
import { setup } from "./helpers";

test("GET /safari-check is public, no-store, and has the extension contract", async () => {
  const r = await setup().app.request("/safari-check");
  expect(r.status).toBe(200);
  expect(r.headers.get("content-type")).toContain("text/html");
  expect(r.headers.get("cache-control")).toBe("no-store");
  expect(r.headers.get("content-security-policy")).toContain("default-src 'none'");
  const h = await r.text();
  for (const s of ["<h1>Safari setup</h1>", `<p class="lead">Open a private tab next</p>`, "<li>Tap Private, then load any page</li>"])
    expect(h).toContain(s);
  expect(h).not.toContain("<script");
});

test("GET /safari-check?on=mac gives the Mac's steps", async () => {
  const h = await (await setup().app.request("/safari-check?on=mac")).text();
  for (const s of ["<h1>Safari setup</h1>", `<p class="lead">Open a private window next</p>`, "<li>Press Shift-Command-N</li>"])
    expect(h).toContain(s);
  expect(h).not.toContain("Tap the tabs button");
});
