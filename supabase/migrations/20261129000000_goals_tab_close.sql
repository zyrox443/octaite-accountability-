-- =====================================================================
-- Update 5
--  1. A running task is discarded ONLY when the member closes the app tab
--     and does not come back within the allowance set in Settings.
--     A sleeping or switched-off laptop with the tab open no longer
--     discards anything.
--  2. Weekly and monthly goals: members propose, the admin approves, and
--     each day's tasks can count toward them.
-- Run AFTER the earlier migrations. Safe to run more than once.
-- =====================================================================

alter type public.notification_type add value if not exists 'goal_submitted';
alter type public.notification_type add value if not exists 'goal_approved';
alter type public.notification_type add value if not exists 'goal_rejected';

do $$ begin
  create type public.goal_period as enum ('weekly', 'monthly');
exception when duplicate_object then null; end $$;
do $$ begin
  create type public.goal_status as enum ('pending_approval', 'approved', 'rejected');
exception when duplicate_object then null; end $$;

-- ---------------------------------------------------------------------
-- 1. Tab tracking
-- ---------------------------------------------------------------------
create table if not exists public.app_tabs (
  tab_id       uuid primary key,
  user_id      uuid not null references public.profiles (id) on delete cascade,
  opened_at    timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  closed_at    timestamptz
);
create index if not exists app_tabs_user_idx on public.app_tabs (user_id);
alter table public.app_tabs enable row level security;
revoke all on public.app_tabs from anon, authenticated;

