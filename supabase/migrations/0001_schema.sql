create table public.reports (
  id text primary key,
  data jsonb not null,
  created_at timestamptz not null default now()
);

create table public.people (
  id uuid primary key default gen_random_uuid(),
  report_id text references public.reports,
  display_name text not null,
  channel text check (channel in ('telegram', 'web')),
  tg_chat_id bigint unique,
  web_session text unique,
  onboarding text not null default 'new' check (onboarding in ('new', 'goals_proposed', 'active')),
  renewal_at timestamptz not null,
  next_checkin_at timestamptz,
  last_user_msg_at timestamptz,
  last_bot_msg_at timestamptz,
  unanswered_checkins int not null default 0,
  risk_score int not null default 0,
  risk_flag text not null default 'none' check (risk_flag in ('none', 'yellow', 'red')),
  risk_reasons jsonb not null default '[]',
  is_demo_seed bool not null default false,
  created_at timestamptz not null default now()
);
create index people_next_checkin_at_idx on public.people (next_checkin_at);
create index people_report_id_idx on public.people (report_id);

create table public.goals (
  id uuid primary key default gen_random_uuid(),
  person_id uuid not null references public.people on delete cascade,
  title text,
  due_at timestamptz,
  created_at timestamptz not null default now()
);
create index goals_person_id_idx on public.goals (person_id);

create table public.steps (
  id uuid primary key default gen_random_uuid(),
  person_id uuid not null references public.people on delete cascade,
  goal_id uuid references public.goals on delete set null,
  plan_step_id text,
  title text,
  status text not null default 'todo' check (status in ('todo', 'doing', 'done', 'stuck')),
  blocker text,
  updated_at timestamptz not null default now(),
  unique (person_id, plan_step_id)
);
create index steps_goal_id_idx on public.steps (goal_id);

create function public.set_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger steps_set_updated_at before update on public.steps
for each row execute function public.set_updated_at();

create table public.messages (
  id bigserial primary key,
  person_id uuid not null references public.people on delete cascade,
  role text not null check (role in ('user', 'bot', 'curator', 'system')),
  text text,
  channel text,
  created_at timestamptz not null default now()
);
create index messages_person_id_idx on public.messages (person_id, created_at);

create table public.agent_traces (
  id bigserial primary key,
  person_id uuid not null references public.people on delete cascade,
  message_id bigint,
  kind text not null check (kind in ('tool', 'safety', 'llm_error', 'risk')),
  tool text,
  args jsonb,
  validation text check (validation in ('ok', 'rejected', 'error', 'n/a')),
  reason text,
  result jsonb,
  created_at timestamptz not null default now()
);
create index agent_traces_person_id_idx on public.agent_traces (person_id, created_at);

create table public.checkins (
  id bigserial primary key,
  person_id uuid not null references public.people on delete cascade,
  kind text not null check (kind in ('weekly', 'renewal_summary')),
  sent_at timestamptz not null default now(),
  replied_at timestamptz
);
create index checkins_person_id_idx on public.checkins (person_id, sent_at);

create table public.curator_alerts (
  id bigserial primary key,
  person_id uuid not null references public.people on delete cascade,
  reason text,
  priority int,
  draft text,
  status text not null default 'new' check (status in ('new', 'sent', 'dismissed')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create index curator_alerts_person_id_idx on public.curator_alerts (person_id);
create index curator_alerts_status_idx on public.curator_alerts (status);

create table public.curator_tokens (
  id bigserial primary key,
  token_hash text unique not null,
  label text,
  expires_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.tg_updates (
  update_id bigint primary key,
  received_at timestamptz not null default now()
);

create table public.web_rate (
  session text,
  window_start timestamptz,
  count int not null default 0,
  primary key (session, window_start)
);

create table public.app_config (
  key text primary key,
  value jsonb
);

insert into public.app_config (key, value) values
  ('demo_mode', 'true'),
  ('checkin_interval_minutes', '3');
