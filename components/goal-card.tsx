"use client";

import { motion } from "framer-motion";
import { Pencil, Target } from "lucide-react";
import type { ReactNode } from "react";
import { daysBetween, fmtDateRange, fmtHours, fmtMonth, pkDate } from "@/lib/time";
import type { GoalStats, GoalStatus } from "@/lib/types";
import { Button, CountUp, ProgressRing, cx } from "./ui";

const statusLabel: Record<GoalStatus, string> = {
  pending_approval: "Awaiting approval",
  approved: "Approved",
  rejected: "Rejected",
};

export function GoalStatusBadge({ status }: { status: GoalStatus }) {
  const style =
    status === "rejected"
      ? { color: "var(--st-overdue-fg)", borderColor: "var(--st-overdue-fg)", background: "transparent" }
      : status === "approved"
        ? { color: "var(--st-approved-fg)", background: "var(--st-approved-bg)", borderColor: "transparent" }
        : { color: "var(--st-submitted-fg)", background: "var(--st-submitted-bg)", borderColor: "transparent" };
  return (
    <span
      className="inline-flex h-6 items-center rounded-full border px-2.5 text-[11px] font-semibold uppercase tracking-[0.06em] whitespace-nowrap"
      style={style}
    >
      {statusLabel[status]}
    </span>
  );
}

export function periodLabel(g: Pick<GoalStats, "period" | "period_start" | "period_end">) {
  return g.period === "monthly" ? fmtMonth(g.period_start) : fmtDateRange(g.period_start, g.period_end);
}

/** Share of the target reached, 0..1 (can be shown as more than 100%). */
export function goalFraction(g: Pick<GoalStats, "approved_hours" | "target_hours">) {
  return g.target_hours > 0 ? g.approved_hours / g.target_hours : 0;
}

/** Thin progress bar: solid = approved hours, light = hours waiting for approval. */
export function GoalBar({ g }: { g: GoalStats }) {
  const done = Math.min(1, goalFraction(g));
  const waiting = Math.min(1 - done, g.target_hours > 0 ? g.submitted_hours / g.target_hours : 0);
  return (
    <div
      className="relative h-2 overflow-hidden rounded-full bg-surface-2"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(goalFraction(g) * 100)}
      aria-label={`${g.title} progress`}
    >
      <motion.div
        className="absolute inset-y-0 left-0 rounded-full bg-accent/35"
        initial={{ width: 0 }}
        animate={{ width: `${(done + waiting) * 100}%` }}
        transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1], delay: 0.1 }}
      />
      <motion.div
        className="absolute inset-y-0 left-0 rounded-full bg-accent"
        initial={{ width: 0 }}
        animate={{ width: `${done * 100}%` }}
        transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }}
      />
    </div>
  );
}

