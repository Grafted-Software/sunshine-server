import { expect, test } from "bun:test";
import { isDue, localParts } from "../src/digest";

const u = { tz: "America/Chicago", digest_freq: "daily" as const, digest_hour: 21 };

test("localParts uses the user's time zone", () => {
  expect(localParts(new Date("2026-10-21T02:30:00Z"), "America/Chicago")).toEqual({ date: "2026-10-20", hour: 21 });
});

test("daily: due at or after the hour, once per local day", () => {
  expect(isDue(u, null, new Date("2026-10-21T01:59:00Z"))).toBe(false); // 20:59 local
  expect(isDue(u, null, new Date("2026-10-21T02:00:00Z"))).toBe(true); // 21:00 local
  expect(isDue(u, "2026-10-21T02:00:00Z", new Date("2026-10-21T04:00:00Z"))).toBe(false); // same local day
  expect(isDue(u, "2026-10-21T02:00:00Z", new Date("2026-10-22T02:00:00Z"))).toBe(true);
});

test("weekly: due 7 local days after the last one", () => {
  const w = { ...u, digest_freq: "weekly" as const };
  expect(isDue(w, "2026-10-21T02:00:00Z", new Date("2026-10-27T02:00:00Z"))).toBe(false);
  expect(isDue(w, "2026-10-21T02:00:00Z", new Date("2026-10-28T02:00:00Z"))).toBe(true);
});
