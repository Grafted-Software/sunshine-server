import { z } from "zod";

/** Device → server sync body. `bun run contract` writes contract/sync.schema.json from this. */
export const SyncBody = z.object({
  heartbeat: z
    .object({
      at: z.iso.datetime(),
      sharing: z.boolean(),
      os: z.string().max(40),
      app_version: z.string().max(20),
    })
    .optional(),
  safari_seen_at: z.iso.datetime().optional(),
  events: z
    .array(
      z.object({
        id: z.uuid(),
        at: z.iso.datetime(),
        source: z.string().min(1).max(253),
        category: z.enum(["sexual", "test"]),
        score: z.number().min(0).max(1),
        tier: z.enum(["digest", "urgent"]),
        channel: z.enum(["screen", "safari"]).optional(),
        // What decided the alert, for the reports (Nov 3). Labels only, never content. Each is optional and an
        // unknown or malformed value is dropped, not rejected, so a newer app never loses an event to validation.
        trigger: z.enum(["explicit", "suggestive", "nudity_check", "keyword", "test"]).optional().catch(undefined),
        /** The kind of suggestive content, or the word from Sunshine's own keyword lists that matched. */
        detail: z.string().max(32).regex(/^[a-z0-9 *_-]+$/).optional().catch(undefined),
        // search: a listed word typed in a search (iOS 1.7.7 and Windows beta.12; an older server drops it).
        found: z.enum(["image", "video", "page_text", "address", "search", "screen", "screen_text", "window_title"]).optional().catch(undefined),
        /** 1: seen once. 2: confirmed on a second look or capture a few seconds later. */
        looks: z.number().int().min(1).max(2).optional().catch(undefined),
        /** Images: whether two independent models agreed, or one model decided. */
        agreement: z.enum(["two_models", "one_model"]).optional().catch(undefined),
        /** Sunshine Shield covered every screen and muted audio for it (Windows 0.3.4): reported at digest level. */
        shielded: z.boolean().optional().catch(undefined),
      }),
    )
    .max(500),
});
export type SyncEvent = z.infer<typeof SyncBody>["events"][number];
