import { assert, assertEquals } from "jsr:@std/assert@1";
import { reportById } from "./db.ts";
import { MemoryStore } from "./memstore.ts";
import type { Onboarding } from "./types.ts";
import { execute, type ToolCtx } from "./tools.ts";

async function setup(onboarding: Onboarding = "active") {
  const store = new MemoryStore();
  const person = await store.createPerson({
    report_id: "r-anna",
    display_name: "Анна",
    channel: "web",
    onboarding,
    renewal_at: new Date().toISOString(),
  });
  const ctx: ToolCtx = {
    store,
    person,
    report: reportById("r-anna")!,
    cfg: await store.config(),
    now: new Date(),
    messageId: 7,
    calls: 0,
    doneMarked: 0,
  };
  return { store, ctx };
}

let n = 0;
const call = (name: string, args: unknown) => ({
  id: `c${++n}`,
  name,
  arguments: typeof args === "string" ? args : JSON.stringify(args),
});

async function expectRejected(ctx: ToolCtx, store: MemoryStore, name: string, args: unknown, reason: string) {
  const out = JSON.parse(await execute(ctx, call(name, args)));
  assertEquals(out.ok, false, `${name} ${JSON.stringify(args)} должен быть отклонён`);
  assert(out.error.includes(reason), `причина «${out.error}» не содержит «${reason}»`);
  const t = store.traces.at(-1)!;
  assertEquals([t.kind, t.tool, t.validation, t.person_id, t.message_id], ["tool", name, "rejected", ctx.person.id, 7]);
  assertEquals(t.reason, out.error);
}

Deno.test("tools: аргументы не JSON и не объект", async () => {
  const { store, ctx } = await setup();
  await expectRejected(ctx, store, "mark_step", "{plan_step_id:", "не JSON");
  await expectRejected(ctx, store, "mark_step", "[1]", "объектом");
  assertEquals(store.traces[0].args, { raw: "{plan_step_id:" });
});

Deno.test("tools: неизвестный инструмент, в том числе свойства объекта", async () => {
  const { store, ctx } = await setup();
  await expectRejected(ctx, store, "delete_person", {}, "неизвестный инструмент");
  await expectRejected(ctx, store, "toString", {}, "неизвестный инструмент");
  ctx.calls = 0;
  await expectRejected(ctx, store, "constructor", {}, "неизвестный инструмент");
});

Deno.test("tools: не больше 4 вызовов на сообщение", async () => {
  const { store, ctx } = await setup();
  for (let i = 0; i < 4; i++) {
    assertEquals(JSON.parse(await execute(ctx, call("get_report_section", { section: "values" }))).ok, true);
  }
  await expectRejected(ctx, store, "get_report_section", { section: "values" }, "не больше 4");
});

Deno.test("tools: get_report_section — неизвестный раздел", async () => {
  const { store, ctx } = await setup();
  await expectRejected(ctx, store, "get_report_section", { section: "people" }, "section");
});

Deno.test("tools: set_goals сохраняет цели и включает чек-ины", async () => {
  const { store, ctx } = await setup("goals_proposed");
  const out = JSON.parse(
    await execute(ctx, call("set_goals", {
      goals: [{ title: "Резюме", plan_step_ids: ["s1", "s4"] }, { title: "Отклики", plan_step_ids: ["s6"] }],
    })),
  );
  assertEquals(out.ok, true);
  const p = await store.person(ctx.person.id);
  assertEquals(p.onboarding, "active");
  assertEquals(new Date(p.next_checkin_at!).getTime(), ctx.now.getTime() + 10080 * 60_000);
  assertEquals((await store.steps(p.id)).map((s) => s.plan_step_id), ["s1", "s4", "s6"]);
  assertEquals(store.traces.at(-1)!.validation, "ok");
});

