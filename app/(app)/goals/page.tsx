"use client";

import { motion } from "framer-motion";
import { Target } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { GoalCard, GoalProgressRow } from "@/components/goal-card";
import { GoalFormModal } from "@/components/goal-form";
import { useAuth, useTableChanges } from "@/components/providers";
import { ErrorState, PageHeader, SectionTitle, Skeleton, stagger, staggerItem } from "@/components/ui";
import { supabaseBrowser } from "@/lib/supabase/client";
import { addDays, monthEnd, monthStart, nextMonthStart, pkDate, weekStart } from "@/lib/time";
import { normalizeGoal, type Goal, type GoalPeriod, type GoalStats } from "@/lib/types";

type Slot = { period: GoalPeriod; start: string; end: string };

export default function GoalsPage() {
  const { profile } = useAuth();
  const uid = profile!.id;
  const [goals, setGoals] = useState<GoalStats[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [slot, setSlot] = useState<Slot | null>(null);
  const [editing, setEditing] = useState<Goal | null>(null);

  const load = useCallback(async () => {
    const { data, error: err } = await supabaseBrowser().from("goal_stats").select("*").eq("user_id", uid).order("period_start", { ascending: false });
    if (err) return setError(err.message);
    setError(null);
    setGoals((data as GoalStats[]).map(normalizeGoal));
  }, [uid]);
  useEffect(() => {
    load();
  }, [load]);
  useTableChanges(["goals", "tasks"], load);

  const today = pkDate();
  const slots = useMemo(() => {
    const wk = weekStart(today);
    const mo = monthStart(today);
    const nmo = nextMonthStart(today);
    return {
      thisWeek: { period: "weekly" as const, start: wk, end: addDays(wk, 6) },
      nextWeek: { period: "weekly" as const, start: addDays(wk, 7), end: addDays(wk, 13) },
      thisMonth: { period: "monthly" as const, start: mo, end: monthEnd(mo) },
      nextMonth: { period: "monthly" as const, start: nmo, end: monthEnd(nmo) },
    };
  }, [today]);
  const find = (s: Slot) => goals?.find((g) => g.period === s.period && g.period_start === s.start);
  const past = (goals ?? []).filter((g) => g.period_end < today);

  const cards: { heading: string; slot: Slot; dim?: boolean }[] = [
    { heading: "This week", slot: slots.thisWeek },
    { heading: "This month", slot: slots.thisMonth },
    { heading: "Next week", slot: slots.nextWeek, dim: true },
    { heading: "Next month", slot: slots.nextMonth, dim: true },
  ];

  return (
    <div>
      <PageHeader
        title="Goals"
        subtitle="Set a weekly and a monthly goal. Your admin approves it, then your daily tasks count toward it."
      />
      {error ? (
        <ErrorState message={error} onRetry={load} />
      ) : goals === null ? (
        <div className="grid gap-4 md:grid-cols-2">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-[260px]" />
          ))}
        </div>
      ) : (
        <>
          <motion.div variants={stagger} initial="hidden" animate="show" className="grid gap-4 md:grid-cols-2">
            {cards.map((c) => (
              <motion.div key={c.heading} variants={staggerItem} className="flex">
                <div className="w-full">
                  <GoalCard
                    heading={c.heading}
                    period={{ start: c.slot.start, end: c.slot.end, kind: c.slot.period }}
                    goal={find(c.slot)}
                    dim={c.dim}
                    onSet={() => setSlot(c.slot)}
                    onEdit={setEditing}
                  />
                </div>
              </motion.div>
            ))}
          </motion.div>

          <div className="mt-6 flex items-start gap-3 rounded-2xl border border-line bg-surface px-4 py-3 text-[13px] text-muted">
            <Target size={16} className="mt-0.5 flex-none text-accent-ink" />
            <p>
              When you add a task, choose which approved goal it counts toward. Only approved tasks add hours to a goal, and only the time
              you actually worked counts, up to the estimate.
            </p>
          </div>

          {past.length > 0 ? (
            <section className="mt-10">
              <SectionTitle count={past.length}>Past goals</SectionTitle>
              <div className="card divide-y divide-line overflow-hidden">
                {past.map((g) => (
                  <div key={g.id} className="p-4 sm:px-5">
                    <GoalProgressRow g={g} />
                  </div>
                ))}
              </div>
            </section>
          ) : null}
        </>
      )}

      <GoalFormModal open={!!slot} slot={slot} userId={uid} onClose={() => setSlot(null)} onSaved={load} />
      <GoalFormModal open={!!editing} goal={editing} userId={uid} onClose={() => setEditing(null)} onSaved={load} />
    </div>
  );
}