-- Called by every open tab every 30 seconds. Each page load has its own
-- tab id; a tab that is seen again is marked open again.
drop function if exists public.heartbeat();
create or replace function public.heartbeat(p_tab_id uuid default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_active_user() then
    return;
  end if;
  insert into public.presence (user_id, last_seen_at) values (auth.uid(), now())
  on conflict (user_id) do update set last_seen_at = now();
  if p_tab_id is not null then
    insert into public.app_tabs (tab_id, user_id) values (p_tab_id, auth.uid())
    on conflict (tab_id) do update set last_seen_at = now(), closed_at = null
      where public.app_tabs.user_id = auth.uid();
  end if;
end;
$$;

-- Called by the browser as a tab is being closed.
create or replace function public.tab_closed(p_tab_id uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  update public.app_tabs set closed_at = now()
  where tab_id = p_tab_id and user_id = auth.uid() and closed_at is null;
end;
$$;

-- Signing out while a task is running discards it straight away.
create or replace function public.discard_my_running_task()
returns void language plpgsql security definer set search_path = public as $$
declare r record;
begin
  for r in
    update public.tasks
    set status = 'discarded'::public.task_status, discarded_at = now(), started_at = null, credited_hours = null
    where user_id = auth.uid() and started_at is not null and status::text in ('pending', 'overdue')
    returning id, title
  loop
    perform public.notify_admins('task_discarded'::public.notification_type, r.id, auth.uid(), 'Task discarded',
      (select full_name from public.profiles where id = auth.uid())
        || ' signed out while "' || r.title || '" was running. The task was discarded.');
  end loop;
end;
$$;

-- A running task is discarded when its owner has NO open tab and the most
-- recent tab was closed longer ago than the allowance in Settings.
-- No heartbeat is needed: a sleeping laptop leaves the tab "open", so
-- nothing is discarded.
create or replace function public.discard_abandoned_tasks()
returns integer language plpgsql security definer set search_path = public as $$
declare
  grace integer := coalesce((select offline_grace_minutes from public.settings where id = 1), 3);
  r record;
  n integer := 0;
begin
  for r in
    update public.tasks t
    set status = 'discarded'::public.task_status, discarded_at = now(), started_at = null, credited_hours = null
    where t.started_at is not null
      and t.status::text in ('pending', 'overdue')
      and not exists (
        select 1 from public.app_tabs a
        where a.user_id = t.user_id and a.closed_at is null and a.last_seen_at > now() - interval '1 day'
      )
      and (select max(a.closed_at) from public.app_tabs a where a.user_id = t.user_id)
          <= now() - make_interval(mins => grace)
    returning t.id, t.user_id, t.title
  loop
    n := n + 1;
    perform public.notify_admins('task_discarded'::public.notification_type, r.id, r.user_id, 'Task discarded',
      (select full_name from public.profiles where id = r.user_id)
        || ' closed the app tab while "' || r.title || '" was running and did not come back in time. The task was discarded.');
    insert into public.notifications (recipient_id, type, task_id, subject_user_id, title, body)
    select r.user_id, 'task_discarded'::public.notification_type, r.id, r.user_id, 'Task discarded',
           '"' || r.title || '" was discarded because the app tab was closed while it was running.'
    where not exists (select 1 from public.profiles where id = r.user_id and role = 'admin');
  end loop;
  return n;
end;
$$;

create or replace function public.run_scheduled_checks()
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.mark_overdue_tasks();
  perform public.discard_abandoned_tasks();
  perform public.check_no_plan();
  delete from public.app_tabs where last_seen_at < now() - interval '3 days';
end;
$$;

-- ---------------------------------------------------------------------
-- 2. Goals
-- ---------------------------------------------------------------------
create table if not exists public.goals (
  id               uuid primary key default gen_random_uuid(),
  user_id          uuid not null references public.profiles (id) on delete cascade,
  period           public.goal_period not null,
  period_start     date not null,
  period_end       date not null,
  title            text not null check (char_length(btrim(title)) between 1 and 200),
  description      text not null default '',
  target_hours     numeric(7,2) not null check (target_hours > 0 and target_hours <= 1000),
  status           public.goal_status not null default 'pending_approval',
  decided_at       timestamptz,
  decided_by       uuid references public.profiles (id) on delete set null,
  rejection_reason text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (user_id, period, period_start)
);
create index if not exists goals_user_idx   on public.goals (user_id);
create index if not exists goals_status_idx on public.goals (status);
create index if not exists goals_end_idx    on public.goals (period_end);

drop trigger if exists goals_updated_at on public.goals;
create trigger goals_updated_at before update on public.goals
  for each row execute function public.set_updated_at();

-- Period dates are always worked out here (weeks run Monday to Sunday).
-- Members can only propose goals for themselves, always start as pending,
-- and can edit only while a goal is pending or rejected.
create or replace function public.goals_guard()
returns trigger language plpgsql set search_path = public as $$
declare
  tz text := public.app_timezone();
  today date := (now() at time zone tz)::date;
  direct boolean := current_user in ('authenticated', 'anon');
begin
  if new.period = 'weekly' then
    new.period_start := date_trunc('week', new.period_start::timestamp)::date;
    new.period_end := new.period_start + 6;
  else
    new.period_start := date_trunc('month', new.period_start::timestamp)::date;
    new.period_end := (new.period_start + interval '1 month' - interval '1 day')::date;
  end if;
  if tg_op = 'UPDATE' then
    new.user_id := old.user_id;
    new.created_at := old.created_at;
  end if;
  if not direct or public.is_admin() then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.user_id is distinct from auth.uid() then
      raise exception 'You can only set goals for yourself.';
    end if;
    if new.period_end < today then
      raise exception 'That period has already ended.';
    end if;
    new.status := 'pending_approval';
    new.decided_at := null; new.decided_by := null; new.rejection_reason := null;
    return new;
  end if;

  if old.status = 'approved' then
    raise exception 'An approved goal can only be changed by the admin.';
  end if;
  new.status := 'pending_approval';
  new.decided_at := null; new.decided_by := null; new.rejection_reason := null;
  if (to_jsonb(new) - 'title' - 'description' - 'target_hours' - 'status' - 'decided_at' - 'decided_by' - 'rejection_reason' - 'updated_at')
     is distinct from
     (to_jsonb(old) - 'title' - 'description' - 'target_hours' - 'status' - 'decided_at' - 'decided_by' - 'rejection_reason' - 'updated_at') then
    raise exception 'You can only change the title, description and target of a goal.';
  end if;
  return new;
end;
$$;
drop trigger if exists goals_guard on public.goals;
create trigger goals_guard before insert or update on public.goals
  for each row execute function public.goals_guard();

-- Tell the admin when a goal is proposed or resubmitted.
create or replace function public.goals_notify()
returns trigger language plpgsql security definer set search_path = public as $$
declare who text;
begin
  if new.status <> 'pending_approval' then return new; end if;
  if tg_op = 'UPDATE' and old.status = 'pending_approval' then return new; end if;
  select full_name into who from public.profiles where id = new.user_id;
  perform public.notify_admins('goal_submitted'::public.notification_type, null, new.user_id, 'Goal to approve',
    who || ' proposed a ' || new.period::text || ' goal: "' || new.title || '" (' || new.target_hours::text || 'h).');
  return new;
end;
$$;
drop trigger if exists goals_notify on public.goals;
create trigger goals_notify after insert or update on public.goals
  for each row execute function public.goals_notify();

create or replace function public.approve_goal(p_goal_id uuid)
returns public.goals language plpgsql security definer set search_path = public as $$
declare g public.goals;
begin
  if not public.is_admin() then
    raise exception 'Only the admin can approve goals.';
  end if;
  update public.goals set status = 'approved', decided_at = now(), decided_by = auth.uid(), rejection_reason = null
  where id = p_goal_id and status = 'pending_approval'
  returning * into g;
  if not found then
    raise exception 'This goal is not awaiting approval.';
  end if;
  insert into public.notifications (recipient_id, type, subject_user_id, title, body)
  values (g.user_id, 'goal_approved'::public.notification_type, g.user_id, 'Goal approved',
          'Your ' || g.period::text || ' goal "' || g.title || '" was approved. Link your daily tasks to it.');
  return g;
end;
$$;

create or replace function public.reject_goal(p_goal_id uuid, p_reason text)
returns public.goals language plpgsql security definer set search_path = public as $$
declare g public.goals;
begin
  if not public.is_admin() then
    raise exception 'Only the admin can reject goals.';
  end if;
  if char_length(btrim(coalesce(p_reason, ''))) = 0 then
    raise exception 'A reason is required.';
  end if;
  update public.goals set status = 'rejected', decided_at = now(), decided_by = auth.uid(), rejection_reason = btrim(p_reason)
  where id = p_goal_id and status = 'pending_approval'
  returning * into g;
  if not found then
    raise exception 'This goal is not awaiting approval.';
  end if;
  insert into public.notifications (recipient_id, type, subject_user_id, title, body)
  values (g.user_id, 'goal_rejected'::public.notification_type, g.user_id, 'Goal rejected',
          'Your ' || g.period::text || ' goal "' || g.title || '" was rejected: ' || btrim(p_reason));
  return g;
end;
$$;

alter table public.goals enable row level security;
revoke all on public.goals from anon;
grant select, insert, update, delete on public.goals to authenticated;
drop policy if exists goals_select on public.goals;
drop policy if exists goals_insert on public.goals;
drop policy if exists goals_update on public.goals;
drop policy if exists goals_delete on public.goals;
create policy goals_select on public.goals for select to authenticated
  using ((user_id = auth.uid() and public.is_active_user()) or public.is_admin());
create policy goals_insert on public.goals for insert to authenticated
  with check ((user_id = auth.uid() and public.is_active_user()) or public.is_admin());
create policy goals_update on public.goals for update to authenticated
  using ((user_id = auth.uid() and public.is_active_user()) or public.is_admin())
  with check ((user_id = auth.uid() and public.is_active_user()) or public.is_admin());
create policy goals_delete on public.goals for delete to authenticated
  using (public.is_admin());

-- ---------------------------------------------------------------------
-- Tasks can count toward one weekly and one monthly goal
-- ---------------------------------------------------------------------
alter table public.tasks add column if not exists weekly_goal_id  uuid references public.goals (id) on delete set null;
alter table public.tasks add column if not exists monthly_goal_id uuid references public.goals (id) on delete set null;
create index if not exists tasks_weekly_goal_idx  on public.tasks (weekly_goal_id);
create index if not exists tasks_monthly_goal_idx on public.tasks (monthly_goal_id);

create or replace function public.task_goal_ok(p_goal uuid, p_user uuid, p_period public.goal_period, p_date date)
returns boolean language sql stable set search_path = public as $$
  select p_goal is null or exists (
    select 1 from public.goals g
    where g.id = p_goal and g.user_id = p_user and g.period = p_period
      and g.status = 'approved' and p_date between g.period_start and g.period_end
  );
$$;

create or replace function public.tasks_guard_insert()
returns trigger language plpgsql set search_path = public as $$
declare
  tz text := public.app_timezone();
  direct boolean := current_user in ('authenticated', 'anon');
begin
  new.original_due_at := new.due_at;
  new.task_date := (new.planned_start_at at time zone tz)::date;

  if direct and not public.is_admin() then
    if new.user_id is distinct from auth.uid() then
      raise exception 'You can only create tasks for yourself.';
    end if;
    if new.due_at <= now() then
      raise exception 'The due time must be in the future.';
    end if;
    if new.task_date < (now() at time zone tz)::date then
      raise exception 'Tasks cannot be added for past days.';
    end if;
    new.status           := 'pending';
    new.went_overdue_at  := null;
    new.submitted_at     := null;
    new.submission_note  := null;
    new.completed_late   := false;
    new.approved_at      := null;
    new.approved_by      := null;
    new.rejection_reason := null;
    new.rejected_at      := null;
    new.rejected_by      := null;
    new.rejection_count  := 0;
    -- Timer fields can only be set by start_task / submit_task.
    new.started_at       := null;
    new.first_started_at := null;
    new.worked_seconds   := 0;
    new.credited_hours   := null;
    new.discarded_at     := null;
  end if;

  if not public.task_goal_ok(new.weekly_goal_id, new.user_id, 'weekly', new.task_date) then
    raise exception 'Choose an approved weekly goal that covers the date of this task.';
  end if;
  if not public.task_goal_ok(new.monthly_goal_id, new.user_id, 'monthly', new.task_date) then
    raise exception 'Choose an approved monthly goal that covers the date of this task.';
  end if;
  return new;
end;
$$;

create or replace function public.tasks_guard_update()
returns trigger language plpgsql set search_path = public as $$
declare
  tz text := public.app_timezone();
  direct boolean := current_user in ('authenticated', 'anon');
begin
  -- The original due time is permanent for everyone.
  new.original_due_at := old.original_due_at;
  new.created_at := old.created_at;

  if not direct then
    return new;
  end if;

  if public.is_admin() then
    new.task_date := (new.planned_start_at at time zone tz)::date;
    -- When the admin moves a due time, keep the status honest.
    if new.due_at is distinct from old.due_at and new.status in ('pending', 'overdue') then
      if new.due_at > now() then
        new.status := 'pending';
        new.went_overdue_at := null;
      else
        new.status := 'overdue';
        new.went_overdue_at := coalesce(old.went_overdue_at, now());
      end if;
    end if;
    if new.weekly_goal_id is distinct from old.weekly_goal_id
       and not public.task_goal_ok(new.weekly_goal_id, new.user_id, 'weekly', new.task_date) then
      raise exception 'Choose an approved weekly goal that covers the date of this task.';
    end if;
    if new.monthly_goal_id is distinct from old.monthly_goal_id
       and not public.task_goal_ok(new.monthly_goal_id, new.user_id, 'monthly', new.task_date) then
      raise exception 'Choose an approved monthly goal that covers the date of this task.';
    end if;
    -- A task moved to another date no longer counts toward goals of the old period.
    if not public.task_goal_ok(new.weekly_goal_id, new.user_id, 'weekly', new.task_date) then
      new.weekly_goal_id := null;
    end if;
    if not public.task_goal_ok(new.monthly_goal_id, new.user_id, 'monthly', new.task_date) then
      new.monthly_goal_id := null;
    end if;
    return new;
  end if;

  -- Members: title, description and which goals the task counts toward,
  -- and only before submission.
  if old.status not in ('pending', 'overdue') then
    raise exception 'This task can no longer be edited.';
  end if;
  if (to_jsonb(new) - 'title' - 'description' - 'weekly_goal_id' - 'monthly_goal_id' - 'updated_at')
     is distinct from
     (to_jsonb(old) - 'title' - 'description' - 'weekly_goal_id' - 'monthly_goal_id' - 'updated_at') then
    raise exception 'Only the admin can change the due time, estimated hours or status of a task.';
  end if;
  if new.weekly_goal_id is distinct from old.weekly_goal_id
     and not public.task_goal_ok(new.weekly_goal_id, new.user_id, 'weekly', new.task_date) then
    raise exception 'Choose an approved weekly goal that covers the date of this task.';
  end if;
  if new.monthly_goal_id is distinct from old.monthly_goal_id
     and not public.task_goal_ok(new.monthly_goal_id, new.user_id, 'monthly', new.task_date) then
    raise exception 'Choose an approved monthly goal that covers the date of this task.';
  end if;
  return new;
end;
$$;

-- Progress per goal: approved hours (time worked, capped at the estimate)
-- plus hours still waiting for approval. Respects row level security.
drop view if exists public.goal_stats;
create view public.goal_stats with (security_invoker = true) as
select g.*,
  coalesce(sum(coalesce(t.credited_hours, t.estimated_hours)) filter (where t.status::text = 'approved'), 0)::numeric(9,2)  as approved_hours,
  coalesce(sum(coalesce(t.credited_hours, t.estimated_hours)) filter (where t.status::text = 'submitted'), 0)::numeric(9,2) as submitted_hours,
  (count(t.id) filter (where t.status::text = 'approved'))::integer     as tasks_approved,
  (count(t.id) filter (where t.status::text <> 'discarded'))::integer   as tasks_total
from public.goals g
left join public.tasks t on t.weekly_goal_id = g.id or t.monthly_goal_id = g.id
group by g.id;
revoke all on public.goal_stats from anon;
grant select on public.goal_stats to authenticated;

-- ---------------------------------------------------------------------
-- Privileges and realtime
-- ---------------------------------------------------------------------
revoke execute on function
  public.heartbeat(uuid), public.tab_closed(uuid), public.discard_my_running_task(),
  public.approve_goal(uuid), public.reject_goal(uuid, text), public.task_goal_ok(uuid, uuid, public.goal_period, date)
from public, anon;
grant execute on function
  public.heartbeat(uuid), public.tab_closed(uuid), public.discard_my_running_task(),
  public.approve_goal(uuid), public.reject_goal(uuid, text), public.task_goal_ok(uuid, uuid, public.goal_period, date)
to authenticated;

do $$ begin
  alter publication supabase_realtime add table public.goals;
exception when duplicate_object then null; end $$;