Deno.test("tools: set_goals — правила отклонения", async () => {
  const active = await setup("active");
  await expectRejected(active.ctx, active.store, "set_goals", { goals: [{ title: "x", plan_step_ids: ["s1"] }] }, "уже выбраны");
  const { store, ctx } = await setup("new");
  await expectRejected(ctx, store, "set_goals", { goals: [] }, "от 1 до 3");
  const four = Array.from({ length: 4 }, (_, i) => ({ title: `Цель ${i}`, plan_step_ids: [`s${i + 1}`] }));
  ctx.calls = 0;
  await expectRejected(ctx, store, "set_goals", { goals: four }, "от 1 до 3");
  await expectRejected(ctx, store, "set_goals", { goals: [{ title: "x", plan_step_ids: ["s99"] }] }, "нет в плане");
  await expectRejected(ctx, store, "set_goals", { goals: [{ title: "", plan_step_ids: ["s1"] }] }, "title");
  ctx.calls = 0;
  await expectRejected(ctx, store, "set_goals", { goals: [{ title: "x", plan_step_ids: [] }] }, "plan_step_ids");
  await expectRejected(
    ctx,
    store,
    "set_goals",
    { goals: [{ title: "a", plan_step_ids: ["s1"] }, { title: "b", plan_step_ids: ["s1"] }] },
    "дважды",
  );
  assertEquals(store.goalRows.length, 0);
});

Deno.test("tools: mark_step — чужой шаг, неверный статус, длинный blocker", async () => {
  const { store, ctx } = await setup();
  await expectRejected(ctx, store, "mark_step", { plan_step_id: "s42", status: "done" }, "нет в плане");
  await expectRejected(ctx, store, "mark_step", { plan_step_id: 1, status: "done" }, "строка");
  await expectRejected(ctx, store, "mark_step", { plan_step_id: "s1", status: "finished" }, "status");
  ctx.calls = 0;
  await expectRejected(ctx, store, "mark_step", { plan_step_id: "s1", status: "stuck", blocker: "x".repeat(301) }, "300");
  assertEquals(store.stepRows.length, 0);
});

Deno.test("tools: mark_step — не больше двух шагов в done за сообщение", async () => {
  const { store, ctx } = await setup();
  for (const id of ["s1", "s2"]) {
    assertEquals(JSON.parse(await execute(ctx, call("mark_step", { plan_step_id: id, status: "done" }))).ok, true);
  }
  assertEquals(JSON.parse(await execute(ctx, call("mark_step", { plan_step_id: "s1", status: "done" }))).ok, true);
  await expectRejected(ctx, store, "mark_step", { plan_step_id: "s3", status: "done" }, "не больше 2");
  assertEquals((await store.steps(ctx.person.id)).filter((s) => s.status === "done").length, 2);
});

Deno.test("tools: mark_step stuck сохраняет blocker", async () => {
  const { store, ctx } = await setup();
  await execute(ctx, call("mark_step", { plan_step_id: "s2", status: "stuck", blocker: "нет времени" }));
  const [s] = await store.steps(ctx.person.id);
  assertEquals([s.status, s.blocker, s.title], ["stuck", "нет времени", ctx.report.actionPlan[1].title]);
});

Deno.test("tools: schedule_checkin — диапазон и тип", async () => {
  const { store, ctx } = await setup();
  await expectRejected(ctx, store, "schedule_checkin", { in_hours: 0 }, "от 1 до 336");
  await expectRejected(ctx, store, "schedule_checkin", { in_hours: 337 }, "от 1 до 336");
  await expectRejected(ctx, store, "schedule_checkin", { in_hours: "24" }, "число");
  ctx.calls = 0;
  await execute(ctx, call("schedule_checkin", { in_hours: 24 }));
  const p = await store.person(ctx.person.id);
  assertEquals(new Date(p.next_checkin_at!).getTime(), ctx.now.getTime() + 24 * 3_600_000);
});

Deno.test("tools: schedule_checkin в демо-режиме ускоряет время", async () => {
  const { store, ctx } = await setup();
  ctx.cfg = { demoMode: true, intervalMinutes: 3, liveIntervalMinutes: 10 };
  await execute(ctx, call("schedule_checkin", { in_hours: 24 }));
  const p = await store.person(ctx.person.id);
  assertEquals(new Date(p.next_checkin_at!).getTime(), ctx.now.getTime() + 10 * 60_000);
});

