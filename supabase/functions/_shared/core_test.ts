import { assert, assertEquals } from "jsr:@std/assert@1";
import { type Deps, handleUserMessage, startPerson } from "./core.ts";
import { reportById } from "./db.ts";
import { MockLLM, type MockReply } from "./llm.ts";
import { MemoryStore } from "./memstore.ts";
import { LLM_FALLBACK } from "./prompts.ts";
import { SAFETY_REPLY } from "./safety.ts";

async function setup(queue: MockReply[] = []) {
  const store = new MemoryStore();
  const llm = new MockLLM(queue);
  const deps: Deps = { store, llm, now: () => new Date() };
  const person = await store.createPerson({
    report_id: "r-anna",
    display_name: "Анна",
    channel: "telegram",
    onboarding: "active",
    renewal_at: new Date().toISOString(),
    unanswered_checkins: 2,
  });
  await store.addCheckin(person.id, "weekly");
  return { store, llm, deps, person };
}

Deno.test("core: кризис — заготовка без LLM, красный флаг и алерт", async () => {
  const { store, llm, deps, person } = await setup();
  const out = await handleUserMessage(person.id, "не хочу жить", "telegram", deps);
  assertEquals(out.replies, [SAFETY_REPLY]);
  assertEquals(llm.requests.length, 0);
  const p = await store.person(person.id);
  assertEquals([p.risk_flag, p.risk_score], ["red", 100]);
  assertEquals(store.alerts[0].priority, 100);
  assert(store.alerts[0].draft);
  assertEquals(store.traces.filter((t) => t.kind === "safety").length, 1);
  assertEquals(store.messages.map((m) => m.role), ["user", "bot"]);
});

Deno.test("core: обычное сообщение идёт в агента, сбрасывает неотвеченные", async () => {
  const { store, llm, deps, person } = await setup([{ content: "Здорово! Что дальше?" }]);
  const out = await handleUserMessage(person.id, "привет", "telegram", deps);
  assertEquals(out.replies, ["Здорово! Что дальше?"]);
  assertEquals(llm.requests.length, 1);
  const p = await store.person(person.id);
  assertEquals(p.unanswered_checkins, 0);
  assert(p.last_user_msg_at && p.last_bot_msg_at);
  assert(store.checkins[0].replied_at);
  assertEquals(p.risk_flag, "none");
});

Deno.test("core: ответ после паузы чек-инов снова назначает чек-ин", async () => {
  const now = new Date("2026-12-10T12:00:00Z");
  const { store, deps, person } = await setup([{ content: "Рада вас слышать!" }]);
  await handleUserMessage(person.id, "я тут", "telegram", { ...deps, now: () => now });
  assertEquals((await store.person(person.id)).next_checkin_at, "2026-12-17T12:00:00.000Z");
});

Deno.test("core: ошибка LLM — заготовка и trace llm_error", async () => {
  const { store, deps, person } = await setup();
  const out = await handleUserMessage(person.id, "привет", "telegram", deps);
  assertEquals(out.replies, [LLM_FALLBACK]);
  const t = store.traces.find((t) => t.kind === "llm_error")!;
  assertEquals(t.validation, "error");
});

Deno.test("core: flag_curator от агента поднимает риск", async () => {
  const { store, deps, person } = await setup([
    { tool_calls: [{ id: "c1", name: "flag_curator", arguments: '{"reason":"злится","priority":2}' }] },
    { content: "Передал куратору." },
  ]);
  await handleUserMessage(person.id, "это всё бесполезно", "telegram", deps);
  const p = await store.person(person.id);
  assertEquals(p.risk_score, 15);
  assert(p.risk_reasons.includes("Негативные сообщения за неделю"));
});

Deno.test("core: startPerson — приветствие и предложение целей", async () => {
  const store = new MemoryStore();
  const llm = new MockLLM([{ content: "Предлагаю две цели. Подходят?" }]);
  const { person, replies } = await startPerson("web", "r-anna", { web_session: "abc" }, {
    store,
    llm,
    now: () => new Date(),
  });
  assertEquals(person.onboarding, "goals_proposed");
  assertEquals(person.web_session, "abc");
  assertEquals(replies.length, 2);
  assert(replies[0].includes("Анна"));
  assertEquals(replies[1], "Предлагаю две цели. Подходят?");
  assertEquals(store.messages.filter((m) => m.role === "bot").length, 2);
});

Deno.test("core: startPerson без LLM — шаблон целей из плана", async () => {
  const store = new MemoryStore();
  const { replies } = await startPerson("web", "r-anna", {}, { store, llm: new MockLLM(), now: () => new Date() });
  assert(replies[1].includes(reportById("r-anna")!.actionPlan[0].title));
  assert(!/\bs\d\b/.test(replies[1]));
  assertEquals(store.traces[0].kind, "llm_error");
});
