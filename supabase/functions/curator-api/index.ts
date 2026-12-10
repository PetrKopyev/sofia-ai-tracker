import { corsHeaders, HttpError, UUID_RE } from "../_shared/cors.ts";
import { dayMs, db, getConfig, must, reportById } from "../_shared/db.ts";
import { seedDemo } from "../_shared/seed.ts";
import { sendMessage } from "../_shared/telegram.ts";
import { queuePriority } from "../_shared/risk.ts";
import type { Alert, Goal, Message, Person, RiskFlag, Step, Trace } from "../_shared/types.ts";

const ID_RE = /^\d{1,18}$/;
const MAX_TEXT = 2000;
const RANK: Record<RiskFlag, number> = { none: 0, yellow: 1, red: 2 };

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function authorized(req: Request): Promise<boolean> {
  const m = req.headers.get("authorization")?.match(/^Bearer ([A-Za-z0-9_-]{20,100})$/);
  if (!m) return false;
  const { data } = await db()
    .from("curator_tokens")
    .select("id")
    .eq("token_hash", await sha256Hex(m[1]))
    .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`)
    .maybeSingle();
  return !!data;
}

async function queue() {
  const sb = db();
  const [cfg, people, steps, msgs, alerts] = await Promise.all([
    getConfig(sb),
    sb.from("people").select().then((r): Person[] => must(r)),
    sb.from("steps").select("person_id, status").then((r): Pick<Step, "person_id" | "status">[] => must(r)),
    sb.from("messages").select("person_id, text, created_at").eq("role", "user").order("id", { ascending: false })
      .limit(1000).then((r): Pick<Message, "person_id" | "text" | "created_at">[] => must(r)),
    sb.from("curator_alerts").select("person_id, draft").eq("status", "new")
      .then((r): Pick<Alert, "person_id" | "draft">[] => must(r)),
  ]);
  const day = dayMs(cfg);
  const lastMsg = new Map<string, { text: string; at: string }>();
  for (const m of msgs) if (!lastMsg.has(m.person_id)) lastMsg.set(m.person_id, { text: m.text, at: m.created_at });
  return people
    .map((p) => {
      const own = steps.filter((s) => s.person_id === p.id);
      const ownAlerts = alerts.filter((a) => a.person_id === p.id);
      const days = daysTo(p.renewal_at, day);
      return {
        id: p.id,
        name: p.display_name,
        situation: (p.report_id && reportById(p.report_id)?.person.situation) || "",
        channel: p.channel,
        is_demo: p.is_demo_seed,
        tg_name: p.tg_name,
        risk_flag: p.risk_flag,
        score: p.risk_score,
        reasons: p.risk_reasons,
        positives: p.risk_positives,
        days_to_renewal: days,
        priority: Math.round(queuePriority(p.risk_score, days) * 10) / 10,
        progress: { done: own.filter((s) => s.status === "done").length, total: own.length },
        last_user_msg: lastMsg.get(p.id) ?? null,
        new_alerts: ownAlerts.length,
        has_draft: ownAlerts.some((a) => !!a.draft),
      };
    })
    .sort((a, b) =>
      RANK[b.risk_flag] - RANK[a.risk_flag] ||
      (RANK[a.risk_flag] > 0 ? Number(a.is_demo) - Number(b.is_demo) : 0) ||
      b.priority - a.priority || b.score - a.score
    );
}

function daysTo(iso: string, day: number): number {
  return Math.max(0, Math.ceil((Date.parse(iso) - Date.now()) / day));
}

async function person(id: string) {
  const sb = db();
  const p: Person | null = must(await sb.from("people").select().eq("id", id).maybeSingle());
  if (!p) throw new HttpError(404, "Человек не найден");
  const [cfg, goals, steps, messages, traces, alerts] = await Promise.all([
    getConfig(sb),
    sb.from("goals").select().eq("person_id", id).order("created_at").then((r): Goal[] => must(r)),
    sb.from("steps").select().eq("person_id", id).order("plan_step_id").then((r): Step[] => must(r)),
    sb.from("messages").select("id, role, text, channel, created_at").eq("person_id", id)
      .order("id", { ascending: false }).limit(50).then((r): Omit<Message, "person_id">[] => must(r)),
    sb.from("agent_traces").select("id, kind, tool, args, validation, reason, created_at").eq("person_id", id)
      .order("id", { ascending: false }).limit(50).then((r): Omit<Trace, "person_id" | "message_id" | "result">[] =>
        must(r)
      ),
    sb.from("curator_alerts").select().eq("person_id", id).order("priority", { ascending: false })
      .order("created_at", { ascending: false }).limit(20)
      .then((r): Alert[] => must(r)),
  ]);
  const r = p.report_id ? reportById(p.report_id) : undefined;
  const { web_session: _, tg_chat_id: __, ...rest } = p;
  return {
    person: {
      ...rest,
      is_demo: p.is_demo_seed,
      tg_name: p.tg_name,
      positives: p.risk_positives,
      days_to_renewal: daysTo(p.renewal_at, dayMs(cfg)),
    },
    report: r && {
      tariff: r.person.tariff,
      age: r.person.age,
      city: r.person.city,
      situation: r.person.situation,
      strengths: r.strengths,
      careerProfile: r.careerProfile.map((c) => c.title),
    },
    goals,
    steps,
    messages: messages.reverse(),
    traces,
    alerts,
  };
}

async function loadNewAlert(id: string) {
  const sb = db();
  const a: (Alert & { people: Pick<Person, "id" | "channel" | "tg_chat_id"> }) | null = must(
    await sb.from("curator_alerts").select("*, people(id, channel, tg_chat_id)").eq("id", id).maybeSingle(),
  );
  if (!a) throw new HttpError(404, "Алерт не найден");
  if (a.status !== "new") throw new HttpError(409, "Алерт уже закрыт");
  return a;
}

async function sendAlert(id: string, body: unknown) {
  const text = typeof (body as { text?: unknown })?.text === "string" ? (body as { text: string }).text.trim() : "";
  if (!text) throw new HttpError(400, "Пустой текст");
  if (text.length > MAX_TEXT) throw new HttpError(400, `Текст длиннее ${MAX_TEXT} знаков`);
  const p = (await loadNewAlert(id)).people;
  const sb = db();
  const now = new Date().toISOString();
  const claimed = must(
    await sb.from("curator_alerts").update({ status: "sent", resolved_at: now }).eq("id", id).eq("status", "new")
      .select("id").maybeSingle(),
  );
  if (!claimed) throw new HttpError(409, "Алерт уже закрыт");
  if (p.channel === "telegram" && p.tg_chat_id) {
    try {
      await sendMessage(p.tg_chat_id, text);
    } catch (e) {
      console.error("curator send", id, e);
      const { error } = await sb.from("curator_alerts").update({ status: "new", resolved_at: null }).eq("id", id)
        .eq("status", "sent");
      if (error) console.error("curator send rollback", id, error.message);
      throw new HttpError(502, "Не удалось отправить сообщение в Telegram");
    }
  }
  must(await sb.from("messages").insert({ person_id: p.id, role: "curator", text, channel: p.channel }));
  must(await sb.from("people").update({ last_bot_msg_at: now }).eq("id", p.id));
  return { ok: true };
}

async function dismissAlert(id: string) {
  await loadNewAlert(id);
  must(
    await db().from("curator_alerts").update({ status: "dismissed", resolved_at: new Date().toISOString() }).eq(
      "id",
      id,
    ),
  );
  return { ok: true };
}

async function tick() {
  must(
    await db().from("people").update({ next_checkin_at: new Date().toISOString() }).eq("is_demo_seed", true)
      .eq("onboarding", "active").not("next_checkin_at", "is", null),
  );
  const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/checkin-tick`, {
    method: "POST",
    headers: { "x-cron-secret": Deno.env.get("CRON_SECRET") ?? "", "content-type": "application/json" },
    body: "{}",
  });
  if (!res.ok) throw new HttpError(502, `checkin-tick ответил ${res.status}`);
  const result: { processed: number; alerts: number; summaries: number } = await res.json();
  return { ok: true, ...result };
}

