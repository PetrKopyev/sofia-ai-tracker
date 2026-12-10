import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { REPORTS } from "./reports_data.ts";
import type { Alert, Channel, Checkin, Goal, Message, Person, Report, Step, StepStatus, Trace } from "./types.ts";

export type DB = SupabaseClient;
export type Config = { demoMode: boolean; intervalMinutes: number; liveIntervalMinutes: number };

export function db(): DB {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });
}

export class UniqueViolation extends Error {}

export function must<T>({ data, error }: { data: T; error: { message: string } | null }): NonNullable<T> {
  if (error) throw new Error(error.message);
  return data as NonNullable<T>;
}

export async function getConfig(sb: DB): Promise<Config> {
  const rows = must(await sb.from("app_config").select("key, value"));
  const map = new Map(rows.map((r) => [r.key, r.value]));
  return {
    demoMode: map.get("demo_mode") === true,
    intervalMinutes: Number(map.get("checkin_interval_minutes")),
    liveIntervalMinutes: Number(map.get("live_checkin_interval_minutes")),
  };
}

const LIVE_MAX_UNANSWERED = 2;
const DEMO_MAX_UNANSWERED = 3;

export function cadence(cfg: Config, p: Pick<Person, "is_demo_seed">): { minutes: number; maxUnanswered: number } {
  return cfg.demoMode && !p.is_demo_seed
    ? { minutes: cfg.liveIntervalMinutes, maxUnanswered: LIVE_MAX_UNANSWERED }
    : { minutes: cfg.intervalMinutes, maxUnanswered: DEMO_MAX_UNANSWERED };
}

export const windowStart = (now: Date, ms: number) => new Date(Math.floor(now.getTime() / ms) * ms).toISOString();

export async function rateHit(sb: DB, key: string, start: string): Promise<number> {
  return must(await sb.rpc("rate_hit", { p_key: key, p_window_start: start })) as number;
}

export async function upsertReports(sb: DB, reports: Report[]): Promise<void> {
  must(await sb.from("reports").upsert(reports.map((r) => ({ id: r.id, data: r }))));
}

export const dayMs = (cfg: Config) => cfg.demoMode ? 10 * 60_000 : 24 * 3_600_000;
export const hourMs = (cfg: Config) => dayMs(cfg) / 24;
export const shift = (d: Date, ms: number) => new Date(d.getTime() + ms).toISOString();

export function reportById(id: string): Report | undefined {
  return REPORTS.find((r) => r.id === id);
}

export type NewPerson =
  & Pick<Person, "report_id" | "display_name" | "channel" | "onboarding" | "renewal_at">
  & Partial<Omit<Person, "id">>;
export type NewTrace =
  & Pick<Trace, "person_id" | "kind" | "validation">
  & Partial<Pick<Trace, "message_id" | "tool" | "args" | "reason" | "result">>;
export type GoalInput = { title: string; due_at: string; steps: { plan_step_id: string; title: string }[] };
export type StepInput = { plan_step_id: string; title: string; status: StepStatus; blocker: string | null };
export type TraceFilter = { kind: Trace["kind"]; tool?: string; validation?: Trace["validation"] };

export interface Store {
  config(): Promise<Config>;
  person(id: string): Promise<Person>;
  personByChat(chatId: number): Promise<Person | null>;
  createPerson(p: NewPerson): Promise<Person>;
  updatePerson(id: string, patch: Partial<Person>): Promise<void>;
  deletePerson(id: string): Promise<void>;
  goals(personId: string): Promise<Goal[]>;
  steps(personId: string): Promise<Step[]>;
  replaceGoals(personId: string, goals: GoalInput[]): Promise<void>;
  upsertStep(personId: string, s: StepInput): Promise<void>;
  recentMessages(personId: string, limit: number): Promise<Message[]>;
  addMessage(personId: string, role: Message["role"], text: string, channel: Channel): Promise<number>;
  addTrace(t: NewTrace): Promise<void>;
  countTraces(personId: string, f: TraceFilter, since: string): Promise<number>;
  addAlert(personId: string, reason: string, priority: number, draft: string | null): Promise<number>;
  latestNewAlert(personId: string): Promise<Alert | null>;
  setAlertDraft(id: number, draft: string): Promise<void>;
  updateAlert(id: number, patch: Partial<Pick<Alert, "reason" | "priority" | "draft">>): Promise<void>;
  markCheckinReplied(personId: string, at: string): Promise<void>;
  dueCheckins(now: string, limit: number): Promise<Pick<Person, "id" | "next_checkin_at" | "is_demo_seed">[]>;
  claimCheckin(id: string, expected: string, next: string): Promise<Person | null>;
  lastCheckin(personId: string, kind: Checkin["kind"]): Promise<Checkin | null>;
  addCheckin(personId: string, kind: Checkin["kind"]): Promise<void>;
  upsertReport(r: Report): Promise<void>;
  rateHit(key: string, windowStart: string): Promise<number>;
  lockPerson(id: string, now: string, until: string): Promise<boolean>;
  unlockPerson(id: string, until: string): Promise<void>;
}

export class SupabaseStore implements Store {
  constructor(private sb: DB) {}

  config() {
    return getConfig(this.sb);
  }

  async person(id: string): Promise<Person> {
    return must(await this.sb.from("people").select().eq("id", id).single());
  }

  async personByChat(chatId: number): Promise<Person | null> {
    return must(await this.sb.from("people").select().eq("tg_chat_id", chatId).maybeSingle());
  }

