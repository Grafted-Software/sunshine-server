import { z } from "zod";
import { SyncBody } from "../src/contract";

await Bun.write(new URL("../contract/sync.schema.json", import.meta.url), JSON.stringify(z.toJSONSchema(SyncBody), null, 2) + "\n");
