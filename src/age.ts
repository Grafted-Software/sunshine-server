import type { Hono } from "hono";
import { z } from "zod";
import type { Deps } from "./deps";
import { body, type Env } from "./http";
import { getUser, toSettings } from "./users";

/** The website's terms say the same (site/terms.html). Clients turn anyone younger away before sign-in. */
export const MIN_AGE = 13;

/** Closed to 13 to 17 until checked against local law: the EU, the rest of the EEA and the UK (GDPR, Children's Code). */
const NO_TEENS = new Set((
  "AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE " +
  "IS LI NO GB").split(" "));

const teensAllowed = (country: string | undefined) => !country || !NO_TEENS.has(country.toUpperCase());

const Put = z.object({ group: z.enum(["adult", "teen"]) });

/** Public: what the age question needs before there is an account, so nothing is collected from someone turned away. */
export function ageRulesRoute(app: Hono<Env>, deps: Deps) {
  app.get("/v1/age-rules", (c) => {
    c.header("Cache-Control", "no-store");
    return c.json({ min_age: MIN_AGE, teens: teensAllowed(deps.country?.(c)) });
  });
}

/**
 * PUT /v1/age {group}: the answer, sent once signed in. A teen account never becomes an adult one here (another device,
 * or signing in again, could undo the parent's confirmation); support changes it at 18. There is no "under 13" to send.
 */
export function ageRoutes(app: Hono<Env>, deps: Deps) {
  app.put("/v1/age", async (c) => {
    const b = await body(c, Put);
    if (!b) return c.json({ error: "invalid" }, 400);
    const id = c.get("device").user_id;
    if (b.group === "adult")
      await deps.db.run("UPDATE users SET age_group = 'adult' WHERE id = ? AND age_group IS NULL", [id]);
    else if (teensAllowed(deps.country?.(c)))
      await deps.db.run("UPDATE users SET age_group = 'teen' WHERE id = ?", [id]);
    else
      await deps.db.run("UPDATE users SET age_group = 'teen_region' WHERE id = ? AND age_group IS NOT 'teen'", [id]);
    return c.json(toSettings(await getUser(deps, id), deps.now(), deps));
  });
}
