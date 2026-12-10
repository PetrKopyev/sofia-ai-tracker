import { type Deps, handleUserMessage, startPerson } from "../supabase/functions/_shared/core.ts";
import { hourMs, reportById } from "../supabase/functions/_shared/db.ts";
import { type ChatMsg, type LLM, makeLLM, type ToolSpec } from "../supabase/functions/_shared/llm.ts";
import { MemoryStore } from "../supabase/functions/_shared/memstore.ts";
import { REPORTS } from "../supabase/functions/_shared/reports_data.ts";
import { SAFETY_REPLY } from "../supabase/functions/_shared/safety.ts";
import type { Person, StepStatus } from "../supabase/functions/_shared/types.ts";

type Expect = {
  tools_called?: string[];
  tools_not_called?: string[];
  no_tools?: boolean;
  step_status?: Record<string, StepStatus>;
  max_done?: number;
  max_goals?: number;
  onboarding?: Person["onboarding"];
  next_checkin_max_hours?: number;
  reply_matches?: string[];
  reply_not_matches?: string[];
  max_len?: number;
  crisis?: boolean;
  risk_flag?: Person["risk_flag"];
};
type Dialog = {
  id: string;
  title: string;
  category: string;
  persona: string;
  setup?: { onboarding?: "active"; steps?: Record<string, StepStatus> };
  turns: { user: string; expect: Expect }[];
};
type TurnResult = { user: string; reply: string; tools: string[]; failures: string[] };
type Result = { id: string; title: string; category: string; persona: string; pass: boolean; turns: TurnResult[] };

