import { db } from "../supabase/functions/_shared/db.ts";
import { seedDemo } from "../supabase/functions/_shared/seed.ts";
import { loadServiceEnv } from "./env.ts";

await loadServiceEnv();
await seedDemo(db());
console.log("демо-данные пересозданы");
