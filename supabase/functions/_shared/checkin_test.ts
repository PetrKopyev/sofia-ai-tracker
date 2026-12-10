import { assert, assertEquals, assertRejects, assertStringIncludes } from "jsr:@std/assert@1";
import { checkinPerson, claimDue, currentStep, type Send, summaryDue } from "./checkin.ts";
import type { Deps } from "./core.ts";
import { MockLLM, type MockReply } from "./llm.ts";
import { MemoryStore } from "./memstore.ts";
import { checkinQuestion, curatorDraft, renewalSummary } from "./prompts.ts";
import { TelegramError } from "./telegram.ts";
import type { Checkin, Person, Step, StepStatus } from "./types.ts";

const cfg = { demoMode: false, intervalMinutes: 10080, liveIntervalMinutes: 10 };
const DAY = 24 * 3_600_000;
const NOW = new Date("2026-12-10T12:00:00Z");
const at = (days: number) => new Date(NOW.getTime() + days * DAY).toISOString();

const step = (plan_step_id: string, status: StepStatus, title = `Шаг ${plan_step_id}`): Step => ({
  id: plan_step_id,
  person_id: "p",
  goal_id: null,
  plan_step_id,
  title,
  status,
  blocker: null,
  updated_at: at(0),
});

async function setup(statuses: StepStatus[], patch: Partial<Person> = {}, queue: MockReply[] = []) {
  const store = new MemoryStore(cfg);
  const llm = new MockLLM(queue);
  const deps: Deps = { store, llm, now: () => NOW };
  const person = await store.createPerson({
    report_id: "r-anna",
    display_name: "Анна",
    channel: "web",
    onboarding: "active",
    renewal_at: at(20),
    next_checkin_at: at(-0.01),
    last_user_msg_at: at(-1),
    ...patch,
  });
  for (const [i, status] of statuses.entries()) {
    await store.upsertStep(person.id, { plan_step_id: `s${i + 1}`, title: `Шаг ${i + 1}`, status, blocker: null });
  }
  const sent: string[] = [];
  const send: Send = (_p, text) => Promise.resolve(void sent.push(text));
  return { store, llm, deps, person, sent, send };
}

Deno.test("checkin: текущий шаг — первый doing/stuck, иначе первый todo", () => {
  assertEquals(currentStep([step("s1", "done"), step("s2", "todo"), step("s3", "stuck")])?.plan_step_id, "s3");
  assertEquals(currentStep([step("s1", "done"), step("s2", "todo"), step("s3", "todo")])?.plan_step_id, "s2");
  assertEquals(currentStep([step("s1", "done")]), null);
});

Deno.test("checkin: вопрос про шаг, формулировка зависит от варианта и статуса", () => {
  const s = step("s2", "doing", "Пройти курс");
  const a = checkinQuestion("Анна", s, 0);
  const b = checkinQuestion("Анна", s, 1);
  assertEquals(a, "Анна, как продвигается «Пройти курс»? Получилось что-то сделать?");
  assert(a !== b);
  assertStringIncludes(b, "Как продвигается «Пройти курс»?");
  assertStringIncludes(checkinQuestion("Анна", { ...s, status: "stuck" }, 0), "мешает");
});

Deno.test("checkin: итоги — за 3 дня до продления, один раз за период", () => {
  const sent = (days: number): Checkin => ({
    id: 1,
    person_id: "p",
    kind: "renewal_summary",
    sent_at: at(days),
    replied_at: null,
  });
  assertEquals(summaryDue(at(4), NOW, cfg, null), false);
  assertEquals(summaryDue(at(3), NOW, cfg, null), true);
  assertEquals(summaryDue(at(2), NOW, cfg, sent(-1)), false);
  assertEquals(summaryDue(at(2), NOW, cfg, sent(-40)), true);
});

Deno.test("checkin: текст итогов без призыва платить", () => {
  const text = renewalSummary(["Первый", "Второй"], 6, "Третий");
  assertStringIncludes(text, "Итоги месяца: сделано 2 шага из 6.");
  assertStringIncludes(text, "— Первый\n— Второй");
  assertStringIncludes(text, "«Третий»");
  assert(!/плат|подписк|оплат|продл/i.test(text));
  assertStringIncludes(renewalSummary(["a", "b", "c", "d", "e"], 6, null), "сделано 5 шагов");
});

