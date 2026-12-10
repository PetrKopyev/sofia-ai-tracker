alter table public.reports enable row level security;
alter table public.people enable row level security;
alter table public.goals enable row level security;
alter table public.steps enable row level security;
alter table public.messages enable row level security;
alter table public.agent_traces enable row level security;
alter table public.checkins enable row level security;
alter table public.curator_alerts enable row level security;
alter table public.curator_tokens enable row level security;
alter table public.tg_updates enable row level security;
alter table public.web_rate enable row level security;
alter table public.app_config enable row level security;
alter table public.schema_migrations enable row level security;

revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema public from anon, authenticated, public;

alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated, public;
