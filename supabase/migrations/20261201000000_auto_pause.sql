-- =====================================================================
-- Update 6: a running task pauses by itself when the member's laptop is
-- closed or goes to sleep (or the app loses its connection). When the
-- member is back, the app plays a siren and asks them to resume.
-- There is still no manual pause button.
-- Run AFTER the earlier migrations. Safe to run more than once.
-- =====================================================================

alter table public.tasks add column if not exists auto_paused_at timestamptz;

-- Internal: stop the timer and keep the time worked up to p_cutoff (the last
-- moment the app was seen alive), so time asleep is not counted.
create or replace function public.pause_task_at(p_task_id uuid, p_cutoff timestamptz)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.tasks set
    worked_seconds = worked_seconds
      + greatest(0, extract(epoch from (least(coalesce(p_cutoff, now()), now()) - started_at)))::integer,
    started_at     = null,
    auto_paused_at = now()
  where id = p_task_id and started_at is not null;
end;
$$;
revoke execute on function public.pause_task_at(uuid, timestamptz) from public, anon, authenticated;

-- Called by the app right after it wakes up. It pauses the member's running
-- task only if the server really has not heard from their app for 2 minutes.
create or replace function public.pause_after_sleep()
returns boolean language plpgsql security definer set search_path = public as $$
declare
  t public.tasks;
  last_seen timestamptz;
begin
  if not public.is_active_user() then
    return false;
  end if;
  select * into t from public.tasks
  where user_id = auth.uid() and started_at is not null and status::text in ('pending', 'overdue')
  for update;
  if not found then
    return false;
  end if;
  select max(last_seen_at) into last_seen from public.app_tabs where user_id = auth.uid();
  last_seen := coalesce(last_seen, t.started_at);
  if last_seen > now() - interval '120 seconds' then
    return false;
  end if;
  perform public.pause_task_at(t.id, last_seen);
  return true;
end;
$$;
revoke execute on function public.pause_after_sleep() from public, anon;
grant execute on function public.pause_after_sleep() to authenticated;

-- Scheduled: pause running tasks whose owner has an open tab that has gone
-- silent (laptop closed, asleep or offline). A tab that was actually closed
-- is handled by discard_abandoned_tasks instead.
create or replace function public.auto_pause_stale_tasks()
returns integer language plpgsql security definer set search_path = public as $$
declare
  r record;
  n integer := 0;
begin
  for r in
    select t.id, (select max(a.last_seen_at) from public.app_tabs a where a.user_id = t.user_id) as seen
    from public.tasks t
    where t.started_at is not null
      and t.status::text in ('pending', 'overdue')
      and exists (
        select 1 from public.app_tabs a
        where a.user_id = t.user_id and a.closed_at is null and a.last_seen_at > now() - interval '1 day'
      )
      and not exists (
        select 1 from public.app_tabs a
        where a.user_id = t.user_id and a.closed_at is null and a.last_seen_at > now() - interval '120 seconds'
      )
  loop
    perform public.pause_task_at(r.id, r.seen);
    n := n + 1;
  end loop;
  return n;
end;
$$;
revoke execute on function public.auto_pause_stale_tasks() from public, anon, authenticated;

-- Starting (or resuming) a task clears any "paused automatically" marker.
create or replace function public.start_task(p_task_id uuid)
returns public.tasks language plpgsql security definer set search_path = public as $$
declare t public.tasks;
begin
  if not public.is_active_user() then
    raise exception 'Your account is not active.';
  end if;
  select * into t from public.tasks where id = p_task_id for update;
  if not found or t.user_id <> auth.uid() then
    raise exception 'Task not found.';
  end if;
  if t.status::text not in ('pending', 'overdue') then
    raise exception 'This task cannot be started.';
  end if;
  if t.started_at is not null then
    return t;
  end if;
  if exists (select 1 from public.tasks where user_id = auth.uid() and started_at is not null) then
    raise exception 'Another task is already running. Complete it first.';
  end if;
  perform public.heartbeat();
  update public.tasks set auto_paused_at = null
  where user_id = auth.uid() and auto_paused_at is not null and id <> p_task_id;
  update public.tasks
  set started_at = now(), first_started_at = coalesce(first_started_at, now()), auto_paused_at = null
  where id = p_task_id
  returning * into t;
  return t;
end;
$$;

create or replace function public.run_scheduled_checks()
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.mark_overdue_tasks();
  perform public.auto_pause_stale_tasks();
  perform public.discard_abandoned_tasks();
  perform public.check_no_plan();
  delete from public.app_tabs where last_seen_at < now() - interval '3 days';
end;
$$;
