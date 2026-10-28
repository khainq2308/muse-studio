import { useCallback, useEffect, useRef, useState } from "react";
import { QUEUE_POLL_WINDOW_MS, getQueuePollIntervalMs } from "@/entities/task/state";
import type { components } from "@/lib/api/schema";

/**
 * Run history polling (FRONTEND_ARCHITECTURE section 5.1): poll only while a run is `running`
 * (the backend advances it asynchronously while it waits on generation or export), back off
 * 2 s -> 5 s -> 10 s and stop after the shared 30-minute window. `waiting_approval` needs the
 * operator, and `succeeded | failed | canceled` are terminal, so neither keeps polling.
 */
export type WorkflowRunStatus = components["schemas"]["WorkflowRunSummaryOut"]["status"];

export const WORKFLOW_RUN_POLL_WINDOW_MS = QUEUE_POLL_WINDOW_MS;

export function isWorkflowRunActive(status: WorkflowRunStatus | undefined): boolean {
  return status === "running";
}

/** Refetch interval for run data given the statuses it holds and the time since polling began. */
export function workflowRunRefetchInterval(
  statuses: readonly (WorkflowRunStatus | undefined)[],
  elapsedMs: number,
): number | false {
  if (!statuses.some(isWorkflowRunActive)) return false;
  return getQueuePollIntervalMs(elapsedMs);
}

/**
 * Bounded polling window shared by the run list and the selected run. `restart` begins a new
 * window (a run was started, approved or canceled, or the user pressed Refresh); `stopped` is
 * true once the window ended while a run is still `running`.
 */
export function useRunPollWindow(resetKey: string, active: boolean) {
  const startRef = useRef(Date.now());
  const [stopped, setStopped] = useState(false);
  const [epoch, setEpoch] = useState(0);

  useEffect(() => {
    startRef.current = Date.now();
    setStopped(false);
  }, [resetKey]);

  useEffect(() => {
    if (!active || stopped) return;
    // A single timeout only flips the notice; polling itself is TanStack Query's refetchInterval.
    const remaining = Math.max(0, WORKFLOW_RUN_POLL_WINDOW_MS - (Date.now() - startRef.current));
    const timer = setTimeout(() => setStopped(true), remaining);
    return () => clearTimeout(timer);
  }, [active, stopped, resetKey, epoch]);

  const elapsedMs = useCallback(() => Date.now() - startRef.current, []);
  const restart = useCallback(() => {
    startRef.current = Date.now();
    setStopped(false);
    setEpoch((value) => value + 1);
  }, []);
  return { elapsedMs, restart, stopped: stopped && active, epoch };
}
