"use client";

import { AnimatePresence, motion } from "framer-motion";
import { Check, ClipboardCheck, Pencil, Target, Trash2 } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { GoalProgressRow, periodLabel } from "@/components/goal-card";
import { GoalFormModal } from "@/components/goal-form";
import { useAuth, useTableChanges } from "@/components/providers";
import { Avatar, Button, EmptyState, ErrorState, Field, IconButton, Modal, PageHeader, SectionTitle, Skeleton, inputClass, stagger, staggerItem, useToast } from "@/components/ui";
import { supabaseBrowser } from "@/lib/supabase/client";
import { fmtHours, monthStart, pkDate, weekStart } from "@/lib/time";
import { normalizeGoal, type GoalStats, type Profile } from "@/lib/types";

export default function AdminGoalsPage() {
  const { profile } = useAuth();
  const toast = useToast();
  const [goals, setGoals] = useState<GoalStats[] | null>(null);
  const [people, setPeople] = useState<Profile[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<GoalStats | null>(null);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState("");
  const [editing, setEditing] = useState<GoalStats | null>(null);
  const [deleting, setDeleting] = useState<GoalStats | null>(null);
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    const sb = supabaseBrowser();
    const from = pkDate().slice(0, 8) + "01";
    const [g, p] = await Promise.all([
      sb.from("goal_stats").select("*").or(`status.eq.pending_approval,period_end.gte.${from}`).order("period_start", { ascending: false }),
      sb.from("profiles").select("*").eq("role", "member").order("full_name"),
    ]);
    const err = g.error || p.error;
    if (err) return setError(err.message);
    setError(null);
    setGoals((g.data as GoalStats[]).map(normalizeGoal));
    setPeople(p.data as Profile[]);
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  useTableChanges(["goals", "tasks"], load);

  const byId = useMemo(() => Object.fromEntries(people.map((p) => [p.id, p])), [people]);
  const today = pkDate();
  const wk = weekStart(today);
  const mo = monthStart(today);
  const pending = (goals ?? []).filter((g) => g.status === "pending_approval");
  const active = people.filter((m) => m.is_active);
  const current = (uid: string, period: "weekly" | "monthly") =>
    goals?.find((g) => g.user_id === uid && g.period === period && g.period_start === (period === "weekly" ? wk : mo));

  async function approve(g: GoalStats) {
    setBusy(g.id);
    const { error: err } = await supabaseBrowser().rpc("approve_goal", { p_goal_id: g.id });
    setBusy("");
    if (err) return toast({ title: "Could not approve", body: err.message, tone: "error" });
    toast({ title: "Goal approved", body: `${byId[g.user_id]?.full_name ?? "The member"} has been notified.`, tone: "success" });
    load();
  }
  async function reject() {
    if (!rejecting) return;
    if (!reason.trim()) return setReasonError("Give a reason so the member can improve the goal.");
    setBusy("reject");
    const { error: err } = await supabaseBrowser().rpc("reject_goal", { p_goal_id: rejecting.id, p_reason: reason });
    setBusy("");
    if (err) return setReasonError(err.message);
    toast({ title: "Goal rejected", body: "The member has been notified.", tone: "info" });
    setRejecting(null);
    setReason("");
    load();
  }
  async function remove() {
    if (!deleting) return;
    setBusy("delete");
    const { error: err } = await supabaseBrowser().from("goals").delete().eq("id", deleting.id);
    setBusy("");
    if (err) return toast({ title: "Could not delete", body: err.message, tone: "error" });
    toast({ title: "Goal deleted", body: "Tasks that counted toward it are kept.", tone: "info" });
    setDeleting(null);
    load();
  }

  const rowActions = (g: GoalStats) => (
    <>
      <IconButton label="Edit goal" className="h-9 w-9" onClick={() => setEditing(g)}>
        <Pencil size={15} />
      </IconButton>
      <IconButton label="Delete goal" className="h-9 w-9" onClick={() => setDeleting(g)}>
        <Trash2 size={15} />
      </IconButton>
    </>
  );

  return (
    <div>
      <PageHeader title="Goals" subtitle="Approve weekly and monthly goals, and follow how each member is progressing." />
      {error ? (
        <ErrorState message={error} onRetry={load} />
      ) : goals === null ? (
        <div className="flex flex-col gap-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-[120px]" />
          ))}
        </div>
      ) : (
        <>
          <section>
            <SectionTitle count={pending.length}>Awaiting approval</SectionTitle>
            {pending.length === 0 ? (
              <EmptyState icon={<ClipboardCheck size={20} />} title="No goals waiting" body="When a member proposes a weekly or monthly goal, it appears here and in your notifications." />
            ) : (
              <motion.div variants={stagger} initial="hidden" animate="show" className="flex flex-col gap-3">
                <AnimatePresence initial={false}>
                  {pending.map((g) => (
                    <motion.div key={g.id} variants={staggerItem} exit={{ opacity: 0, x: 16 }} layout="position" className="card p-4 sm:p-5">
                      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2.5">
                            <Avatar name={byId[g.user_id]?.full_name ?? "?"} size={32} src={byId[g.user_id]?.avatar_url} />
                            <div className="min-w-0">
                              <p className="truncate text-sm font-semibold">{byId[g.user_id]?.full_name}</p>
                              <p className="truncate text-xs text-muted">{byId[g.user_id]?.title}</p>
                            </div>
                          </div>
                          <p className="mt-3 text-[11px] font-semibold uppercase tracking-[0.06em] text-accent-ink tnum">
                            {g.period === "weekly" ? "Weekly" : "Monthly"} · {periodLabel(g)}
                          </p>
                          <p className="mt-1 break-words text-[17px] font-semibold leading-snug">{g.title}</p>
                          <p className="mt-1 text-sm text-muted tnum">Target {fmtHours(g.target_hours)}h</p>
                          {g.description ? <p className="mt-2 whitespace-pre-wrap break-words text-[13px] text-muted">{g.description}</p> : null}
                        </div>
                        <div className="flex flex-none flex-wrap gap-2">
                          <Button variant="danger" className="min-h-11" onClick={() => setRejecting(g)}>
                            Reject
                          </Button>
                          <Button variant="primary" className="min-h-11" loading={busy === g.id} onClick={() => approve(g)}>
                            <Check size={16} /> Approve
                          </Button>
                        </div>
                      </div>
                    </motion.div>
                  ))}
                </AnimatePresence>
              </motion.div>
            )}
          </section>

          <section className="mt-10">
            <SectionTitle>This week and this month</SectionTitle>
            {active.length === 0 ? (
              <EmptyState icon={<Target size={20} />} title="No active members" body="Add members on the Team page." />
            ) : (
              <motion.div variants={stagger} initial="hidden" animate="show" className="flex flex-col gap-3">
                {active.map((m) => (
                  <motion.div key={m.id} variants={staggerItem} className="card p-4 sm:p-5">
                    <Link href={`/admin/team/${m.id}`} className="mb-4 flex items-center gap-2.5">
                      <Avatar name={m.full_name} size={32} src={m.avatar_url} />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold">{m.full_name}</p>
                        <p className="truncate text-xs text-muted">{m.title}</p>
                      </div>
                    </Link>
                    <div className="grid gap-5 md:grid-cols-2 md:gap-8">
                      {(["weekly", "monthly"] as const).map((period) => {
                        const g = current(m.id, period);
                        return g ? (
                          <GoalProgressRow key={period} g={g} actions={rowActions(g)} />
                        ) : (
                          <div key={period} className="rounded-2xl border border-dashed border-line-strong px-4 py-3 text-[13px] text-muted">
                            No {period} goal set for {period === "weekly" ? "this week" : "this month"}.
                          </div>
                        );
                      })}
                    </div>
                  </motion.div>
                ))}
              </motion.div>
            )}
          </section>
        </>
      )}

      <Modal
        open={!!rejecting}
        onClose={() => {
          setRejecting(null);
          setReason("");
          setReasonError("");
        }}
        title="Reject goal"
        footer={
          <>
            <Button onClick={() => setRejecting(null)}>Cancel</Button>
            <Button variant="danger" onClick={reject} loading={busy === "reject"}>
              Reject and send back
            </Button>
          </>
        }
      >
        <p className="mb-4 text-sm">
          <span className="font-semibold">{rejecting?.title}</span>
        </p>
        <Field label="Reason" error={reasonError}>
          {(p) => <textarea {...p} rows={3} autoFocus className={inputClass} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="What should change before you can approve it?" />}
        </Field>
      </Modal>

      <Modal
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title="Delete goal"
        footer={
          <>
            <Button onClick={() => setDeleting(null)}>Keep</Button>
            <Button variant="danger" onClick={remove} loading={busy === "delete"}>
              Delete goal
            </Button>
          </>
        }
      >
        <p className="text-sm">
          Delete <span className="font-semibold">{deleting?.title}</span>? The tasks that counted toward it are kept, but they will no longer count toward any goal.
        </p>
      </Modal>

      <GoalFormModal open={!!editing} goal={editing} userId={profile!.id} admin onClose={() => setEditing(null)} onSaved={load} />
    </div>
  );
}
