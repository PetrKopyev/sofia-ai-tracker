import { runAgent } from "./agent.ts";
import { dayMs, db, hourMs, reportById, shift, type Store, SupabaseStore } from "./db.ts";
import { type LLM, makeLLM } from "./llm.ts";
import { crisisDraft, goalsFallback, greeting, LLM_FALLBACK } from "./prompts.ts";
import { computeRisk, type RiskResult } from "./risk.ts";
import { check, SAFETY_REPLY } from "./safety.ts";
import type { Channel, Person } from "./types.ts";

export type Deps = { store: Store; llm: LLM; now: () => Date };
export type Reply = { replies: string[]; buttons?: { text: string; data: string }[][] };

export const defaultDeps = (): Deps => ({ store: new SupabaseStore(db()), llm: makeLLM(), now: () => new Date() });

const HISTORY = 12;
const RENEWAL_DAYS = 20;

export async function recomputeRisk(store: Store, personId: string, now: Date): Promise<RiskResult> {
  const cfg = await store.config();
  const person = await store.person(personId);
  const steps = await store.steps(personId);
  const weekAgo = shift(now, -7 * dayMs(cfg));
  const negative = await store.countTraces(personId, { kind: "tool", tool: "flag_curator", validation: "ok" }, weekAgo);
  const crisis = await store.countTraces(personId, { kind: "safety" }, weekAgo) > 0;
  const lastUser = new Date(person.last_user_msg_at ?? person.created_at);
  const risk = computeRisk({
    unanswered_checkins: person.unanswered_checkins,
    hours_since_user_msg: (now.getTime() - lastUser.getTime()) / hourMs(cfg),
    stuck_steps: steps.filter((s) => s.status === "stuck").length,
    done_steps: steps.filter((s) => s.status === "done").length,
    total_steps: steps.length,
    negative_flags_7d: negative,
    crisis,
  }, now);
  if (risk.flag !== person.risk_flag) {
    await store.addTrace({ person_id: personId, kind: "risk", validation: "n/a", reason: risk.reasons.join("; "), result: risk });
  }
  await store.updatePerson(personId, { risk_score: risk.score, risk_flag: risk.flag, risk_reasons: risk.reasons });
  return risk;
}

async function botSay(store: Store, person: Person, text: string, channel: Channel, now: Date) {
  await store.addMessage(person.id, "bot", text, channel);
  await store.updatePerson(person.id, { last_bot_msg_at: now.toISOString() });
}

export async function handleUserMessage(
  personId: string,
  text: string,
  channel: Channel,
  deps: Deps = defaultDeps(),
): Promise<Reply> {
  const { store, llm } = deps;
  const now = deps.now();
  const person = await store.person(personId);
  const history = await store.recentMessages(personId, HISTORY);
  const messageId = await store.addMessage(personId, "user", text, channel);
  const cfg = await store.config();
  const patch: Partial<Person> = { last_user_msg_at: now.toISOString(), unanswered_checkins: 0 };
  if (person.onboarding === "active" && !person.next_checkin_at) {
    patch.next_checkin_at = shift(now, cfg.intervalMinutes * 60_000);
  }
  await store.updatePerson(personId, patch);
  Object.assign(person, patch);
  await store.markCheckinReplied(personId, now.toISOString());

  const safety = check(text);
  if (safety.crisis) {
    await store.addTrace({
      person_id: personId,
      message_id: messageId,
      kind: "safety",
      validation: "n/a",
      reason: `кризисная фраза: ${safety.matched}`,
    });
    await store.addAlert(personId, "Кризисное сообщение", 100, crisisDraft(person.display_name));
    await botSay(store, person, SAFETY_REPLY, channel, now);
    await recomputeRisk(store, personId, now);
    return { replies: [SAFETY_REPLY] };
  }

  const report = reportById(person.report_id!)!;
  let reply: string;
  try {
    reply = await runAgent({
      store,
      person,
      report,
      cfg,
      now,
      messageId,
      calls: 0,
      doneMarked: 0,
      goals: await store.goals(personId),
      steps: await store.steps(personId),
      history,
    }, text, llm);
  } catch (e) {
    await store.addTrace({
      person_id: personId,
      message_id: messageId,
      kind: "llm_error",
      validation: "error",
      reason: e instanceof Error ? e.message : String(e),
    });
    reply = LLM_FALLBACK;
  }
  await botSay(store, person, reply, channel, now);
  await recomputeRisk(store, personId, now);
  return { replies: [reply] };
}

export async function startPerson(
  channel: Channel,
  reportId: string,
  ids: { tg_chat_id?: number; web_session?: string },
  deps: Deps = defaultDeps(),
): Promise<{ person: Person; replies: string[] }> {
  const { store, llm } = deps;
  const now = deps.now();
  const cfg = await store.config();
  const report = reportById(reportId)!;
  const person = await store.createPerson({
    report_id: report.id,
    display_name: report.person.name,
    channel,
    onboarding: "goals_proposed",
    renewal_at: shift(now, RENEWAL_DAYS * dayMs(cfg)),
    ...ids,
  });
  const hello = greeting(report);
  await botSay(store, person, hello, channel, now);
  let proposal: string;
  try {
    proposal = await runAgent({
      store,
      person,
      report,
      cfg,
      now,
      messageId: null,
      calls: 0,
      doneMarked: 0,
      goals: [],
      steps: [],
      history: [],
    }, null, llm);
  } catch (e) {
    await store.addTrace({
      person_id: person.id,
      kind: "llm_error",
      validation: "error",
      reason: e instanceof Error ? e.message : String(e),
    });
    proposal = goalsFallback(report);
  }
  await botSay(store, person, proposal, channel, now);
  return { person, replies: [hello, proposal] };
}
