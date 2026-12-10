import { raiseAlert } from "./alerts.ts";
import { type Deps, lockPerson, recomputeRisk } from "./core.ts";
import { cadence, type Config, dayMs, reportById, shift, type Store } from "./db.ts";
import {
  allDoneMessage,
  checkinQuestion,
  CURATOR_DRAFT_PROMPT,
  curatorDraft,
  curatorDraftRequest,
  renewalSummary,
} from "./prompts.ts";
import { TelegramError } from "./telegram.ts";
import type { Checkin, Person, RiskFlag, Step } from "./types.ts";

export const BATCH = 20;
const SUMMARY_DAYS = 3;
const PERIOD_DAYS = 30;
const RANK: Record<RiskFlag, number> = { none: 0, yellow: 1, red: 2 };

export type CheckinResult = { alert: boolean; summary: boolean };
export type Send = (person: Person, text: string) => Promise<void>;

export function currentStep(steps: Step[]): Step | null {
  return steps.find((s) => s.status === "doing" || s.status === "stuck") ?? steps.find((s) => s.status === "todo") ??
    null;
}

export function summaryDue(renewalAt: string, now: Date, cfg: Config, last: Checkin | null): boolean {
  const renewal = new Date(renewalAt).getTime();
  if (renewal - now.getTime() > SUMMARY_DAYS * dayMs(cfg)) return false;
  return !last || new Date(last.sent_at).getTime() < renewal - PERIOD_DAYS * dayMs(cfg);
}

export async function claimDue(store: Store, now: Date, cfg: Config): Promise<Person[]> {
  const due = await store.dueCheckins(now.toISOString(), BATCH);
  const claimed = await Promise.all(
    due.map((p) => store.claimCheckin(p.id, p.next_checkin_at!, shift(now, cadence(cfg, p).minutes * 60_000))),
  );
  return claimed.filter((p) => p !== null);
}

async function writeDraft(deps: Deps, person: Person, step: Step | null, cfg: Config, now: Date): Promise<string> {
  const goals = (await deps.store.goals(person.id)).map((g) => g.title);
  const lastUser = new Date(person.last_user_msg_at ?? person.created_at).getTime();
  const silentDays = Math.floor((now.getTime() - lastUser) / dayMs(cfg));
  try {
    const res = await deps.llm.chat([
      { role: "system", content: CURATOR_DRAFT_PROMPT },
      { role: "user", content: curatorDraftRequest(person.display_name, goals, step, silentDays) },
    ]);
    const text = res.content.trim();
    if (!text) throw new Error("пустой черновик");
    return text;
  } catch (e) {
    await deps.store.addTrace({
      person_id: person.id,
      kind: "llm_error",
      validation: "error",
      reason: e instanceof Error ? e.message : String(e),
    });
    return curatorDraft(person.display_name);
  }
}

async function say(store: Store, send: Send, person: Person, text: string, now: Date) {
  await send(person, text);
  await store.addMessage(person.id, "bot", text, person.channel);
  await store.updatePerson(person.id, { last_bot_msg_at: now.toISOString() });
}

export async function checkinPerson(person: Person, deps: Deps, send: Send): Promise<CheckinResult | null> {
  const locked = await lockPerson(deps.store, person.id);
  if (!locked) {
    await deps.store.claimCheckin(person.id, person.next_checkin_at!, deps.now().toISOString());
    return null;
  }
  try {
    return await checkinLocked(person, deps, send);
  } catch (e) {
    if (!(e instanceof TelegramError) || e.status !== 403) throw e;
    console.error("checkin: бот заблокирован, чек-ины остановлены", person.id, e.message);
    await deps.store.updatePerson(person.id, { next_checkin_at: null });
    return null;
  } finally {
    await deps.store.unlockPerson(person.id, locked);
  }
}

async function checkinLocked(person: Person, deps: Deps, send: Send): Promise<CheckinResult> {
  const { store } = deps;
  const now = deps.now();
  const cfg = await store.config();
  const steps = await store.steps(person.id);
  const step = currentStep(steps);
  const prevFlag = person.risk_flag;

  const last = await store.lastCheckin(person.id, "weekly");
  if (last && !last.replied_at) {
    person.unanswered_checkins++;
    await store.updatePerson(person.id, { unanswered_checkins: person.unanswered_checkins });
  }

  const risk = await recomputeRisk(store, person.id, now);
  let alert = false;
  if (RANK[risk.flag] > RANK[prevFlag]) {
    const priority = risk.flag === "red" ? 3 : 2;
    const open = await store.latestNewAlert(person.id);
    const draft = !open || priority >= open.priority ? await writeDraft(deps, person, step, cfg, now) : null;
    alert = (await raiseAlert(store, person.id, risk.reasons.join("; "), priority, draft)).created;
  }

  let summary = false;
  if (summaryDue(person.renewal_at, now, cfg, await store.lastCheckin(person.id, "renewal_summary"))) {
    const done = steps.filter((s) => s.status === "done").map((s) => s.title);
    await say(store, send, person, renewalSummary(done, steps.length, step?.title ?? null), now);
    await store.addCheckin(person.id, "renewal_summary");
    summary = true;
  }

  if (person.unanswered_checkins >= cadence(cfg, person).maxUnanswered) {
    await store.updatePerson(person.id, { next_checkin_at: null });
    return { alert, summary };
  }

  const planned = new Set(steps.map((s) => s.plan_step_id));
  const next = reportById(person.report_id!)!.actionPlan.filter((a) => !planned.has(a.id)).slice(0, 3).map((a) =>
    a.title
  );
  const question = step
    ? checkinQuestion(person.display_name, step, person.unanswered_checkins)
    : allDoneMessage(person.display_name, next);
  await say(store, send, person, question, now);
  await store.addCheckin(person.id, "weekly");
  return { alert, summary };
}
