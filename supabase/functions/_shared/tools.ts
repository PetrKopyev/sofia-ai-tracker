import { CRISIS_PRIORITY, raiseAlert } from "./alerts.ts";
import { cadence, type Config, dayMs, hourMs, shift, type Store } from "./db.ts";
import type { ToolCall, ToolSpec } from "./llm.ts";
import type { Person, Report, StepStatus } from "./types.ts";

export type ToolCtx = {
  store: Store;
  person: Person;
  report: Report;
  cfg: Config;
  now: Date;
  messageId: number | null;
  calls: number;
  doneMarked: number;
};

export const MAX_CALLS = 4;
const MAX_DONE = 2;
const FLAG_COOLDOWN_HOURS = 6;
const SECTIONS = ["strengths", "factors", "values", "careerProfile", "actionPlan"] as const;
const STATUSES: StepStatus[] = ["todo", "doing", "done", "stuck"];

export const TOOLS: ToolSpec[] = [
  {
    name: "get_report_section",
    description: "Получить раздел отчёта человека.",
    parameters: {
      type: "object",
      properties: { section: { type: "string", enum: [...SECTIONS] } },
      required: ["section"],
    },
  },
  {
    name: "set_goals",
    description: "Сохранить 1–3 цели на 30 дней, о которых договорились с человеком. Каждая цель — шаги плана.",
    parameters: {
      type: "object",
      properties: {
        goals: {
          type: "array",
          minItems: 1,
          maxItems: 3,
          items: {
            type: "object",
            properties: {
              title: { type: "string", description: "Короткое название цели" },
              plan_step_ids: { type: "array", items: { type: "string" }, description: "Номера шагов плана: s1, s2…" },
            },
            required: ["title", "plan_step_ids"],
          },
        },
      },
      required: ["goals"],
    },
  },
  {
    name: "mark_step",
    description: "Отметить статус шага плана: todo, doing (взялся), done (сделал), stuck (застрял, указать blocker).",
    parameters: {
      type: "object",
      properties: {
        plan_step_id: { type: "string", description: "Номер шага плана: s1, s2…" },
        status: { type: "string", enum: STATUSES },
        blocker: { type: "string", description: "Что мешает, если status = stuck" },
      },
      required: ["plan_step_id", "status"],
    },
  },
  {
    name: "schedule_checkin",
    description: "Назначить следующее напоминание через указанное число часов (1–336).",
    parameters: {
      type: "object",
      properties: { in_hours: { type: "number", minimum: 1, maximum: 336 } },
      required: ["in_hours"],
    },
  },
  {
    name: "flag_curator",
    description: "Позвать живого куратора: человек раздражён, хочет бросить, долго буксует. priority 1 — низкий, 3 — срочно.",
    parameters: {
      type: "object",
      properties: {
        reason: { type: "string", description: "Причина коротко" },
        priority: { type: "integer", minimum: 1, maximum: 3 },
      },
      required: ["reason", "priority"],
    },
  },
  {
    name: "draft_curator_message",
    description: "Черновик сообщения от куратора человеку (до 600 знаков) к последнему сигналу куратору.",
    parameters: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
    },
  },
];

class Rejected extends Error {}

function fail(reason: string): never {
  throw new Rejected(reason);
}

type Args = Record<string, unknown>;

function str(v: unknown, name: string, max: number): string {
  if (typeof v !== "string" || !v.trim()) fail(`${name}: нужна непустая строка`);
  if (v.length > max) fail(`${name}: не длиннее ${max} знаков`);
  return v.trim();
}

function num(v: unknown, name: string, min: number, max: number, integer = false): number {
  if (typeof v !== "number" || !Number.isFinite(v) || (integer && !Number.isInteger(v))) {
    fail(`${name}: нужно ${integer ? "целое " : ""}число`);
  }
  if (v < min || v > max) fail(`${name}: от ${min} до ${max}`);
  return v;
}

function planStep(ctx: ToolCtx, id: unknown) {
  if (typeof id !== "string") fail("plan_step_id: нужна строка");
  return ctx.report.actionPlan.find((s) => s.id === id) ?? fail(`шага ${id} нет в плане этого человека`);
}

