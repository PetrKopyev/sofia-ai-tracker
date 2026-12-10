import { load } from "jsr:@std/dotenv@0.225";

const root = new URL("..", import.meta.url).pathname;

export async function loadServiceEnv(): Promise<void> {
  await load({ envPath: `${root}.env`, export: true });
  const ref = Deno.env.get("SUPABASE_PROJECT_REF")!;
  const res = await fetch(`https://api.supabase.com/v1/projects/${ref}/api-keys?reveal=true`, {
    headers: { Authorization: `Bearer ${Deno.env.get("SUPABASE_ACCESS_TOKEN")}` },
  });
  if (!res.ok) throw new Error(`api-keys: ${res.status}`);
  const keys: { name: string; api_key: string }[] = await res.json();
  Deno.env.set("SUPABASE_URL", `https://${ref}.supabase.co`);
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", keys.find((k) => k.name === "service_role")!.api_key);
}
