import { corsHeaders, HttpError, UUID_RE } from "../_shared/cors.ts";
import { handleUserMessage, startPerson } from "../_shared/core.ts";
import { db, must, rateHit, windowStart } from "../_shared/db.ts";
import { REPORTS } from "../_shared/reports_data.ts";
import type { Message, Person } from "../_shared/types.ts";

const MAX_TEXT = 1000;
const WINDOW_MS = 10 * 60 * 1000;
const MESSAGE_LIMIT = 20;
const IP_MESSAGE_LIMIT = 40;
const IP_START_LIMIT = 5;
const START_LIMIT = 60;
const HISTORY = 50;

async function hit(key: string, limit: number) {
  const count = await rateHit(db(), key, windowStart(new Date(), WINDOW_MS));
  if (count > limit) throw new HttpError(429, "Слишком много сообщений. Попробуйте через несколько минут.");
}

const clientIp = (req: Request) => req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "unknown";

async function personBySession(session: unknown): Promise<Person> {
  if (typeof session !== "string" || !UUID_RE.test(session)) throw new HttpError(400, "Неверная сессия");
  const person = must(await db().from("people").select().eq("web_session", session).maybeSingle()) as Person | null;
  if (!person) throw new HttpError(404, "Сессия не найдена");
  return person;
}

const personas = () =>
  REPORTS.map((r) => ({ id: r.id, name: r.person.name, age: r.person.age, city: r.person.city, situation: r.person.situation }));

async function start(body: { persona?: unknown } | null, ip: string) {
  const persona = REPORTS.find((r) => r.id === body?.persona);
  if (!persona) throw new HttpError(400, "Неизвестный человек");
  await hit(`ip-start:${ip}`, IP_START_LIMIT);
  await hit("global-start", START_LIMIT);
  const session = crypto.randomUUID();
  const { replies } = await startPerson("web", persona.id, { web_session: session });
  return { session, replies };
}

async function message(body: { session?: unknown; text?: unknown } | null, ip: string) {
  const person = await personBySession(body?.session);
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if (!text || text.length > MAX_TEXT) throw new HttpError(400, `Сообщение должно быть от 1 до ${MAX_TEXT} знаков`);
  await hit(`ip-msg:${ip}`, IP_MESSAGE_LIMIT);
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
  if (req.method === "POST" && path === "/start") return await start(body, clientIp(req));
  if (req.method === "POST" && path === "/message") return await message(body, clientIp(req));
  if (req.method === "GET" && path === "/history") return await history(url.searchParams.get("session"));
  throw new HttpError(404, "Нет такого адреса");
}

Deno.serve(async (req) => {
  const cors = corsHeaders(req.headers.get("origin"), "content-type");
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
