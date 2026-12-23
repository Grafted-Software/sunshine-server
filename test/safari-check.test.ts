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

test("GET /safari-check?v=2 says what Sunshine's extension answers", async () => {
  const { app } = setup();
  const r = await app.request("/safari-check?v=2");
  expect(r.status).toBe(200);
  expect(r.headers.get("cache-control")).toBe("no-store");
  expect(r.headers.get("content-security-policy")).toContain("default-src 'none'");
  const h = await r.text();
  // The contract with the apps: the extension's two answers and the way back.
  for (const s of [`html[data-sunshine="on"]`, `html[data-sunshine="private-off"]`, `href="sunshine://safari-check"`]) expect(h).toContain(s);
  for (const s of ["Checking Safari…", "Safari is monitored", "Allow in Private Browsing is still off.", "Sunshine can’t see this page"]) expect(h).toContain(s);
  for (const s of ["<script", "Open a private"]) expect(h).not.toContain(s);
  expect(await (await app.request("/safari-check?on=mac&v=2")).text()).toBe(h);
});

test("GET /safari-check?on=mac gives the Mac's steps", async () => {
  const h = await (await setup().app.request("/safari-check?on=mac")).text();
  for (const s of ["<h1>Safari setup</h1>", `<p class="lead">Open a private window next</p>`, "<li>Press Shift-Command-N</li>"])
    expect(h).toContain(s);
  expect(h).not.toContain("Tap the tabs button");
});