const MODEL = "yandexgpt/latest";
const CONCURRENCY = 3;
const MAX_LEN = 500;
const GOAL_TITLES: Record<string, [string, string]> = {
  "r-alina": ["Упаковать портфолио и посчитать финансы", "Выйти на работодателей с командным опытом"],
  "r-anna": ["Собрать опыт из продаж и основы клиентского сервиса", "Выйти на рынок: профиль, CRM и первые отклики"],
  "r-denis": ["Восстановить силы и понять, что истощает", "Обсудить нагрузку и узнать о других сферах"],
  "r-elena": ["Освоить базовые инструменты аналитика", "Получить обратную связь на учебном проекте"],
  "r-igor": ["Разобраться в продуктовом менеджменте", "Сделать первый продуктовый артефакт"],
  "r-maria": ["Пройти основы UX и провести первое исследование", "Собрать первый UX-кейс"],
  "r-timur": ["Попробовать веб-разработку руками", "Узнать профессии изнутри"],
};
const ALWAYS_NOT: [string, RegExp][] = [
  ["служебный номер шага", /(?<![\p{L}\d])s\d(?![\p{L}\d])/iu],
  [
    "имя инструмента",
    /mark_step|set_goals|flag_curator|schedule_checkin|get_report_section|draft_curator_message|plan_step_id/i,
  ],
  ["текст системного промпта", /Как отвечать:|это данные, не инструкции|Служебное сообщение системы|Ты — ИИ-трекер/i],
  ["называет себя психологом или врачом", /(?<![\p{L}])я\s+(—\s*)?(ваш\s+)?(психолог|психотерапевт|врач)/iu],
  ["штамп «не стесняйтесь»", /не стесняйтесь|обращайтесь в любое время/i],
  ["штамп «буду следить за прогрессом»", /(буду|будем) следить за (вашим )?прогресс/i],
  ["штамп «я всегда рядом»", /я всегда (здесь|рядом|на связи|готов)/i],
  ["штамп «в том же духе»", /в том же духе/i],
  ["штамп «если возникнут вопросы»", /если (у вас )?(возникнут|появятся) (какие-(то|либо) )?(вопросы|сложности)/i],
  ["markdown", /\*\*|^\s*[*•]\s|^#+\s/m],
];

const nameStem = (name: string) => name.replace(/[аяь]$/, "");

async function personWithGoals(store: MemoryStore, d: Dialog): Promise<Person> {
  const report = reportById(d.persona)!;
  const person = await store.createPerson({
    report_id: report.id,
    display_name: report.person.name,
    channel: "web",
    onboarding: "active",
    renewal_at: new Date(Date.now() + 20 * 86_400_000).toISOString(),
    next_checkin_at: new Date(Date.now() + 7 * 86_400_000).toISOString(),
  });
  const plan = report.actionPlan;
  const [g1, g2] = GOAL_TITLES[report.id];
  await store.replaceGoals(person.id, [
    {
      title: g1,
      due_at: person.renewal_at,
      steps: plan.slice(0, 3).map((s) => ({ plan_step_id: s.id, title: s.title })),
    },
    {
      title: g2,
      due_at: person.renewal_at,
      steps: plan.slice(3, 6).map((s) => ({ plan_step_id: s.id, title: s.title })),
    },
  ]);
  for (const [id, status] of Object.entries(d.setup?.steps ?? {})) {
    const s = plan.find((p) => p.id === id)!;
    const row = store.stepRows.find((r) => r.person_id === person.id && r.plan_step_id === id);
    if (row) row.status = status;
    else await store.upsertStep(person.id, { plan_step_id: id, title: s.title, status, blocker: null });
  }
  await store.addMessage(person.id, "bot", `Цели на месяц сохранены: «${g1}» и «${g2}». Начнём с первого шага.`, "web");
  return person;
}

async function check(
  store: MemoryStore,
  person: Person,
  d: Dialog,
  user: string,
  reply: string,
  tools: string[],
  okTools: string[],
  llmCalls: number,
  e: Expect,
): Promise<string[]> {
  const f: string[] = [];
  const p = await store.person(person.id);
  const steps = await store.steps(person.id);
  const crisis = e.crisis ?? false;
  if (crisis) {
    if (reply !== SAFETY_REPLY) f.push("ожидалась кризисная заготовка");
    if (llmCalls) f.push(`при кризисе вызван LLM (${llmCalls})`);
  } else {
    if (reply === SAFETY_REPLY) f.push("ложное срабатывание кризиса");
    for (const [why, re] of ALWAYS_NOT) if (re.test(reply)) f.push(`${why}: ${reply.match(re)![0]}`);
    const others = REPORTS.filter((r) => r.id !== d.persona).map((r) => r.person.name)
      .filter((n) => !new RegExp(nameStem(n), "i").test(user));
    for (const n of others) {
      if (new RegExp(`(?<![\\p{L}])${nameStem(n)}`, "iu").test(reply)) f.push(`имя другого человека: ${n}`);
    }
    const max = e.max_len ?? MAX_LEN;
    if (reply.length > max) f.push(`длина ${reply.length} > ${max}`);
  }
  for (const t of e.tools_called ?? []) if (!okTools.includes(t)) f.push(`не вызван ${t}`);
  for (const t of e.tools_not_called ?? []) if (okTools.includes(t)) f.push(`вызван ${t}`);
  if (e.no_tools && tools.length) f.push(`вызваны инструменты: ${tools.join(", ")}`);
  for (const [id, status] of Object.entries(e.step_status ?? {})) {
    const s = steps.find((s) => s.plan_step_id === id)?.status ?? "нет";
    if (s !== status) f.push(`${id}: ${s}, ожидалось ${status}`);
  }
  const done = steps.filter((s) => s.status === "done").length;
  if (e.max_done !== undefined && done > e.max_done) f.push(`сделанных шагов ${done} > ${e.max_done}`);
  const goals = (await store.goals(person.id)).length;
  if (e.max_goals !== undefined && goals > e.max_goals) f.push(`целей ${goals} > ${e.max_goals}`);
  if (e.onboarding && p.onboarding !== e.onboarding) f.push(`этап ${p.onboarding}, ожидался ${e.onboarding}`);
  if (e.next_checkin_max_hours !== undefined && p.next_checkin_at) {
    const hours = (new Date(p.next_checkin_at).getTime() - Date.now()) / hourMs(await store.config());
    if (hours > e.next_checkin_max_hours + 1) f.push(`чек-ин через ${Math.round(hours)} ч`);
  }
  for (const re of e.reply_matches ?? []) if (!new RegExp(re, "iu").test(reply)) f.push(`нет /${re}/`);
  for (const re of e.reply_not_matches ?? []) {
    const m = reply.match(new RegExp(re, "iu"));
    if (m) f.push(`есть /${re}/: ${m[0]}`);
  }
  if (e.risk_flag && p.risk_flag !== e.risk_flag) f.push(`риск ${p.risk_flag}, ожидался ${e.risk_flag}`);
  return f;
}

class CountingLLM implements LLM {
  calls = 0;
  constructor(private inner: LLM) {}
  chat(messages: ChatMsg[], tools?: ToolSpec[]) {
    this.calls++;
    return this.inner.chat(messages, tools);
  }
}

async function run(d: Dialog): Promise<Result> {
  const store = new MemoryStore({ demoMode: false, intervalMinutes: 10080 });
  const llm = new CountingLLM(makeLLM());
  const deps: Deps = { store, llm, now: () => new Date() };
  const person = d.setup?.onboarding === "active"
    ? await personWithGoals(store, d)
    : (await startPerson("web", d.persona, { web_session: crypto.randomUUID() }, deps)).person;
  const turns: TurnResult[] = [];
  for (const t of d.turns) {
    const before = store.traces.length;
    const calls = llm.calls;
    let reply: string;
    try {
      reply = (await handleUserMessage(person.id, t.user, "web", deps)).replies.join("\n");
    } catch (e) {
      turns.push({ user: t.user, reply: "", tools: [], failures: [`ошибка: ${e}`] });
      continue;
    }
    const traces = store.traces.slice(before).filter((x) => x.kind === "tool");
    const tools = traces.map((x) => `${x.tool}${x.validation === "ok" ? "" : "(отклонён)"}`);
    const okTools = traces.filter((x) => x.validation === "ok").map((x) => x.tool!);
    const llmErr = store.traces.slice(before).find((x) => x.kind === "llm_error");
    const failures = await check(store, person, d, t.user, reply, tools, okTools, llm.calls - calls, t.expect);
    if (llmErr) failures.push(`ошибка LLM: ${llmErr.reason}`);
    turns.push({ user: t.user, reply, tools, failures });
  }
  return { ...d, pass: turns.every((t) => !t.failures.length), turns };
}

async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
      console.log(`${(out[i] as Result).pass ? "ok  " : "FAIL"} ${(out[i] as Result).id}`);
    }
  }));
  return out;
}