Deno.test("checkin: захват — второй параллельный запуск человека не берёт", async () => {
  const { store, person } = await setup(["todo"]);
  const { id: _, ...base } = person;
  await store.createPerson({ ...base, display_name: "Ждёт", next_checkin_at: at(1) });
  await store.createPerson({ ...base, display_name: "Новый", onboarding: "goals_proposed" });
  const [a, b] = await Promise.all([claimDue(store, NOW, cfg), claimDue(store, NOW, cfg)]);
  assertEquals(a.length + b.length, 1);
  assertEquals((await store.person(person.id)).next_checkin_at, at(7));
  assertEquals(await claimDue(store, NOW, cfg), []);
});

Deno.test("checkin: неотвеченный чек-ин поднимает риск, алерт с черновиком LLM и вопрос", async () => {
  const { store, llm, deps, person, sent, send } = await setup(["done", "stuck", "todo"], {
    unanswered_checkins: 1,
    risk_flag: "none",
    last_user_msg_at: at(-5),
  }, [{ content: "Анна, как вы? Давайте разберём, что мешает." }]);
  await store.addCheckin(person.id, "weekly");
  const res = await checkinPerson(await store.person(person.id), deps, send);
  assertEquals(res, { alert: true, summary: false });
  const p = await store.person(person.id);
  assertEquals([p.unanswered_checkins, p.risk_flag], [2, "red"]);
  assertEquals(store.alerts.map((a) => [a.priority, a.draft]), [[3, "Анна, как вы? Давайте разберём, что мешает."]]);
  assertStringIncludes(llm.requests[0].messages[1].content, "Шаг 2");
  assertEquals(llm.requests[0].tools, undefined);
  assertEquals(sent.length, 1);
  assertStringIncludes(sent[0], "«Шаг 2»");
  assertEquals(store.messages.map((m) => [m.role, m.text]), [["bot", sent[0]]]);
  assertEquals(store.checkins.map((c) => c.kind), ["weekly", "weekly"]);
  assert(p.last_bot_msg_at);
});

Deno.test("checkin: ошибка LLM — шаблон черновика; открытый алерт ниже по приоритету повышается", async () => {
  const { store, deps, person, send } = await setup(["todo"], {
    unanswered_checkins: 2,
    risk_flag: "yellow",
    last_user_msg_at: at(-5),
  });
  await store.addCheckin(person.id, "weekly");
  const old = await store.addAlert(person.id, "старое", 2, "старый черновик");
  const res = await checkinPerson(await store.person(person.id), deps, send);
  assertEquals(res?.alert, false);
  assertEquals(store.alerts.length, 1);
  assertEquals(store.alerts[0].id, old);
  assertEquals([store.alerts[0].priority, store.alerts[0].draft], [3, curatorDraft("Анна")]);
  assertEquals(store.traces.filter((t) => t.kind === "llm_error").length, 1);
});

Deno.test("checkin: без роста флага алерта нет, отвеченный чек-ин не считается", async () => {
  const { store, llm, deps, person, send } = await setup(["doing"]);
  await store.addCheckin(person.id, "weekly");
  await store.markCheckinReplied(person.id, at(0));
  const res = await checkinPerson(await store.person(person.id), deps, send);
  assertEquals(res, { alert: false, summary: false });
  assertEquals((await store.person(person.id)).unanswered_checkins, 0);
  assertEquals(store.alerts.length, 0);
  assertEquals(llm.requests.length, 0);
});

Deno.test("checkin: все шаги сделаны — поздравление и шаги плана вне целей; итоги перед продлением", async () => {
  const { store, deps, person, sent, send } = await setup(["done", "done"], { renewal_at: at(2) });
  const res = await checkinPerson(await store.person(person.id), deps, send);
  assertEquals(res?.summary, true);
  assertEquals(sent.length, 2);
  assertStringIncludes(sent[0], "Итоги месяца: сделано 2 шага из 2.");
  assertStringIncludes(sent[1], "поздравляю");
  assertStringIncludes(sent[1], "Выберите следующий шаг из плана");
  assertEquals(store.checkins.map((c) => c.kind), ["renewal_summary", "weekly"]);
  const again = await checkinPerson(await store.person(person.id), deps, send);
  assertEquals(again?.summary, false);
});

Deno.test("checkin: после трёх неотвеченных вопросов не пишет, но алерт ставит", async () => {
  const { store, deps, person, sent, send } = await setup(["todo"], {
    unanswered_checkins: 2,
    last_user_msg_at: at(-20),
  }, [{ content: "Анна, как вы?" }]);
  await store.addCheckin(person.id, "weekly");
  const res = await checkinPerson(await store.person(person.id), deps, send);
  assertEquals(res?.alert, true);
  assertEquals(sent, []);
  const p = await store.person(person.id);
  assertEquals([p.unanswered_checkins, p.next_checkin_at, p.risk_flag], [3, null, "red"]);
  assertEquals(store.checkins.length, 1);
  assertEquals(await claimDue(store, NOW, cfg), []);
});

