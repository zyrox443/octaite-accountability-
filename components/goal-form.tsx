"use client";

import { useEffect, useState } from "react";
import { supabaseBrowser } from "@/lib/supabase/client";
import { fmtDateRange, fmtMonth } from "@/lib/time";
import type { Goal, GoalPeriod } from "@/lib/types";
import { Button, Field, Modal, inputClass, useToast } from "./ui";

/**
 * Propose (member) or edit (member while pending/rejected, admin any time) a goal.
 * The period dates are fixed by the slot the goal is for.
 */
export function GoalFormModal({
  open,
  onClose,
  onSaved,
  userId,
  goal,
  slot,
  admin,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  userId: string;
  goal?: Goal | null;
  slot?: { period: GoalPeriod; start: string; end: string } | null;
  admin?: boolean;
}) {
  const toast = useToast();
  const editing = !!goal;
  const period = goal?.period ?? slot?.period ?? "weekly";
  const start = goal?.period_start ?? slot?.start ?? "";
  const end = goal?.period_end ?? slot?.end ?? "";
  // The form is rendered even while closed, when there is no period yet.
  const rangeLabel = !start ? "" : period === "weekly" ? fmtDateRange(start, end || start) : fmtMonth(start);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [hours, setHours] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setErrors({});
    setTitle(goal?.title ?? "");
    setDescription(goal?.description ?? "");
    setHours(goal ? String(goal.target_hours) : "");
  }, [open, goal]);

  async function save() {
    const e: Record<string, string> = {};
    const h = Number(hours);
    if (!title.trim()) e.title = "Describe the goal in a few words.";
    if (!hours || Number.isNaN(h) || h <= 0) e.hours = "Enter the target in hours, for example 20.";
    else if (h > 1000) e.hours = "That target is too large.";
    setErrors(e);
    if (Object.keys(e).length) return;

    setBusy(true);
    const sb = supabaseBrowser();
    const fields = { title: title.trim(), description: description.trim(), target_hours: h };
    const { error } = editing
      ? await sb.from("goals").update(fields).eq("id", goal!.id)
      : await sb.from("goals").insert({ ...fields, user_id: userId, period, period_start: start });
    setBusy(false);
    if (error) {
      setErrors({ form: error.code === "23505" ? `You already have a ${period} goal for this period. Edit it instead.` : error.message });
      return;
    }
    toast({
      title: editing ? (admin ? "Goal updated" : "Goal updated and sent for approval") : "Goal sent for approval",
      body: editing && admin ? undefined : "Your admin has been notified.",
      tone: "success",
    });
    onSaved();
    onClose();
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`${editing ? "Edit" : "Set"} ${period} goal`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={save} loading={busy}>
            {editing ? (admin ? "Save changes" : "Save and resubmit") : "Send for approval"}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        {errors.form ? (
          <p role="alert" className="rounded-xl border border-danger-line bg-danger-tint px-3 py-2.5 text-[13px] text-danger">
            {errors.form}
          </p>
        ) : null}
        <p className="rounded-xl bg-accent-tint px-3.5 py-2.5 text-[13px] font-medium text-accent-ink tnum">
          {period === "weekly" ? "Weekly" : "Monthly"} goal{rangeLabel ? ` · ${rangeLabel}` : ""}
        </p>
        <Field label="Goal" error={errors.title}>
          {(p) => (
            <input
              {...p}
              className={inputClass}
              value={title}
              maxLength={200}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={period === "weekly" ? "e.g. Edit and deliver 3 client videos" : "e.g. Launch the new onboarding automation"}
            />
          )}
        </Field>
        <Field label="Details" hint="Optional. How will you know it is done?">
          {(p) => <textarea {...p} rows={3} className={inputClass} value={description} onChange={(e) => setDescription(e.target.value)} />}
        </Field>
        <Field label="Target (hours of approved work)" error={errors.hours} hint="Hours from approved tasks linked to this goal add up toward it." className="max-w-[260px]">
          {(p) => (
            <input
              {...p}
              type="number"
              inputMode="decimal"
              min="0.5"
              max="1000"
              step="0.5"
              className={inputClass + " tnum"}
              value={hours}
              onChange={(e) => setHours(e.target.value)}
              placeholder={period === "weekly" ? "20" : "80"}
            />
          )}
        </Field>
        {!admin ? (
          <p className="rounded-xl bg-surface-2 px-3.5 py-2.5 text-[13px] text-muted">
            Your admin approves goals. Once approved, a goal is locked and only the admin can change it.
          </p>
        ) : null}
        <button type="submit" className="hidden" aria-hidden tabIndex={-1} />
      </form>
    </Modal>
  );
}
