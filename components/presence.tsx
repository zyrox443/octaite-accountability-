"use client";

import { AnimatePresence, motion } from "framer-motion";
import { Play, Siren, TriangleAlert } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { supabaseBrowser } from "@/lib/supabase/client";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "@/lib/supabase/url";
import { getTabId } from "@/lib/tab";
import { useAuth, useNotifications, useTableChanges } from "./providers";
import { workedSeconds } from "@/lib/types";
import { Button, Modal, useToast } from "./ui";

type Running = { id: string; title: string; started_at: string | null; worked_seconds: number } | null;
type Paused = { id: string; title: string; started_at: null; worked_seconds: number } | null;

/** Fire this after starting, pausing or submitting a task so the guard updates at once. */
export const TASKS_CHANGED = "tasks:changed";
export function announceTasksChanged() {
  window.dispatchEvent(new Event(TASKS_CHANGED));
}
const PresenceCtx = createContext<{
  runningTask: Running;
  pausedTask: Paused;
  graceMinutes: number;
  resumePaused: () => Promise<void>;
}>({ runningTask: null, pausedTask: null, graceMinutes: 3, resumePaused: async () => {} });
export const usePresence = () => useContext(PresenceCtx);

const HEARTBEAT_MS = 30_000;
// Background tabs wake their timers about once a minute, so a gap longer than
// this means the whole computer was asleep (laptop closed) or offline.
const WAKE_GAP_MS = 120_000;

/**
 * - Tells the server "this tab is open" every 30 seconds, and "this tab was
 *   closed" as it closes. Only a real tab close can discard a running task.
 * - When the laptop is closed or asleep the heartbeats stop; the running task
 *   is paused (on waking, or by the scheduled check) and the member is asked
 *   to resume, with a siren, when they are back.
 * - Warns before the tab is closed while a task is running.
 * - Shows a blocking reminder (with siren) until the member acknowledges it.
 */