Deno.test("checkin: в демо-режиме живой человек — интервал 10 минут и не больше двух вопросов без ответа", async () => {
  const demo = { demoMode: true, intervalMinutes: 3, liveIntervalMinutes: 10 };
  const { store, deps, person, sent, send } = await setup(["todo"], {}, [{ content: "Анна, как вы?" }]);
  store.cfg = demo;
  const { id: _, ...base } = person;
  const seeded = await store.createPerson({ ...base, display_name: "Демо", is_demo_seed: true });
  await claimDue(store, NOW, demo);
  assertEquals((await store.person(person.id)).next_checkin_at, new Date(NOW.getTime() + 10 * 60_000).toISOString());
  assertEquals((await store.person(seeded.id)).next_checkin_at, new Date(NOW.getTime() + 3 * 60_000).toISOString());

  await checkinPerson(await store.person(person.id), deps, send);
  await checkinPerson(await store.person(person.id), deps, send);
  assertEquals(sent.length, 2);
  await checkinPerson(await store.person(person.id), deps, send);
  assertEquals(sent.length, 2);
  const p = await store.person(person.id);
  assertEquals([p.unanswered_checkins, p.next_checkin_at], [2, null]);
});

Deno.test("checkin: открытый алерт выше по приоритету — причины объединяются, черновик не меняется", async () => {
  const { store, llm, deps, person, send } = await setup(["todo"], {
    unanswered_checkins: 1,
    last_user_msg_at: at(-5),
  });
  await store.addCheckin(person.id, "weekly");
  await store.addAlert(person.id, "Кризисное сообщение", 100, "кризисный черновик");
  const res = await checkinPerson(await store.person(person.id), deps, send);
  assertEquals(res?.alert, false);
  assertEquals(store.alerts.length, 1);
  assertEquals([store.alerts[0].priority, store.alerts[0].draft], [100, "кризисный черновик"]);
  assertStringIncludes(store.alerts[0].reason, "Кризисное сообщение; Неотвеченных чек-инов: 2");
  assertEquals(llm.requests.length, 0);
});

Deno.test("checkin: ответ отмечает все неотвеченные чек-ины", async () => {
  const { store, person } = await setup(["todo"]);
  await store.addCheckin(person.id, "weekly");
  await store.addCheckin(person.id, "weekly");
  await store.markCheckinReplied(person.id, at(0));
  assertEquals(store.checkins.map((c) => c.replied_at), [at(0), at(0)]);
});

Deno.test("checkin: человек занят разговором — чек-ин пропускается до следующего тика", async () => {
  const { store, deps, person, sent, send } = await setup(["todo"]);
  const [claimed] = await claimDue(store, NOW, cfg);
  await store.updatePerson(person.id, { busy_until: new Date(Date.now() + 60_000).toISOString() });
  assertEquals(await checkinPerson(claimed, deps, send), null);
  assertEquals(sent, []);
  assertEquals((await store.person(person.id)).next_checkin_at, NOW.toISOString());
  await store.updatePerson(person.id, { busy_until: null });
  assert(await checkinPerson(await store.person(person.id), deps, send));
  assertEquals(sent.length, 1);
  assertEquals((await store.person(person.id)).busy_until, null);
});

Deno.test("checkin: 403 от Telegram — чек-ины останавливаются без исключения", async () => {
  const { store, deps, person } = await setup(["todo"]);
  const send: Send = () => Promise.reject(new TelegramError("Telegram sendMessage: 403 Forbidden: bot was blocked by the user", 403));
  assertEquals(await checkinPerson(await store.person(person.id), deps, send), null);
  assertEquals((await store.person(person.id)).next_checkin_at, null);
  assertEquals(store.checkins.length, 0);
});

Deno.test("checkin: прочие ошибки отправки пробрасываются, чек-ины не останавливаются", async () => {
  const { store, deps, person } = await setup(["todo"]);
  const send: Send = () => Promise.reject(new TelegramError("Telegram sendMessage: 500 oops", 500));
  const current = await store.person(person.id);
  await assertRejects(() => checkinPerson(current, deps, send), TelegramError);
  assert((await store.person(person.id)).next_checkin_at !== null);
});
