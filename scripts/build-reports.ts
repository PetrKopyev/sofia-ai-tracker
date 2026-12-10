const root = new URL("..", import.meta.url).pathname;
const dir = `${root}seed/reports`;
const files = [...Deno.readDirSync(dir)]
  .filter((e) => e.isFile && /^r-.+\.json$/.test(e.name))
  .map((e) => e.name)
  .sort();
const reports = files.map((f) => JSON.parse(Deno.readTextFileSync(`${dir}/${f}`)));
const out = `import type { Report } from "./types.ts";

export const REPORTS: Report[] = ${JSON.stringify(reports, null, 2)};
`;
Deno.writeTextFileSync(`${root}supabase/functions/_shared/reports_data.ts`, out);
console.log(`reports_data.ts: ${reports.length} отчётов`);