export function PresenceProvider({ children }: { children: ReactNode }) {
  const { profile } = useAuth();
  const uid = profile?.id;
  const [runningTask, setRunningTask] = useState<Running>(null);
  const [pausedTask, setPausedTask] = useState<Paused>(null);
  const [graceMinutes, setGraceMinutes] = useState(3);

  useEffect(() => {
    if (!uid) return;
    supabaseBrowser()
      .from("settings")
      .select("offline_grace_minutes")
      .eq("id", 1)
      .maybeSingle()
      .then(({ data }) => {
        if (data?.offline_grace_minutes) setGraceMinutes(Number(data.offline_grace_minutes));
      });
  }, [uid]);

  // Heartbeat. Background tabs still fire timers (at least once a minute),
  // so switching to another tab keeps the member online.
  useEffect(() => {
    if (!uid) return;
    const sb = supabaseBrowser();
    const tabId = getTabId();
    let token: string | null = null;
    let lastBeat = Date.now();
    let waking: Promise<unknown> | null = null;
    const beat = async () => {
      const now = Date.now();
      const gap = now - lastBeat;
      lastBeat = now;
      if (gap > WAKE_GAP_MS && !waking) {
        // This computer was asleep. Before telling the server we are back,
        // ask it to pause the running task using the last time it heard from
        // us, so the time asleep is not counted. Other beats wait for this.
        waking = Promise.resolve(sb.rpc("pause_after_sleep"))
          .then(() => announceTasksChanged())
          .catch(() => {})
          .finally(() => {
            waking = null;
          });
      }
      if (waking) await waking;
      sb.auth.getSession().then(({ data }) => {
        token = data.session?.access_token ?? token;
      });
      sb.rpc("heartbeat", { p_tab_id: tabId }).then(() => {});
    };
    beat();
    const keep = sb.auth.onAuthStateChange((_e, session) => {
      if (session?.access_token) token = session.access_token;
    });
    // The page is going away (tab closed, window closed, or a reload).
    // A keepalive request is allowed to finish after the page has gone.
    const onHide = () => {
      if (!token) return;
      fetch(`${SUPABASE_URL}/rest/v1/rpc/tab_closed`, {
        method: "POST",
        keepalive: true,
        headers: { "Content-Type": "application/json", apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` },
        body: JSON.stringify({ p_tab_id: tabId }),
      }).catch(() => {});
    };
    // Coming back from the browser's back/forward cache re-opens the tab.
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) beat();
    };
    const id = setInterval(beat, HEARTBEAT_MS);
    const onVisible = () => document.visibilityState === "visible" && beat();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", beat);
    window.addEventListener("pagehide", onHide);
    window.addEventListener("pageshow", onShow);
    return () => {
      clearInterval(id);
      keep.data.subscription.unsubscribe();
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", beat);
      window.removeEventListener("pagehide", onHide);
      window.removeEventListener("pageshow", onShow);
    };
  }, [uid]);

  const loadRunning = useCallback(async () => {
    if (!uid) return;
    const { data, error } = await supabaseBrowser()
      .from("tasks")
      .select("id,title,started_at,worked_seconds,auto_paused_at,status")
      .eq("user_id", uid)
      .or("started_at.not.is.null,auto_paused_at.not.is.null")
      .limit(10);
    if (error) return;
    const rows = data ?? [];
    const running = rows.find((r) => r.started_at) ?? null;
    const paused = running
      ? null
      : (rows.find((r) => !r.started_at && r.auto_paused_at && r.worked_seconds > 0 && (r.status === "pending" || r.status === "overdue")) ?? null);
    setRunningTask(running as Running);
    setPausedTask(paused as Paused);
  }, [uid]);
  // Three independent triggers, so the guard never depends on one of them:
  // the app's own announcement, live database updates, and a 15 second poll.
  useEffect(() => {
    loadRunning();
    window.addEventListener(TASKS_CHANGED, loadRunning);
    const id = setInterval(loadRunning, 15_000);
    // Coming back to the tab (or the laptop waking) refreshes at once.
    const onVisible = () => document.visibilityState === "visible" && loadRunning();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("online", loadRunning);
    return () => {
      window.removeEventListener(TASKS_CHANGED, loadRunning);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("online", loadRunning);
      clearInterval(id);
    };
  }, [loadRunning]);
  useTableChanges(["tasks"], loadRunning, !!uid);

  // Browser confirmation when closing or reloading the tab with a task running.
  // Browsers show their own fixed wording here; custom text is not allowed.
  const isRunning = !!runningTask;
  const [stayed, setStayed] = useState(false);
  const [armed, setArmed] = useState(true);

  useEffect(() => {
    if (!isRunning) {
      setStayed(false);
      return;
    }
    // Browsers only show the close confirmation on pages the person has
    // clicked or typed in since loading. If this page was just (re)opened
    // with a task already running, ask for one click so the guard is armed.
    const ua = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation;
    setArmed(ua ? ua.hasBeenActive : true);

    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "A task is running. If you close the app it will be discarded.";
      // First confirmation is the browser's. If the person chooses to stay,
      // this timer fires and the app shows its own second warning.
      window.setTimeout(() => setStayed(true), 400);
      return e.returnValue;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [isRunning]);

  // The app's own warning. A web page cannot react to the tab's close button
  // itself, so this appears as soon as the pointer leaves the top of the page
  // heading for the tab bar or the window's close button.
  const lastWarned = useRef(0);
  useEffect(() => {
    if (!isRunning) return;
    const onLeave = (e: MouseEvent) => {
      if (e.relatedTarget || e.clientY > 0) return;
      const now = Date.now();
      if (now - lastWarned.current < 60_000) return; // do not nag on every tab switch
      lastWarned.current = now;
      setStayed(true);
    };
    document.documentElement.addEventListener("mouseleave", onLeave);
    return () => document.documentElement.removeEventListener("mouseleave", onLeave);
  }, [isRunning]);

  const toast = useToast();
  const { items } = useNotifications();
  const reminderPending = items.some((n) => n.type === "reminder" && !n.read_at);
  const [resuming, setResuming] = useState(false);
  const resumePaused = useCallback(async () => {
    if (!pausedTask) return;
    setResuming(true);
    const { error } = await supabaseBrowser().rpc("start_task", { p_task_id: pausedTask.id });
    setResuming(false);
    if (error) return toast({ title: "Could not resume", body: error.message, tone: "error" });
    setPausedTask(null);
    announceTasksChanged();
  }, [pausedTask, toast]);

  const value = useMemo(
    () => ({ runningTask, pausedTask, graceMinutes, resumePaused }),
    [runningTask, pausedTask, graceMinutes, resumePaused],
  );
  return (
    <PresenceCtx.Provider value={value}>
      {children}

      {/* Shown once after a page load when a task is already running. */}
      <Modal open={isRunning && !armed} onClose={() => setArmed(true)} title="Your task is still running" width={440}
        footer={
          <Button variant="primary" onClick={() => setArmed(true)} autoFocus>
            Continue working
          </Button>
        }
      >
        <p className="text-sm">
          <span className="font-semibold">{runningTask?.title}</span> is running. Keep this tab open until you complete it.
        </p>
        <p className="mt-2 text-[13px] text-muted">
          If you close this tab while a task is running, the task is discarded unless you reopen the app within {graceMinutes}{" "}
          {graceMinutes === 1 ? "minute" : "minutes"}.
        </p>
        <p className="mt-2 text-[13px] text-muted">If you close your laptop instead, the task pauses by itself and you resume it when you are back.</p>
      </Modal>

      {/* The app's own warning: shown when the pointer heads for the tab bar or
          close button, and again if the person cancels the browser prompt. */}
      <Modal
        open={isRunning && stayed}
        onClose={() => setStayed(false)}
        title="Do not close this tab"
        width={480}
        footer={
          <>
            <Button variant="primary" onClick={() => setStayed(false)} autoFocus>
              Keep working
            </Button>
          </>
        }
      >
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 flex-none items-center justify-center rounded-full bg-danger-tint text-danger">
            <TriangleAlert size={20} />
          </span>
          <div>
            <p className="text-sm">
              <span className="font-semibold">{runningTask?.title}</span> is still running. If you close this tab, the task will be{" "}
              <span className="font-semibold text-danger">discarded</span> unless you reopen the app within {graceMinutes}{" "}
              {graceMinutes === 1 ? "minute" : "minutes"}, and your admin will be notified.
            </p>
            <p className="mt-2 text-[13px] text-muted">
              You can switch to other tabs. If you close your laptop instead, the task pauses by itself and you resume it when you are back.
            </p>
          </div>
        </div>
      </Modal>

      <ResumeGate open={!!pausedTask && !reminderPending} task={pausedTask} busy={resuming} onResume={resumePaused} />
      <ReminderGate />
    </PresenceCtx.Provider>
  );
}

function clock(total: number) {
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

/** Always-visible strip under the top bar while a task is running or paused. */
export function RunningBar() {
  const { runningTask, pausedTask, graceMinutes, resumePaused } = usePresence();
  const [, setTick] = useState(0);
  const on = !!runningTask;
  useEffect(() => {
    if (!on) return;
    const id = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [on]);
  const shown = runningTask ?? pausedTask;
  return (
    <AnimatePresence>
      {shown ? (
        <motion.div
          key={runningTask ? "running" : "paused"}
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -8 }}
          className="mx-auto mt-3 w-full max-w-[1280px] px-4 sm:px-6 lg:px-8"
          role="status"
        >
          {runningTask ? (
            <div
              className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl border px-4 py-2.5 text-[13px]"
              style={{ borderColor: "var(--running)", background: "var(--success-tint)" }}
            >
              <span className="live-dot" aria-hidden />
              <span className="font-semibold" style={{ color: "var(--running)" }}>
                Task running
              </span>
              <span className="min-w-0 max-w-full truncate font-medium">{runningTask.title}</span>
              <span className="font-semibold tnum">{clock(workedSeconds(runningTask))}</span>
              <span className="text-muted sm:ml-auto">
                Keep this tab open. Closing the laptop pauses the task; closing the tab discards it unless you return within {graceMinutes} min.
              </span>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-accent/60 bg-accent-tint px-4 py-2.5 text-[13px]">
              <span className="font-semibold text-accent-ink">Task paused</span>
              <span className="min-w-0 max-w-full truncate font-medium">{pausedTask?.title}</span>
              <span className="font-semibold tnum">{clock(pausedTask?.worked_seconds ?? 0)}</span>
              <Button size="sm" variant="primary" className="min-h-9 sm:ml-auto" onClick={resumePaused}>
                <Play size={14} /> Resume task
              </Button>
            </div>
          )}
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

/** Plays the siren in a loop while `active`, until the component hides. */
function useSiren(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const a = new Audio("/sounds/reminder-siren.mp3");
    a.loop = true;
    const stopListening = () => {
      window.removeEventListener("pointerdown", tryPlay);
      window.removeEventListener("keydown", tryPlay);
    };
    function tryPlay() {
      a.play().then(stopListening).catch(() => {});
    }
    tryPlay();
    // Browsers block sound until the page has been clicked or typed in at least
    // once; start the siren on the first interaction in that case.
    window.addEventListener("pointerdown", tryPlay);
    window.addEventListener("keydown", tryPlay);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      stopListening();
      a.pause();
      a.currentTime = 0;
      document.body.style.overflow = prev;
    };
  }, [active]);
}

/** Full-screen "your task was paused" pop-up. The siren plays until Resume is clicked. */
function ResumeGate({ open, task, busy, onResume }: { open: boolean; task: Paused; busy: boolean; onResume: () => void }) {
  useSiren(open);
  return (
    <AnimatePresence>
      {open && task ? (
        <motion.div
          className="fixed inset-0 z-[90] flex items-center justify-center bg-backdrop p-4 backdrop-blur-md"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          role="alertdialog"
          aria-modal="true"
          aria-label="Your task was paused"
        >
          <motion.div
            className="card w-full max-w-[440px] overflow-hidden p-6 text-center sm:p-8"
            style={{ borderColor: "var(--accent)" }}
            initial={{ opacity: 0, y: 24, scale: 0.92 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, scale: 0.96 }}
            transition={{ type: "spring", stiffness: 320, damping: 22 }}
          >
            <motion.span
              className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-accent-tint text-accent-ink"
              animate={{ rotate: [0, -12, 12, -8, 8, 0] }}
              transition={{ duration: 0.9, repeat: Infinity, repeatDelay: 0.6 }}
            >
              <Siren size={30} />
            </motion.span>
            <h2 className="mt-5 text-2xl font-bold">Your task was paused</h2>
            <p className="mt-3 break-words text-sm">
              Your laptop was closed, so <span className="font-semibold">{task.title}</span> was paused. The time you were away was not counted.
            </p>
            <p className="mt-2 text-[13px] text-muted tnum">{clock(task.worked_seconds)} worked so far</p>
            <Button variant="primary" className="mt-6 w-full" onClick={onResume} loading={busy} autoFocus>
              <Play size={16} /> Resume task
            </Button>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

/** Full-screen reminder that cannot be dismissed except by acknowledging it. */
function ReminderGate() {
  const { items, markRead } = useNotifications();
  const pending = useMemo(() => items.filter((n) => n.type === "reminder" && !n.read_at), [items]);
  const open = pending.length > 0;
  useSiren(open);

  function acknowledge() {
    pending.forEach((n) => markRead(n.id));
  }

  return (
    <AnimatePresence>
      {open ? (
        <motion.div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-backdrop p-4 backdrop-blur-md"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          role="alertdialog"
          aria-modal="true"
          aria-label="Reminder from admin"
        >
          <motion.div
            className="card w-full max-w-[440px] overflow-hidden p-6 text-center sm:p-8"
            style={{ borderColor: "var(--danger-line)" }}
            initial={{ opacity: 0, y: 24, scale: 0.92 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, scale: 0.96 }}
            transition={{ type: "spring", stiffness: 320, damping: 22 }}
          >
            <motion.span
              className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-danger-tint text-danger"
              animate={{ rotate: [0, -12, 12, -8, 8, 0] }}
              transition={{ duration: 0.9, repeat: Infinity, repeatDelay: 0.6 }}
            >
              <Siren size={30} />
            </motion.span>
            <h2 className="mt-5 text-2xl font-bold">Reminder from your admin</h2>
            <div className="mt-3 flex flex-col gap-2">
              {pending.slice(0, 3).map((n) => (
                <p key={n.id} className="break-words text-sm text-ink">
                  {n.body}
                </p>
              ))}
            </div>
            <p className="mt-3 text-[13px] text-muted">You need to acknowledge this to keep using the app.</p>
            <Button variant="primary" className="mt-6 w-full" onClick={acknowledge} autoFocus>
              Sorry, starting now
            </Button>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