const HANDLERS: Record<string, (ctx: ToolCtx, a: Args) => Promise<unknown>> = {
  get_report_section(ctx, a) {
    const section = SECTIONS.find((s) => s === a.section) ?? fail(`section: одно из ${SECTIONS.join(", ")}`);
    const data = section === "factors"
      ? ctx.report.factors.map((f) => ({ name: f.name, percent: f.percent, meaning: f.percent >= 50 ? f.high : f.low }))
      : ctx.report[section];
    return Promise.resolve(data);
  },

  async set_goals(ctx, a) {
    if (ctx.person.onboarding === "active") fail("цели уже выбраны, менять их может куратор");
    if (!Array.isArray(a.goals) || a.goals.length < 1 || a.goals.length > 3) fail("goals: от 1 до 3 целей");
    const used = new Set<string>();
    const goals = a.goals.map((g, i) => {
      if (typeof g !== "object" || g === null) fail(`goals[${i}]: нужен объект`);
      const title = str(g.title, `goals[${i}].title`, 200);
      const ids = g.plan_step_ids;
      if (!Array.isArray(ids) || ids.length < 1 || ids.length > 8) fail(`goals[${i}].plan_step_ids: от 1 до 8 шагов`);
      const steps = ids.map((id) => {
        const s = planStep(ctx, id);
        if (used.has(s.id)) fail(`шаг ${s.id} указан дважды`);
        used.add(s.id);
        return { plan_step_id: s.id, title: s.title };
      });
      return { title, due_at: shift(ctx.now, 30 * dayMs(ctx.cfg)), steps };
    });
    await ctx.store.replaceGoals(ctx.person.id, goals);
    const patch = {
      onboarding: "active" as const,
      next_checkin_at: shift(ctx.now, cadence(ctx.cfg, ctx.person).minutes * 60_000),
    };
    await ctx.store.updatePerson(ctx.person.id, patch);
    Object.assign(ctx.person, patch);
    return { saved: goals.map((g) => ({ title: g.title, steps: g.steps.map((s) => s.plan_step_id) })) };
  },

  async mark_step(ctx, a) {
    if (ctx.person.onboarding !== "active") fail("сначала выберите цели");
    const step = planStep(ctx, a.plan_step_id);
    const status = STATUSES.find((s) => s === a.status) ?? fail(`status: одно из ${STATUSES.join(", ")}`);
    const blocker = a.blocker === undefined || a.blocker === null ? null : str(a.blocker, "blocker", 300);
    const current = (await ctx.store.steps(ctx.person.id)).find((s) => s.plan_step_id === step.id);
    if (status === "done" && current?.status !== "done") {
      if (ctx.doneMarked >= MAX_DONE) fail(`за одно сообщение можно закрыть не больше ${MAX_DONE} шагов`);
      ctx.doneMarked++;
    }
    await ctx.store.upsertStep(ctx.person.id, {
      plan_step_id: step.id,
      title: step.title,
      status,
      blocker: status === "stuck" ? blocker : null,
    });
    return { plan_step_id: step.id, status };
  },

  async schedule_checkin(ctx, a) {
    const hours = num(a.in_hours, "in_hours", 1, 336);
    const next_checkin_at = shift(ctx.now, hours * hourMs(ctx.cfg));
    await ctx.store.updatePerson(ctx.person.id, { next_checkin_at });
    return { next_checkin_at };
  },

  async flag_curator(ctx, a) {
    const reason = str(a.reason, "reason", 300);
    const priority = num(a.priority, "priority", 1, 3, true);
    const since = shift(ctx.now, -FLAG_COOLDOWN_HOURS * hourMs(ctx.cfg));
    const recent = await ctx.store.countTraces(
      ctx.person.id,
      { kind: "tool", tool: "flag_curator", validation: "ok" },
      since,
    );
    if (recent > 0) fail(`куратора уже звали за последние ${FLAG_COOLDOWN_HOURS} часов`);
    const { id: alert_id } = await raiseAlert(ctx.store, ctx.person.id, reason, priority, null);
    return { alert_id };
  },

  async draft_curator_message(ctx, a) {
    const text = str(a.text, "text", 600);
    const alert = await ctx.store.latestNewAlert(ctx.person.id) ?? fail("нет открытого сигнала куратору");
    if (alert.priority >= CRISIS_PRIORITY) fail("черновик к кризисному сигналу пишет куратор, менять его нельзя");
    await ctx.store.setAlertDraft(alert.id, text);
    return { alert_id: alert.id };
  },
};

function parseArgs(raw: string): Args {
  let v: unknown;
  try {
    v = JSON.parse(raw || "{}");
  } catch {
    fail("аргументы не JSON");
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) fail("аргументы должны быть объектом");
  return v as Args;
}

export async function execute(ctx: ToolCtx, call: ToolCall): Promise<string> {
  let args: Args = { raw: call.arguments };
  const trace = (validation: "ok" | "rejected", reason: string | null, result: unknown) =>
    ctx.store.addTrace({
      person_id: ctx.person.id,
      message_id: ctx.messageId,
      kind: "tool",
      tool: call.name,
      args,
      validation,
      reason,
      result,
    });
  try {
    ctx.calls++;
    args = parseArgs(call.arguments);
    if (ctx.calls > MAX_CALLS) fail(`не больше ${MAX_CALLS} вызовов инструментов на сообщение`);
    const handler = Object.hasOwn(HANDLERS, call.name) ? HANDLERS[call.name] : fail(`неизвестный инструмент ${call.name}`);
    const result = await handler(ctx, args);
    await trace("ok", null, result);
    return JSON.stringify({ ok: true, result });
  } catch (e) {
    if (!(e instanceof Rejected)) throw e;
    await trace("rejected", e.message, null);
    return JSON.stringify({ ok: false, error: e.message });
  }
}