/** Full card for one goal slot (member Goals page). */
export function GoalCard({
  heading,
  period,
  goal,
  onSet,
  onEdit,
  dim,
}: {
  heading: string;
  period: { start: string; end: string; kind: "weekly" | "monthly" };
  goal?: GoalStats;
  onSet: () => void;
  onEdit: (g: GoalStats) => void;
  dim?: boolean;
}) {
  const today = pkDate();
  const range = period.kind === "monthly" ? fmtMonth(period.start) : fmtDateRange(period.start, period.end);
  const daysLeft = daysBetween(today, period.end);
  const started = today >= period.start;
  const pct = goal ? Math.round(goalFraction(goal) * 100) : 0;
  const editable = goal && (goal.status === "pending_approval" || goal.status === "rejected");

  let body: ReactNode;
  if (!goal) {
    body = (
      <div className="mt-5 flex flex-1 flex-col items-start justify-center gap-3">
        <p className="text-sm text-muted">
          No {period.kind} goal yet. Set one and, once your admin approves it, your daily tasks can count toward it.
        </p>
        <Button variant="primary" onClick={onSet}>
          <Target size={16} /> Set {period.kind} goal
        </Button>
      </div>
    );
  } else if (goal.status === "approved") {
    body = (
      <div className="mt-4 flex flex-col gap-4">
        <div className="flex items-center gap-4">
          <ProgressRing value={Math.min(1, goalFraction(goal))} size={96} stroke={9}>
            <span className="text-xl font-bold leading-none">
              <CountUp value={pct} suffix="%" />
            </span>
          </ProgressRing>
          <div className="min-w-0">
            <p className="break-words text-[17px] font-semibold leading-snug">{goal.title}</p>
            <p className="mt-1 text-sm text-muted tnum">
              <span className="font-semibold text-ink">{fmtHours(goal.approved_hours)}h</span> of {fmtHours(goal.target_hours)}h approved
            </p>
          </div>
        </div>
        <GoalBar g={goal} />
        <p className="text-xs text-muted tnum">
          {goal.tasks_approved} approved {goal.tasks_approved === 1 ? "task" : "tasks"}
          {goal.submitted_hours > 0 ? ` · ${fmtHours(goal.submitted_hours)}h waiting for approval` : ""}
          {" · "}
          {daysLeft < 0 ? "ended" : !started ? `starts in ${daysBetween(today, period.start)} ${daysBetween(today, period.start) === 1 ? "day" : "days"}` : daysLeft === 0 ? "last day" : `${daysLeft} ${daysLeft === 1 ? "day" : "days"} left`}
        </p>
        {goal.description ? <p className="whitespace-pre-wrap break-words text-[13px] text-muted">{goal.description}</p> : null}
      </div>
    );
  } else {
    body = (
      <div className="mt-4 flex flex-1 flex-col gap-3">
        <div>
          <p className="break-words text-[17px] font-semibold leading-snug">{goal.title}</p>
          <p className="mt-1 text-sm text-muted tnum">Target {fmtHours(goal.target_hours)}h</p>
        </div>
        {goal.description ? <p className="whitespace-pre-wrap break-words text-[13px] text-muted">{goal.description}</p> : null}
        {goal.status === "rejected" ? (
          <div className="rounded-2xl border border-danger-line bg-danger-tint p-3" role="alert">
            <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-danger">Rejected by admin</p>
            <p className="mt-1 break-words text-sm">{goal.rejection_reason}</p>
          </div>
        ) : (
          <p className="text-[13px] text-muted">Your admin has been notified. Tasks can count toward this goal once it is approved.</p>
        )}
        {editable ? (
          <Button size="sm" className="min-h-11 self-start" onClick={() => onEdit(goal)}>
            <Pencil size={14} /> {goal.status === "rejected" ? "Edit and resubmit" : "Edit"}
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <div className={cx("card flex flex-col p-5", dim && "opacity-90")}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[13px] font-semibold text-accent-ink">{heading}</p>
          <p className="text-xs text-muted tnum">{range}</p>
        </div>
        {goal ? <GoalStatusBadge status={goal.status} /> : null}
      </div>
      {body}
    </div>
  );
}

/** Compact one-line progress, used on the admin pages. */
export function GoalProgressRow({ g, actions }: { g: GoalStats; actions?: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="break-words text-sm font-medium">{g.title}</p>
          <p className="text-xs text-muted tnum">
            {g.period === "weekly" ? "Weekly" : "Monthly"} · {periodLabel(g)}
          </p>
        </div>
        <div className="flex flex-none items-center gap-2">
          <GoalStatusBadge status={g.status} />
          {actions}
        </div>
      </div>
      {g.status === "approved" ? (
        <>
          <GoalBar g={g} />
          <p className="text-xs text-muted tnum">
            <span className="font-semibold text-ink">{fmtHours(g.approved_hours)}h</span> of {fmtHours(g.target_hours)}h ({Math.round(goalFraction(g) * 100)}%)
            {g.submitted_hours > 0 ? ` · ${fmtHours(g.submitted_hours)}h waiting for approval` : ""} · {g.tasks_approved}{" "}
            {g.tasks_approved === 1 ? "task" : "tasks"}
          </p>
        </>
      ) : (
        <p className="text-xs text-muted tnum">Target {fmtHours(g.target_hours)}h</p>
      )}
    </div>
  );
}
