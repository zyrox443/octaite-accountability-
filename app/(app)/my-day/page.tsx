"use client";

import { motion } from "framer-motion";
import { GoalBar, goalFraction } from "@/components/goal-card";
import { AlarmClock, CalendarCheck, CircleCheckBig, ListTodo, Plus, Sparkles } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useAuth, useTableChanges, useTick } from "@/components/providers";
import { TaskCard } from "@/components/task-card";
import { TaskDrawer } from "@/components/task-drawer";
import { TaskFormModal } from "@/components/task-form";
import { Button, CountUp, EmptyState, ErrorState, ProgressRing, SectionTitle, Skeleton, StatCard, stagger, staggerItem } from "@/components/ui";
import { supabaseBrowser } from "@/lib/supabase/client";
import { fmtHours, fmtLongDay, monthStart, pkDate, pkHM, weekStart } from "@/lib/time";
import { normalizeGoal, normalizeTask, type GoalStats, type Task } from "@/lib/types";

export default function MyDayPage() {
  const { profile } = useAuth();
  const uid = profile!.id;
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [goals, setGoals] = useState<GoalStats[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  useTick();

  const load = useCallback(async () => {
    const sb = supabaseBrowser();
    await sb.rpc("mark_overdue_tasks");
    const today = pkDate();
    const { data, error: err } = await sb
      .from("tasks")
      .select("*")
      .eq("user_id", uid)
      .or(`status.not.in.(approved,discarded),task_date.eq.${today}`)
      .order("due_at");
    if (err) return setError(err.message);
    setError(null);
    setTasks((data as Task[]).map(normalizeTask));
    const gs = await sb.from("goal_stats").select("*").eq("user_id", uid).in("period_start", [weekStart(today), monthStart(today)]);
    if (gs.data) setGoals((gs.data as GoalStats[]).map(normalizeGoal));
  }, [uid]);

  useEffect(() => {
    load();
    // Catch tasks that pass their due time while the page is open.
    const id = setInterval(load, 60000);
    return () => clearInterval(id);
  }, [load]);
  useTableChanges(["tasks", "goals"], load);

  const today = pkDate();
  const groups = useMemo(() => {
    const list = tasks ?? [];
    const isDue = (t: Task) =>
      t.status !== "approved" &&
      t.status !== "discarded" &&
      (t.status === "overdue" || !!t.went_overdue_at || (!!t.rejection_reason && t.status === "pending"));
    const due = list.filter(isDue);
    const discarded = list.filter((t) => t.status === "discarded");
    const todays = list.filter((t) => !isDue(t) && t.status !== "discarded" && t.task_date === today);
    const other = list.filter((t) => !isDue(t) && t.status !== "discarded" && t.task_date !== today);
    return { due, todays, other, discarded };
  }, [tasks, today]);

  const todayAll = (tasks ?? []).filter((t) => t.task_date === today && t.status !== "discarded");
  const stats = {
    planned: todayAll.length,
    hours: todayAll.reduce((s, t) => s + t.estimated_hours, 0),
    done: todayAll.filter((t) => t.status === "approved" || t.status === "submitted").length,
    approved: todayAll.filter((t) => t.status === "approved").length,
    overdue: (tasks ?? []).filter((t) => t.status === "overdue").length,
  };
  const openTask = tasks?.find((t) => t.id === openId) ?? null;
  const hm = pkHM();
  const greeting = hm < "12:00" ? "Good morning" : hm < "17:00" ? "Good afternoon" : "Good evening";
  const action = (t: Task) =>
    t.status === "pending" || t.status === "overdue"
      ? t.started_at
        ? "Complete task"
        : t.rejection_reason
          ? "Resubmit proof"
          : t.worked_seconds > 0
            ? "Continue or complete"
            : "Start task"
      : "View";

  return (
    <div>
      <motion.section
        initial={{ opacity: 0, y: 16, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ type: "spring", stiffness: 300, damping: 28 }}
        className="card relative mb-5 overflow-hidden p-5 sm:mb-6 sm:p-7"
      >
        <div aria-hidden className="pointer-events-none absolute -right-16 -top-24 h-64 w-64 rounded-full bg-accent/20 blur-3xl" />
        <div aria-hidden className="pointer-events-none absolute -bottom-28 right-40 h-56 w-56 rounded-full bg-accent/10 blur-3xl" />
        <div className="relative flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="inline-flex items-center gap-1.5 rounded-full bg-accent-tint px-3 py-1 text-xs font-semibold text-accent-ink tnum">
              <Sparkles size={13} /> {fmtLongDay()}
            </p>
            <h1 className="mt-3 text-[28px] font-bold leading-tight sm:text-[34px]">
              {greeting}, {profile!.full_name.split(" ")[0]}
            </h1>
            <p className="mt-1 text-sm text-muted">
              {tasks === null
                ? "Loading your day"
                : stats.planned === 0
                  ? "Nothing planned yet. Add what you will deliver today."
                  : stats.overdue > 0
                    ? `${stats.overdue} overdue ${stats.overdue === 1 ? "task needs" : "tasks need"} proof before anything else.`
                    : stats.done === stats.planned
                      ? "Everything planned for today is done. Nice work."
                      : `${stats.planned - stats.done} of ${stats.planned} still to finish today.`}
            </p>
            <Button variant="primary" className="mt-5" onClick={() => setAdding(true)}>
              <Plus size={16} /> Add task
            </Button>
          </div>
          <div className="flex items-center gap-4 self-start sm:self-auto">
            <ProgressRing value={stats.planned ? stats.done / stats.planned : 0} size={124} stroke={11}>
              <span className="text-[26px] font-bold leading-none">
                <CountUp value={stats.planned ? Math.round((stats.done / stats.planned) * 100) : 0} suffix="%" />
              </span>
              <span className="mt-1 text-[11px] font-medium text-muted">done today</span>
            </ProgressRing>
            <div className="text-sm">
              <p className="font-semibold tnum">
                {stats.done} / {stats.planned} tasks
              </p>
              <p className="text-muted tnum">{fmtHours(stats.hours)}h planned</p>
            </div>
          </div>
        </div>
      </motion.section>

      {error ? (
        <ErrorState message={error} onRetry={load} />
      ) : tasks === null ? (
        <MyDaySkeleton />
      ) : (
        <>
          <motion.div variants={stagger} initial="hidden" animate="show" className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
            <motion.div variants={staggerItem}>
              <StatCard primary icon={<ListTodo size={18} />} label="Planned today" value={stats.planned} context={`${fmtHours(stats.hours)}h estimated`} />
            </motion.div>
            <motion.div variants={staggerItem}>
              <StatCard icon={<CircleCheckBig size={18} />} label="Completed today" value={stats.done} context={`${stats.approved} approved`} />
            </motion.div>
            <motion.div variants={staggerItem}>
              <StatCard icon={<CalendarCheck size={18} />} label="Still to do" value={todayAll.filter((t) => t.status === "pending").length} context="Pending today" />
            </motion.div>
            <motion.div variants={staggerItem}>
              <StatCard icon={<AlarmClock size={18} />} label="Overdue" value={stats.overdue} tone="danger" context={stats.overdue ? "Needs proof now" : "Nothing overdue"} />
            </motion.div>
          </motion.div>

          <motion.div variants={stagger} initial="hidden" animate="show" className="mt-5 grid gap-3 sm:grid-cols-2 sm:gap-4">
            {(["weekly", "monthly"] as const).map((period) => {
              const g = goals.find((x) => x.period === period && x.period_start === (period === "weekly" ? weekStart(today) : monthStart(today)));
              return (
                <motion.div key={period} variants={staggerItem}>
                  <Link href="/goals" className="card lift block p-4">
                    <div className="flex items-center justify-between gap-3">
                      <p className="text-[13px] font-semibold text-accent-ink">{period === "weekly" ? "This week's goal" : "This month's goal"}</p>
                      {g ? (
                        <span className="text-xs font-semibold text-muted tnum">
                          {g.status === "approved" ? `${Math.round(goalFraction(g) * 100)}%` : g.status === "rejected" ? "Rejected" : "Awaiting approval"}
                        </span>
                      ) : null}
                    </div>
                    {g ? (
                      <>
                        <p className="mt-1 truncate text-sm font-medium">{g.title}</p>
                        {g.status === "approved" ? (
                          <div className="mt-3 flex flex-col gap-1.5">
                            <GoalBar g={g} />
                            <p className="text-xs text-muted tnum">
                              {fmtHours(g.approved_hours)}h of {fmtHours(g.target_hours)}h
                            </p>
                          </div>
                        ) : (
                          <p className="mt-1 text-xs text-muted">{g.status === "rejected" ? "Open Goals to fix and resubmit." : "Tasks can count toward it once approved."}</p>
                        )}
                      </>
                    ) : (
                      <p className="mt-1 text-sm text-muted">No {period} goal yet. Set one so your daily tasks have a target.</p>
                    )}
                  </Link>
                </motion.div>
              );
            })}
          </motion.div>

          {groups.due.length > 0 ? (
            <section className="card card-danger mt-8 overflow-hidden p-4 sm:p-5">
              <SectionTitle tone="danger" count={groups.due.length}>
                My Due Tasks
              </SectionTitle>
              <p className="-mt-1 mb-4 text-[13px] text-muted">These stay here every day until they are completed and approved.</p>
              <TaskList tasks={groups.due} onOpen={setOpenId} action={action} />
            </section>
          ) : null}

          <section className="mt-8">
            <SectionTitle count={groups.todays.length}>Today</SectionTitle>
            {todayAll.length === 0 ? (
              <EmptyState
                icon={<CalendarCheck size={20} />}
                title="No tasks planned yet today"
                body="Add the tasks you plan to finish today, with an estimate and a due time for each."
                action={
                  <Button variant="primary" onClick={() => setAdding(true)}>
                    <Plus size={16} /> Add task
                  </Button>
                }
              />
            ) : groups.todays.length === 0 ? (
              <p className="card px-4 py-6 text-center text-sm text-muted">All of today&apos;s tasks are listed under My Due Tasks.</p>
            ) : (
              <TaskList tasks={groups.todays} onOpen={setOpenId} action={action} />
            )}
          </section>

          {groups.other.length > 0 ? (
            <section className="mt-8">
              <SectionTitle count={groups.other.length}>Other open tasks</SectionTitle>
              <TaskList tasks={groups.other} onOpen={setOpenId} action={action} />
            </section>
          ) : null}
        </>
      )}

      {tasks && groups.discarded.length > 0 ? (
        <section className="mt-8">
          <SectionTitle count={groups.discarded.length}>Discarded today</SectionTitle>
          <p className="-mt-1 mb-3 text-[13px] text-muted">These were running when the app was closed. Add the task again if you still need to do it.</p>
          <TaskList tasks={groups.discarded} onOpen={setOpenId} action={action} />
        </section>
      ) : null}

      <TaskFormModal open={adding} onClose={() => setAdding(false)} onSaved={load} userId={uid} />
      <TaskDrawer task={openTask} mode="member" currentUserId={uid} onClose={() => setOpenId(null)} onChanged={load} />
    </div>
  );
}

function TaskList({ tasks, onOpen, action }: { tasks: Task[]; onOpen: (id: string) => void; action: (t: Task) => string }) {
  return (
    <motion.div variants={stagger} initial="hidden" animate="show" className="flex flex-col gap-2.5">
      {tasks.map((t) => (
        <motion.div key={t.id} variants={staggerItem} layout="position">
          <TaskCard task={t} onOpen={() => onOpen(t.id)} actionLabel={action(t)} />
        </motion.div>
      ))}
    </motion.div>
  );
}

function MyDaySkeleton() {
  return (
    <div>
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-[112px]" />
        ))}
      </div>
      <Skeleton className="mt-8 h-6 w-24" />
      <div className="mt-3 flex flex-col gap-2.5">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-[84px]" />
        ))}
      </div>
    </div>
  );
}
