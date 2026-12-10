export type Factor = { code: string; name: string; percent: number; low: string; high: string };

export type Report = {
  id: string;
  person: { name: string; age: number; city: string; tariff: "Для себя"; situation: string };
  factors: Factor[];
  strengths: string[];
  values: string[];
  motivation: string[];
  careerProfile: { title: string; fit: number; why: string }[];
  actionPlan: { id: string; title: string; hint: string }[];
  nextSteps: string[];
  behavior: "active" | "fading" | "negative" | "stuck" | "silent" | "new";
  renewalInDays: number;
};

export type Channel = "telegram" | "web";
export type Onboarding = "new" | "goals_proposed" | "active";
export type RiskFlag = "none" | "yellow" | "red";
export type StepStatus = "todo" | "doing" | "done" | "stuck";

export type Person = {
  id: string;
  report_id: string | null;
  display_name: string;
  channel: Channel;
  tg_chat_id: number | null;
  web_session: string | null;
  onboarding: Onboarding;
  renewal_at: string;
  next_checkin_at: string | null;
  last_user_msg_at: string | null;
  last_bot_msg_at: string | null;
  unanswered_checkins: number;
  risk_score: number;
  risk_flag: RiskFlag;
  risk_reasons: string[];
  risk_positives: string[];
  is_demo_seed: boolean;
  busy_until: string | null;
  tg_name: string | null;
  created_at: string;
};

export type Goal = {
  id: string;
  person_id: string;
  title: string;
  due_at: string | null;
  created_at: string;
};

export type Step = {
  id: string;
  person_id: string;
  goal_id: string | null;
  plan_step_id: string;
  title: string;
  status: StepStatus;
  blocker: string | null;
  updated_at: string;
};

export type Message = {
  id: number;
  person_id: string;
  role: "user" | "bot" | "curator" | "system";
  text: string;
  channel: Channel | null;
  created_at: string;
};

export type Alert = {
  id: number;
  person_id: string;
  reason: string;
  priority: number;
  draft: string | null;
  status: "new" | "sent" | "dismissed";
  created_at: string;
  resolved_at: string | null;
};

export type Trace = {
  id: number;
  person_id: string;
  message_id: number | null;
  kind: "tool" | "safety" | "llm_error" | "risk";
  tool: string | null;
  args: Record<string, unknown> | null;
  validation: "ok" | "rejected" | "error" | "n/a";
  reason: string | null;
  result: unknown;
  created_at: string;
};

export type Checkin = {
  id: number;
  person_id: string;
  kind: "weekly" | "renewal_summary";
  sent_at: string;
  replied_at: string | null;
};
