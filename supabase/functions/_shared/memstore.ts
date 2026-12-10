import { type Config, type GoalInput, type NewPerson, type NewTrace, type StepInput, type Store, type TraceFilter, UniqueViolation } from "./db.ts";
import type { Alert, Channel, Checkin, Goal, Message, Person, Report, Step, Trace } from "./types.ts";

export class MemoryStore implements Store {
  people: Person[] = [];
  goalRows: Goal[] = [];
  stepRows: Step[] = [];
  messages: Message[] = [];
  traces: Trace[] = [];
  alerts: Alert[] = [];
  checkins: Checkin[] = [];
  reports: Report[] = [];
  rates = new Map<string, number>();
  private seq = 0;

  constructor(public cfg: Config = { demoMode: false, intervalMinutes: 10080, liveIntervalMinutes: 10 }) {}

  private now = () => new Date().toISOString();

  config() {
    return Promise.resolve(this.cfg);
  }

  person(id: string) {
    return Promise.resolve(this.people.find((p) => p.id === id)!);
  }

  personByChat(chatId: number) {
    return Promise.resolve(this.people.find((p) => p.tg_chat_id === chatId) ?? null);
  }

  createPerson(p: NewPerson) {
    const person: Person = {
      id: `p${++this.seq}`,
      tg_chat_id: null,
      web_session: null,
      next_checkin_at: null,
      last_user_msg_at: null,
      last_bot_msg_at: null,
      unanswered_checkins: 0,
      risk_score: 0,
      risk_flag: "none",
      risk_reasons: [],
      risk_positives: [],
      is_demo_seed: false,
      busy_until: null,
      tg_name: null,
      created_at: this.now(),
      ...p,
    };
    this.people.push(person);
    return Promise.resolve({ ...person });
  }

  async updatePerson(id: string, patch: Partial<Person>) {
    Object.assign(await this.person(id), patch);
  }

  deletePerson(id: string) {
    this.people = this.people.filter((p) => p.id !== id);
    return Promise.resolve();
  }

  goals(personId: string) {
    return Promise.resolve(this.goalRows.filter((g) => g.person_id === personId));
  }

  steps(personId: string) {
    return Promise.resolve(this.stepRows.filter((s) => s.person_id === personId).map((s) => ({ ...s })));
  }

  replaceGoals(personId: string, goals: GoalInput[]) {
    this.goalRows = this.goalRows.filter((g) => g.person_id !== personId);
    this.stepRows = this.stepRows.filter((s) => s.person_id !== personId);
    for (const g of goals) {
      const goal: Goal = { id: `g${++this.seq}`, person_id: personId, title: g.title, due_at: g.due_at, created_at: this.now() };
      this.goalRows.push(goal);
      for (const s of g.steps) {
        this.stepRows.push({
          id: `s${++this.seq}`,
          person_id: personId,
          goal_id: goal.id,
          ...s,
          status: "todo",
          blocker: null,
          updated_at: this.now(),
        });
      }
    }
    return Promise.resolve();
  }

  upsertStep(personId: string, s: StepInput) {
    const row = this.stepRows.find((r) => r.person_id === personId && r.plan_step_id === s.plan_step_id);
    if (row) Object.assign(row, s, { updated_at: this.now() });
    else this.stepRows.push({ id: `s${++this.seq}`, person_id: personId, goal_id: null, ...s, updated_at: this.now() });
    return Promise.resolve();
  }

  recentMessages(personId: string, limit: number) {
    return Promise.resolve(this.messages.filter((m) => m.person_id === personId).slice(-limit));
  }

  addMessage(personId: string, role: Message["role"], text: string, channel: Channel) {
    const id = ++this.seq;
    this.messages.push({ id, person_id: personId, role, text, channel, created_at: this.now() });
    return Promise.resolve(id);
  }

  addTrace(t: NewTrace) {
    this.traces.push({
      id: ++this.seq,
      message_id: null,
      tool: null,
      args: null,
      reason: null,
      result: null,
      created_at: this.now(),
      ...t,
    });
    return Promise.resolve();
  }

  countTraces(personId: string, f: TraceFilter, since: string) {
    return Promise.resolve(
      this.traces.filter((t) =>
        t.person_id === personId && t.kind === f.kind && t.created_at >= since &&
        (!f.tool || t.tool === f.tool) && (!f.validation || t.validation === f.validation)
      ).length,
    );
  }

  addAlert(personId: string, reason: string, priority: number, draft: string | null) {
    if (this.alerts.some((a) => a.person_id === personId && a.status === "new")) {
      return Promise.reject(new UniqueViolation("curator_alerts_one_new"));
    }
    const id = ++this.seq;
    this.alerts.push({
      id,
      person_id: personId,
      reason,
      priority,
      draft,
      status: "new",
      created_at: this.now(),
      resolved_at: null,
    });
    return Promise.resolve(id);
  }

  latestNewAlert(personId: string): Promise<Alert | null> {
    const open = this.alerts.filter((a) => a.person_id === personId && a.status === "new")
      .sort((a, b) => b.priority - a.priority || b.id - a.id);
    return Promise.resolve(open[0] ?? null);
  }

  setAlertDraft(id: number, draft: string) {
    this.alerts.find((a) => a.id === id)!.draft = draft;
    return Promise.resolve();
  }

  markCheckinReplied(personId: string, at: string) {
    for (const c of this.checkins) if (c.person_id === personId && !c.replied_at) c.replied_at = at;
    return Promise.resolve();
  }

  updateAlert(id: number, patch: Partial<Pick<Alert, "reason" | "priority" | "draft">>) {
    Object.assign(this.alerts.find((a) => a.id === id)!, patch);
    return Promise.resolve();
  }

  dueCheckins(now: string, limit: number) {
    return Promise.resolve(
      this.people.filter((p) => p.onboarding === "active" && p.next_checkin_at && p.next_checkin_at <= now)
        .sort((a, b) => a.next_checkin_at!.localeCompare(b.next_checkin_at!)).slice(0, limit)
        .map((p) => ({ id: p.id, next_checkin_at: p.next_checkin_at, is_demo_seed: p.is_demo_seed })),
    );
  }

  claimCheckin(id: string, expected: string, next: string) {
    const p = this.people.find((p) => p.id === id && p.next_checkin_at === expected);
    if (p) p.next_checkin_at = next;
    return Promise.resolve(p ? { ...p } : null);
  }

  lastCheckin(personId: string, kind: Checkin["kind"]) {
    return Promise.resolve(this.checkins.filter((c) => c.person_id === personId && c.kind === kind).at(-1) ?? null);
  }

  addCheckin(personId: string, kind: Checkin["kind"]) {
    this.checkins.push({ id: ++this.seq, person_id: personId, kind, sent_at: this.now(), replied_at: null });
    return Promise.resolve();
  }

  upsertReport(r: Report) {
    this.reports = [...this.reports.filter((x) => x.id !== r.id), r];
    return Promise.resolve();
  }

  rateHit(key: string, windowStart: string) {
    const k = `${key}|${windowStart}`;
    const count = (this.rates.get(k) ?? 0) + 1;
    this.rates.set(k, count);
    return Promise.resolve(count);
  }

  lockPerson(id: string, now: string, until: string) {
    const p = this.people.find((p) => p.id === id)!;
    if (p.busy_until && p.busy_until >= now) return Promise.resolve(false);
    p.busy_until = until;
    return Promise.resolve(true);
  }

  unlockPerson(id: string, until: string) {
    const p = this.people.find((p) => p.id === id)!;
    if (p.busy_until === until) p.busy_until = null;
    return Promise.resolve();
  }
}
