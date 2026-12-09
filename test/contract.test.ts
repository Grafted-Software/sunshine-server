import { expect, test } from "bun:test";
import { z } from "zod";
import { SyncBody } from "../src/contract";
import committed from "../contract/sync.schema.json";

test("contract/sync.schema.json matches SyncBody (run `bun run contract` to regenerate)", () => {
  expect(z.toJSONSchema(SyncBody) as object).toEqual(committed as object);
});

test("schema: heartbeat optional, events carry channel, body has safari_seen_at", () => {
  const s = committed as { required?: string[]; properties: Record<string, any> };
  expect(s.required ?? []).not.toContain("heartbeat");
  expect(s.properties.safari_seen_at.format).toBe("date-time");
  expect(s.properties.events.items.properties.channel.enum).toEqual(["screen", "safari"]);
  expect(s.properties.events.items.required).not.toContain("channel");
});
