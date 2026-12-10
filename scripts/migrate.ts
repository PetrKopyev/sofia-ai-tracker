import { load } from "jsr:@std/dotenv@0.225";

const root = new URL("..", import.meta.url).pathname;
await load({ envPath: `${root}.env`, export: true });

const ref = Deno.env.get("SUPABASE_PROJECT_REF");
const token = Deno.env.get("SUPABASE_ACCESS_TOKEN");

async function query<T = Record<string, unknown>>(sql: string): Promise<T[]> {
  const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/database/query`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query: sql }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status}: ${text}`);
  return JSON.parse(text);
}

await query(
  "create table if not exists public.schema_migrations (name text primary key, applied_at timestamptz default now())",
);
const applied = new Set((await query<{ name: string }>("select name from public.schema_migrations")).map((r) => r.name));

const dir = `${root}supabase/migrations`;
const files = [...Deno.readDirSync(dir)]
  .filter((e) => e.isFile && e.name.endsWith(".sql"))
  .map((e) => e.name)
  .sort();

const pending = files.filter((f) => !applied.has(f));
for (const name of pending) {
  const sql = await Deno.readTextFile(`${dir}/${name}`);
  await query(`begin;\n${sql}\n;insert into public.schema_migrations(name) values ('${name.replaceAll("'", "''")}');\ncommit;`);
  console.log(`применено: ${name}`);
}
if (pending.length === 0) console.log("новых миграций нет");