function checkId(id: string, re: RegExp): string {
  if (!re.test(id)) throw new HttpError(400, "Неверный id");
  return id;
}

async function route(req: Request, path: string) {
  const parts = path.split("/").filter(Boolean);
  const method = req.method;
  if (method === "GET" && path === "/queue") return { people: await queue() };
  if (method === "GET" && parts[0] === "person" && parts.length === 2) return await person(checkId(parts[1], UUID_RE));
  if (method === "POST" && parts[0] === "alerts" && parts.length === 3) {
    const id = checkId(parts[1], ID_RE);
    if (parts[2] === "send") return await sendAlert(id, await req.json().catch(() => null));
    if (parts[2] === "dismiss") return await dismissAlert(id);
  }
  if (method === "POST" && path === "/demo/reset") {
    await seedDemo(db());
    return { ok: true };
  }
  if (method === "POST" && path === "/demo/tick") return await tick();
  throw new HttpError(404, "Нет такого адреса");
}

Deno.serve(async (req) => {
  const cors = corsHeaders(req.headers.get("origin"), "authorization, content-type");
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...cors, "content-type": "application/json; charset=utf-8" },
    });
  try {
    if (!(await authorized(req))) return json(401, { error: "Нужна ссылка куратора" });
    const path = new URL(req.url).pathname.replace(/^.*?\/curator-api/, "") || "/";
    return json(200, await route(req, path));
  } catch (e) {
    if (e instanceof HttpError) return json(e.status, { error: e.message });
    console.error(e);
    return json(500, { error: "Внутренняя ошибка" });
  }
});
