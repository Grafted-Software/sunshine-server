import { expect, test } from "bun:test";
import type { CaptureStore } from "../src/captures";
import { registered, setup } from "./helpers";

const JPEG = btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4));

const store = () => {
  const put: { key: string; bytes: number; type: string }[] = [];
  const captures: CaptureStore = { put: async (key, data, type) => { put.push({ key, bytes: data.length, type }); } };
  return { put, captures };
};

const capture = { platform: "ios", channel: "screen", image: JPEG, meta: { score: 0.82, summary: "sexual=0.82 mq=0.61" } };

test("a developer's flagged capture is stored as a JPEG with its scores beside it", async () => {
  const s = store();
  const t = setup({ developerEmails: ["alex@example.com"], captures: s.captures });
  const token = await registered(t);
  const r = await t.call("POST", "/v1/dev/captures", capture, token);
  expect(r.status).toBe(201);
  expect(s.put.map((p) => p.key)).toEqual([
    expect.stringMatching(/^flagged\/2026-10-20\/120000-ios-screen-[0-9a-f]{8}\.jpg$/),
    expect.stringMatching(/^flagged\/2026-10-20\/120000-ios-screen-[0-9a-f]{8}\.json$/),
  ]);
  expect(s.put.map((p) => p.type)).toEqual(["image/jpeg", "application/json"]);
  expect(s.put[0]!.bytes).toBe(8);
});

test("any other account is refused, so its screenshots never leave the device", async () => {
  const s = store();
  const t = setup({ developerEmails: ["alex@example.com"], captures: s.captures });
  await registered(t);
  const other = await registered(t, "pat");
  expect((await t.call("POST", "/v1/dev/captures", capture, other)).status).toBe(403);
  expect(s.put).toEqual([]);
});

test("without a store the route says so, and a non-JPEG is invalid", async () => {
  const t = setup({ developerEmails: ["alex@example.com"] });
  const token = await registered(t);
  expect((await t.call("POST", "/v1/dev/captures", capture, token)).status).toBe(404);
  const s = store();
  const t2 = setup({ developerEmails: ["alex@example.com"], captures: s.captures });
  const token2 = await registered(t2);
  expect((await t2.call("POST", "/v1/dev/captures", { ...capture, image: btoa("<svg/>") }, token2)).status).toBe(400);
  expect((await t2.call("POST", "/v1/dev/captures", { ...capture, platform: "linux" }, token2)).status).toBe(400);
  expect(s.put).toEqual([]);
});

test("a capture may be up to about 1.5 MB, while other routes keep their 1 MB limit", async () => {
  const s = store();
  const t = setup({ developerEmails: ["alex@example.com"], captures: s.captures });
  const token = await registered(t);
  const big = btoa(String.fromCharCode(0xff, 0xd8, 0xff) + "x".repeat(1_400_000));
  expect((await t.call("POST", "/v1/dev/captures", { ...capture, image: big }, token)).status).toBe(201);
  expect((await t.call("PUT", "/v1/settings", { name: "x".repeat(1_200_000) }, token)).status).toBe(413);
});

test("a stored capture's scores can't overwrite who sent it", async () => {
  const written: Record<string, string> = {};
  const t = setup({
    developerEmails: ["alex@example.com"],
    captures: { put: async (key, data) => { written[key] = new TextDecoder().decode(data); } },
  });
  const token = await registered(t);
  await t.call("POST", "/v1/dev/captures", { ...capture, meta: { device_id: "someone-else", score: 0.9 } }, token);
  const json = JSON.parse(Object.entries(written).find(([k]) => k.endsWith(".json"))![1]);
  expect(json.device_id).not.toBe("someone-else");
  expect(json.score).toBe(0.9);
});