  async createPerson(p: NewPerson): Promise<Person> {
    return must(await this.sb.from("people").insert(p).select().single());
  }

  async updatePerson(id: string, patch: Partial<Person>) {
    must(await this.sb.from("people").update(patch).eq("id", id));
  }

  async deletePerson(id: string) {
    must(await this.sb.from("people").delete().eq("id", id));
  }

  async goals(personId: string): Promise<Goal[]> {
    return must(await this.sb.from("goals").select().eq("person_id", personId).order("created_at"));
  }

  async steps(personId: string): Promise<Step[]> {
    return must(await this.sb.from("steps").select().eq("person_id", personId).order("plan_step_id"));
  }

  async replaceGoals(personId: string, goals: GoalInput[]) {
    must(await this.sb.from("steps").delete().eq("person_id", personId));
    must(await this.sb.from("goals").delete().eq("person_id", personId));
    const rows: { id: string }[] = must(
      await this.sb.from("goals").insert(goals.map((g) => ({ person_id: personId, title: g.title, due_at: g.due_at })))
        .select("id"),
    );
    must(
      await this.sb.from("steps").insert(
        goals.flatMap((g, i) => g.steps.map((s) => ({ person_id: personId, goal_id: rows[i].id, ...s }))),
      ),
    );
  }

  async upsertStep(personId: string, s: StepInput) {
    must(await this.sb.from("steps").upsert({ person_id: personId, ...s }, { onConflict: "person_id,plan_step_id" }));
  }

  async recentMessages(personId: string, limit: number): Promise<Message[]> {
    const rows: Message[] = must(
      await this.sb.from("messages").select().eq("person_id", personId).order("id", { ascending: false }).limit(limit),
    );
    return rows.reverse();
  }

  async addMessage(personId: string, role: Message["role"], text: string, channel: Channel): Promise<number> {
    const row = must(
      await this.sb.from("messages").insert({ person_id: personId, role, text, channel }).select("id").single(),
    );
    return row.id;
  }

  async addTrace(t: NewTrace) {
    must(await this.sb.from("agent_traces").insert(t));
  }

  async countTraces(personId: string, f: TraceFilter, since: string): Promise<number> {
    let q = this.sb.from("agent_traces").select("id", { count: "exact", head: true })
      .eq("person_id", personId).eq("kind", f.kind).gte("created_at", since);
    if (f.tool) q = q.eq("tool", f.tool);
    if (f.validation) q = q.eq("validation", f.validation);
    const { count, error } = await q;
    if (error) throw new Error(error.message);
    return count ?? 0;
  }

  async addAlert(personId: string, reason: string, priority: number, draft: string | null): Promise<number> {
    const res = await this.sb.from("curator_alerts").insert({ person_id: personId, reason, priority, draft }).select("id")
      .single();
    if (res.error?.code === "23505") throw new UniqueViolation(res.error.message);
    return must(res).id;
  }

  async latestNewAlert(personId: string): Promise<Alert | null> {
    return must(
      await this.sb.from("curator_alerts").select().eq("person_id", personId).eq("status", "new")
        .order("priority", { ascending: false }).order("id", { ascending: false }).limit(1).maybeSingle(),
    );
  }

  async setAlertDraft(id: number, draft: string) {
    must(await this.sb.from("curator_alerts").update({ draft }).eq("id", id));
  }

  async markCheckinReplied(personId: string, at: string) {
    must(await this.sb.from("checkins").update({ replied_at: at }).eq("person_id", personId).is("replied_at", null));
  }

  async updateAlert(id: number, patch: Partial<Pick<Alert, "reason" | "priority" | "draft">>) {
    must(await this.sb.from("curator_alerts").update(patch).eq("id", id));
  }

  async dueCheckins(now: string, limit: number): Promise<Pick<Person, "id" | "next_checkin_at" | "is_demo_seed">[]> {
    return must(
      await this.sb.from("people").select("id, next_checkin_at, is_demo_seed").eq("onboarding", "active").lte("next_checkin_at", now)
        .order("next_checkin_at").limit(limit),
    );
  }

  async claimCheckin(id: string, expected: string, next: string): Promise<Person | null> {
    return must(
      await this.sb.from("people").update({ next_checkin_at: next }).eq("id", id).eq("next_checkin_at", expected)
        .select().maybeSingle(),
    );
  }

  async lastCheckin(personId: string, kind: Checkin["kind"]): Promise<Checkin | null> {
    return must(
      await this.sb.from("checkins").select().eq("person_id", personId).eq("kind", kind)
        .order("id", { ascending: false }).limit(1).maybeSingle(),
    );
  }

  async addCheckin(personId: string, kind: Checkin["kind"]) {
    must(await this.sb.from("checkins").insert({ person_id: personId, kind }));
  }

  upsertReport(r: Report) {
    return upsertReports(this.sb, [r]);
  }

  rateHit(key: string, windowStart: string) {
    return rateHit(this.sb, key, windowStart);
  }

  async lockPerson(id: string, now: string, until: string): Promise<boolean> {
    const row = must(
      await this.sb.from("people").update({ busy_until: until }).eq("id", id)
        .or(`busy_until.is.null,busy_until.lt.${now}`).select("id").maybeSingle(),
    );
    return row !== null;
  }

  async unlockPerson(id: string, until: string) {
    must(await this.sb.from("people").update({ busy_until: null }).eq("id", id).eq("busy_until", until));
  }
}
