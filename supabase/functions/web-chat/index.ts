import { handleUserMessage, startPerson } from "../_shared/core.ts";
import { db, must } from "../_shared/db.ts";
import { REPORTS } from "../_shared/reports_data.ts";
import type { Message, Person } from "../_shared/types.ts";

const PAGES_ORIGIN = Deno.env.get("PAGES_ORIGIN") ?? "https://petrkopyev.github.io";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TEXT = 1000;
const WINDOW_MS = 10 * 60 * 1000;
const MESSAGE_LIMIT = 20;
const START_LIMIT = 30;
const HISTORY = 50;

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function corsHeaders(origin: string | null): Record<string, string> {
  if (!origin || !(origin === PAGES_ORIGIN || /^http:\/\/localhost(:\d+)?$/.test(origin))) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
}

async function hit(key: string, limit: number) {
  const sb = db();
  const windowStart = new Date(Math.floor(Date.now() / WINDOW_MS) * WINDOW_MS).toISOString();
  const row = must(
    await sb.from("web_rate").select("count").eq("session", key).eq("window_start", windowStart).maybeSingle(),
  ) as { count: number } | null;
  if ((row?.count ?? 0) >= limit) throw new HttpError(429, "Слишком много сообщений. Попробуйте через несколько минут.");
  must(await sb.from("web_rate").upsert({ session: key, window_start: windowStart, count: (row?.count ?? 0) + 1 }));
}

async function personBySession(session: unknown): Promise<Person> {
  if (typeof session !== "string" || !UUID_RE.test(session)) throw new HttpError(400, "Неверная сессия");
  const person = must(await db().from("people").select().eq("web_session", session).maybeSingle()) as Person | null;
  if (!person) throw new HttpError(404, "Сессия не найдена");
  return person;
}

const personas = () =>
  REPORTS.map((r) => ({ id: r.id, name: r.person.name, age: r.person.age, city: r.person.city, situation: r.person.situation }));

async function start(body: { persona?: unknown } | null) {
  const persona = REPORTS.find((r) => r.id === body?.persona);
  if (!persona) throw new HttpError(400, "Неизвестный человек");
  await hit("global-start", START_LIMIT);
  const session = crypto.randomUUID();
  const { replies } = await startPerson("web", persona.id, { web_session: session });
  return { session, replies };
}

async function message(body: { session?: unknown; text?: unknown } | null) {
  const person = await personBySession(body?.session);
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if (!text || text.length > MAX_TEXT) throw new HttpError(400, `Сообщение должно быть от 1 до ${MAX_TEXT} знаков`);
  await hit(person.web_session!, MESSAGE_LIMIT);
  return await handleUserMessage(person.id, text, "web");
}

async function history(session: string | null) {
  const person = await personBySession(session);
  const rows = must(
    await db().from("messages").select("role, text, created_at").eq("person_id", person.id).neq("role", "system")
      .order("id", { ascending: false }).limit(HISTORY),
  ) as Pick<Message, "role" | "text" | "created_at">[];
  return { messages: rows.reverse() };
}

async function route(req: Request, url: URL, path: string) {
  const body = req.method === "POST" ? await req.json().catch(() => null) : null;
  if (req.method === "GET" && path === "/personas") return { personas: personas() };
  if (req.method === "POST" && path === "/start") return await start(body);
  if (req.method === "POST" && path === "/message") return await message(body);
  if (req.method === "GET" && path === "/history") return await history(url.searchParams.get("session"));
  throw new HttpError(404, "Нет такого адреса");
}

Deno.serve(async (req) => {
  const cors = corsHeaders(req.headers.get("origin"));
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...cors, "content-type": "application/json; charset=utf-8" },
    });
  try {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^.*?\/web-chat/, "") || "/";
    return json(200, await route(req, url, path));
  } catch (e) {
    if (e instanceof HttpError) return json(e.status, { error: e.message });
    console.error(e);
    return json(500, { error: "Внутренняя ошибка" });
  }
});