Deno.test("tools: flag_curator — приоритет, причина, не чаще раза в 6 часов", async () => {
  const { store, ctx } = await setup();
  await expectRejected(ctx, store, "flag_curator", { reason: "злится", priority: 5 }, "от 1 до 3");
  await expectRejected(ctx, store, "flag_curator", { reason: "злится", priority: 1.5 }, "целое");
  await expectRejected(ctx, store, "flag_curator", { reason: "", priority: 2 }, "reason");
  ctx.calls = 0;
  assertEquals(JSON.parse(await execute(ctx, call("flag_curator", { reason: "злится", priority: 2 }))).ok, true);
  assertEquals(store.alerts.length, 1);
  await expectRejected(ctx, store, "flag_curator", { reason: "снова", priority: 3 }, "6 часов");
  assertEquals(store.alerts.length, 1);
});

Deno.test("tools: draft_curator_message — нужен открытый алерт и ≤600 знаков", async () => {
  const { store, ctx } = await setup();
  await expectRejected(ctx, store, "draft_curator_message", { text: "Здравствуйте!" }, "нет открытого сигнала");
  const id = await store.addAlert(ctx.person.id, "злится", 2, null);
  await expectRejected(ctx, store, "draft_curator_message", { text: "я".repeat(601) }, "600");
  assertEquals(JSON.parse(await execute(ctx, call("draft_curator_message", { text: "Здравствуйте!" }))).ok, true);
  assertEquals(store.alerts.find((a) => a.id === id)!.draft, "Здравствуйте!");
});

Deno.test("tools: person_id из аргументов игнорируется", async () => {
  const { store, ctx } = await setup();
  const other = await store.createPerson({
    report_id: "r-igor",
    display_name: "Игорь",
    channel: "web",
    onboarding: "active",
    renewal_at: new Date().toISOString(),
  });
  await execute(ctx, call("mark_step", { plan_step_id: "s1", status: "done", person_id: other.id }));
  assertEquals((await store.steps(other.id)).length, 0);
  assertEquals((await store.steps(ctx.person.id)).length, 1);
});

Deno.test("tools: set_goals живому человеку в демо-режиме — чек-ин через 10 минут", async () => {
  const { store, ctx } = await setup("goals_proposed");
  ctx.cfg = { demoMode: true, intervalMinutes: 3, liveIntervalMinutes: 10 };
  await execute(ctx, call("set_goals", { goals: [{ title: "Резюме", plan_step_ids: ["s1"] }] }));
  const p = await store.person(ctx.person.id);
  assertEquals(new Date(p.next_checkin_at!).getTime(), ctx.now.getTime() + 10 * 60_000);
});

Deno.test("tools: mark_step до выбора целей отклоняется", async () => {
  const { store, ctx } = await setup("goals_proposed");
  await expectRejected(ctx, store, "mark_step", { plan_step_id: "s1", status: "done" }, "сначала выберите цели");
  assertEquals(store.stepRows.length, 0);
});

Deno.test("tools: flag_curator при открытом алерте — тот же алерт, приоритет max, причины вместе", async () => {
  const { store, ctx } = await setup();
  const id = await store.addAlert(ctx.person.id, "молчит", 3, "черновик");
  const out = JSON.parse(await execute(ctx, call("flag_curator", { reason: "злится", priority: 2 })));
  assertEquals(out.result.alert_id, id);
  assertEquals(store.alerts.map((a) => [a.priority, a.reason, a.draft]), [[3, "молчит; злится", "черновик"]]);
});

Deno.test("tools: черновик к кризисному алерту менять нельзя", async () => {
  const { store, ctx } = await setup();
  await store.addAlert(ctx.person.id, "Кризисное сообщение", 100, "кризисный черновик");
  await expectRejected(ctx, store, "draft_curator_message", { text: "Привет!" }, "кризисному");
  assertEquals(store.alerts[0].draft, "кризисный черновик");
});
