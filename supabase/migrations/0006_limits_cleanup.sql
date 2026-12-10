alter table public.people
  add column busy_until timestamptz,
  add column tg_name text,
  add column risk_positives jsonb not null default '[]';

create function public.rate_hit(p_key text, p_window_start timestamptz) returns int
language sql security definer set search_path = '' as $$
  insert into public.web_rate (session, window_start, count) values (p_key, p_window_start, 1)
  on conflict (session, window_start) do update set count = public.web_rate.count + 1
  returning count;
$$;
revoke all on function public.rate_hit(text, timestamptz) from public, anon, authenticated;
grant execute on function public.rate_hit(text, timestamptz) to service_role;

insert into public.app_config (key, value) values ('live_checkin_interval_minutes', '10')
on conflict (key) do update set value = excluded.value;

select cron.schedule(
  'daily-cleanup',
  '17 3 * * *',
  $$
  delete from public.people
  where channel = 'web' and not is_demo_seed and coalesce(last_user_msg_at, created_at) < now() - interval '7 days';
  delete from public.tg_updates where received_at < now() - interval '2 days';
  delete from public.web_rate where window_start < now() - interval '1 day';
  $$
);
