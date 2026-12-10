import { assertEquals } from "jsr:@std/assert@1";
import { computeRisk, queuePriority, type RiskInput } from "./risk.ts";

const base: RiskInput = {
  unanswered_checkins: 0,
  hours_since_user_msg: 1,
  stuck_steps: 0,
  done_steps: 0,
  total_steps: 6,
  negative_flags_7d: 0,
  crisis: false,
};
const risk = (o: Partial<RiskInput>) => computeRisk({ ...base, ...o });

Deno.test("без факторов риска нет", () => {
  assertEquals(risk({}), { score: 0, flag: "none", reasons: [], positives: [] });
});

Deno.test("кризис: 100 и red", () => {
  const r = risk({ crisis: true });
  assertEquals([r.score, r.flag], [100, "red"]);
});

Deno.test("неотвеченные чек-ины: +20 каждый, максимум 60", () => {
  assertEquals(risk({ unanswered_checkins: 1 }).score, 20);
  assertEquals(risk({ unanswered_checkins: 2 }).score, 40);
  assertEquals(risk({ unanswered_checkins: 3 }).score, 60);
  assertEquals(risk({ unanswered_checkins: 7 }).score, 60);
});

Deno.test("молчание: порог строго больше 72 часов", () => {
  assertEquals(risk({ hours_since_user_msg: 72 }).score, 0);
  assertEquals(risk({ hours_since_user_msg: 72.5 }).score, 15);
});

Deno.test("застрявшие шаги: +10 каждый, максимум 20", () => {
  assertEquals(risk({ stuck_steps: 1 }).score, 10);
  assertEquals(risk({ stuck_steps: 2 }).score, 20);
  assertEquals(risk({ stuck_steps: 5 }).score, 20);
});

Deno.test("негатив: +15", () => {
  assertEquals(risk({ negative_flags_7d: 1 }).score, 15);
  assertEquals(risk({ negative_flags_7d: 4 }).score, 15);
});

Deno.test("прогресс ≥50%: -10, но не ниже нуля", () => {
  assertEquals(risk({ done_steps: 2 }).score, 0);
  assertEquals(risk({ done_steps: 3 }).score, 0);
  assertEquals(risk({ done_steps: 3, unanswered_checkins: 1 }).score, 10);
  assertEquals(risk({ done_steps: 2, unanswered_checkins: 1 }).score, 20);
  assertEquals(risk({ done_steps: 0, total_steps: 0 }).score, 0);
});

Deno.test("флаги: 45 yellow, 60 red, 75 red", () => {
  assertEquals(risk({ unanswered_checkins: 1, stuck_steps: 1, negative_flags_7d: 1 }).score, 45);
  assertEquals(risk({ unanswered_checkins: 1, stuck_steps: 1, negative_flags_7d: 1 }).flag, "yellow");
  assertEquals(risk({ unanswered_checkins: 3 }).flag, "red");
  assertEquals(risk({ unanswered_checkins: 2, hours_since_user_msg: 100, negative_flags_7d: 1 }).score, 70);
});

Deno.test("границы: ровно 30 — yellow; ровно 29 — none", () => {
  assertEquals(risk({ unanswered_checkins: 1, stuck_steps: 1 }).score, 30);
  assertEquals(risk({ unanswered_checkins: 1, stuck_steps: 1 }).flag, "yellow");
  assertEquals(risk({ unanswered_checkins: 1, stuck_steps: 1, done_steps: 3 }).flag, "none");
});

Deno.test("потолок 100", () => {
  const r = risk({ unanswered_checkins: 9, hours_since_user_msg: 500, stuck_steps: 9, negative_flags_7d: 3 });
  assertEquals(r.score, 100);
});

Deno.test("причины перечислены", () => {
  assertEquals(risk({ unanswered_checkins: 2, stuck_steps: 1 }).reasons.length, 2);
});

Deno.test("прогресс — в positives, не в причинах риска", () => {
  const r = risk({ done_steps: 3, unanswered_checkins: 1 });
  assertEquals(r.reasons, ["Неотвеченных чек-инов: 1"]);
  assertEquals(r.positives, ["Больше половины плана выполнено"]);
  assertEquals(risk({ crisis: true, done_steps: 4 }).positives, ["Больше половины плана выполнено"]);
});

Deno.test("приоритет очереди: 0 и 1 день берутся как 1", () => {
  assertEquals(queuePriority(50, 0), 550);
  assertEquals(queuePriority(50, 1), 550);
  assertEquals(queuePriority(50, 10), 100);
  assertEquals(queuePriority(0, 3), 0);
});
