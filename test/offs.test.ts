import { expect, test } from "bun:test";
import { deviceLabels, deviceStatus, span, type DeviceRow } from "../src/offs";

const d = (id: string, platform: string, name: string, created_at: string, over: Partial<DeviceRow> = {}): DeviceRow =>
  ({ id, platform, name, sharing: 0, last_sync_at: null, created_at, ...over });

test("devices are named by kind, never by their own name, and numbered oldest first when there are two", () => {
  const labels = deviceLabels([
    d("a", "windows", "Sam's Desktop", "2026-10-02"), d("b", "windows", "Office", "2026-10-01"),
    d("c", "ios", "iPad", "2026-10-01"), d("e", "ios", "Sam's iPhone", "2026-10-01"), d("f", "macos", "Sam's MacBook", "2026-10-01"),
    d("g", "android", "Pixel 9", "2026-10-01"),
  ]);
  expect(Object.fromEntries(labels)).toEqual({ a: "Windows PC 2", b: "Windows PC 1", c: "iPad", e: "iPhone", f: "Mac", g: "Android" });
});

test("span reads as seconds, minutes, then hours and minutes", () => {
  expect([span(40_000), span(59_499), span(60_000), span(59 * 60_000), span(134 * 60_000)]).toEqual(["40 s", "59 s", "1 min", "59 min", "2h 14m"]);
});

test("status: monitoring, off or asleep, not monitoring, signed out, and a phone's last check-in", () => {
  const end = "2026-10-20T21:00:00.000Z";
  const list = deviceStatus([
    d("m", "macos", "x", "1", { sharing: 1, last_sync_at: "2026-10-20T20:50:00.000Z" }),
    d("w", "windows", "x", "2", { sharing: 1, last_sync_at: "2026-10-20T18:00:00.000Z" }),
    d("a", "android", "x", "3", { sharing: 1, last_sync_at: "2026-10-20T20:59:00.000Z" }),
    d("i", "ios", "x", "4", { last_sync_at: "2026-10-20T20:00:00.000Z" }),
    d("w2", "windows", "x", "5", { sharing: 0, last_sync_at: "2026-10-20T20:55:00.000Z" }),
  ], [{ id: "o", device_id: "a", kind: "signed_out", started_at: "2026-10-20T20:00:00.000Z", ended_at: null }], end, "UTC");
  expect(list).toEqual([
    { label: "Android", status: "Signed out since Tue, Oct 20, 8:00 PM" },
    { label: "iPhone", status: "Signed in, last checked in Tue, Oct 20, 8:00 PM" },
    { label: "Mac", status: "Monitoring" },
    { label: "Windows PC 1", status: "Off, asleep or offline, last checked in Tue, Oct 20, 6:00 PM" },
    { label: "Windows PC 2", status: "Not monitoring, last checked in Tue, Oct 20, 8:55 PM" },
  ]);
});
