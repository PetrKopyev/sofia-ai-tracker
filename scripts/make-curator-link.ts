import { load } from "jsr:@std/dotenv@0.225";
import { encodeBase64Url } from "jsr:@std/encoding@1/base64url";

const root = new URL("..", import.meta.url).pathname;
await load({ envPath: `${root}.env`, export: true });

const label = Deno.args[0] ?? "куратор";
const token = encodeBase64Url(crypto.getRandomValues(new Uint8Array(32)));
const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)))]
  .map((b) => b.toString(16).padStart(2, "0"))
  .join("");
const sql = `insert into public.curator_tokens(token_hash, label, expires_at) values ('${hash}', '${
  label.replaceAll("'", "''")
}', now() + interval '30 days')`;

const res = await fetch(
  `https://api.supabase.com/v1/projects/${Deno.env.get("SUPABASE_PROJECT_REF")}/database/query`,
  {
    method: "POST",
    headers: { Authorization: `Bearer ${Deno.env.get("SUPABASE_ACCESS_TOKEN")}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query: sql }),
  },
);
if (!res.ok) throw new Error(`${res.status}: ${await res.text()}`);

console.log(`Ссылка куратора (действует 30 дней, «${label}»):`);
console.log(`https://petrkopyev.github.io/sofia-ai-tracker/curator/#t=${token}`);
console.log(`Локально: http://localhost:8787/curator/#t=${token}`);
