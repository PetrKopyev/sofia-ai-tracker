update public.curator_alerts a
set status = 'dismissed', resolved_at = now()
where a.status = 'new'
  and exists (
    select 1 from public.curator_alerts b
    where b.person_id = a.person_id and b.status = 'new'
      and (coalesce(b.priority, 0) > coalesce(a.priority, 0) or (coalesce(b.priority, 0) = coalesce(a.priority, 0) and b.id > a.id))
  );

create unique index curator_alerts_one_new_idx on public.curator_alerts (person_id) where status = 'new';
