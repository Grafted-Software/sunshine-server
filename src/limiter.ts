import type { Limiter } from "./deps";

export type RateLimitBinding = { limit(o: { key: string }): Promise<{ success: boolean }> };

// ponytail: fixed window in one process memory; the Docker build runs a single process.
export function memoryLimiter(limit: number, windowMs = 60_000, now = () => Date.now()): Limiter {
  const hits = new Map<string, { start: number; n: number }>();
  return {
    async limit(key) {
      const t = now();
      const h = hits.get(key);
      if (!h || t - h.start >= windowMs) {
        if (hits.size > 10_000) {
          for (const [k, v] of hits) if (t - v.start >= windowMs) hits.delete(k);
          if (hits.size > 10_000) hits.clear();
        }
        hits.set(key, { start: t, n: 1 });
        return true;
      }
      return ++h.n <= limit;
    },
  };
}

export const cfLimiter = (b: RateLimitBinding): Limiter => ({ limit: async (key) => (await b.limit({ key })).success });
