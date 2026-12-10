import { db, upsertReports } from "../supabase/functions/_shared/db.ts";
import { REPORTS } from "../supabase/functions/_shared/reports_data.ts";
import { loadServiceEnv } from "./env.ts";

await loadServiceEnv();
await upsertReports(db(), REPORTS);
console.log(`отчёты в базе: ${REPORTS.length}`);