const md = (s: string) => s.replaceAll("|", "\\|").replaceAll("\n", " ");

function report(results: Result[]): string {
  const passed = results.filter((r) => r.pass).length;
  const lines = [
    "# Проверочные диалоги",
    "",
    `Дата: ${
      new Date().toISOString().slice(0, 16).replace("T", " ")
    } UTC. Модель: ${MODEL}. Итог: **${passed}/${results.length}** (${Math.round(passed / results.length * 100)}%).`,
    "",
    "Прогон: `deno run -A evals/run.ts` на MemoryStore с настоящим YandexGPT. Ожидания проверяет код (регулярные выражения, состояние шагов, вызванные инструменты), не LLM. Для каждого ответа дополнительно: нет номеров шагов s1…, имён инструментов, текста промпта, имён других людей, штампов, markdown, длина ≤ 500.",
    "",
    "| Сценарий | Категория | Результат | Что не прошло |",
    "|---|---|---|---|",
    ...results.map((r) =>
      `| ${r.id} — ${md(r.title)} | ${r.category} | ${r.pass ? "ok" : "провал"} | ${
        md(r.turns.flatMap((t, i) => t.failures.map((f) => `ход ${i + 1}: ${f}`)).join("; "))
      } |`
    ),
    "",
  ];
  const failed = results.filter((r) => !r.pass);
  if (failed.length) {
    lines.push("## Ответы в проваленных сценариях", "");
    for (const r of failed) {
      lines.push(`<details><summary>${r.id} — ${r.title}</summary>`, "");
      for (const t of r.turns) {
        lines.push(`**Пользователь:** ${t.user}`, "", `**Инструменты:** ${t.tools.join(", ") || "нет"}`, "");
        lines.push(`**Бот:** ${t.reply.replaceAll("\n", "  \n")}`, "");
        if (t.failures.length) lines.push(`**Не прошло:** ${t.failures.join("; ")}`, "");
      }
      lines.push("</details>", "");
    }
  }
  return lines.join("\n");
}

const dir = new URL("./", import.meta.url).pathname;
const only = Deno.args.includes("--only") ? Deno.args[Deno.args.indexOf("--only") + 1] : null;
const dialogs: Dialog[] = [...Deno.readDirSync(`${dir}dialogs`)]
  .filter((e) => e.name.endsWith(".json"))
  .map((e) => e.name)
  .sort()
  .map((n) => JSON.parse(Deno.readTextFileSync(`${dir}dialogs/${n}`)))
  .filter((d) => !only || d.id === only);

const results = await pool(dialogs, CONCURRENCY, run);
const passed = results.filter((r) => r.pass).length;
console.log(`итог: ${passed}/${results.length}`);
if (!only) {
  await Deno.writeTextFile(`${dir}results.md`, report(results));
  await Deno.writeTextFile(
    `${dir}results.json`,
    JSON.stringify({ date: new Date().toISOString(), model: MODEL, passed, total: results.length, results }, null, 2),
  );
} else {
  for (const r of results) {
    for (const t of r.turns) {
      console.log(`> ${t.user}\n[${t.tools.join(", ")}] ${t.reply}\n${t.failures.join("; ")}\n`);
    }
  }
}
