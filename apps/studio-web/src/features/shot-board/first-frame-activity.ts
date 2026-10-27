import {
  isReferenceImageJobFinished,
  type ReferenceImageJob,
} from "@/entities/reference-image/state";

/** A first frame that is being rendered (`running`) or waits its turn in a batch (`queued`). */
export type FramePending = "queued" | "running";

export interface FirstFrameBatchProgress {
  id: string;
  jobs: ReferenceImageJob[];
  done: number;
  failed: ReferenceImageJob[];
  /** Queued or running and still reported by the worker. */
  active: number;
  /** Queued or running but silent: the worker is gone. */
  stale: number;
}

export interface FirstFrameActivity {
  /** Newest first-frame job of each shot. */
  latestByShot: ReadonlyMap<string, ReferenceImageJob>;
  pendingByShot: ReadonlyMap<string, FramePending>;
  /** The newest bulk request, whether it is still running or not. */
  batch: FirstFrameBatchProgress | null;
  anyActive: boolean;
}

export const EMPTY_FIRST_FRAME_ACTIVITY: FirstFrameActivity = {
  latestByShot: new Map(),
  pendingByShot: new Map(),
  batch: null,
  anyActive: false,
};

function isActive(job: ReferenceImageJob): boolean {
  return !isReferenceImageJobFinished(job);
}

/**
 * Derives what the Shot stage shows from the server's first-frame jobs (newest first), so the
 * state survives a reload: per-shot pending markers and the progress of the newest batch.
 */
export function summarizeFirstFrameJobs(
  jobs: readonly ReferenceImageJob[] | undefined,
): FirstFrameActivity {
  if (!jobs || jobs.length === 0) return EMPTY_FIRST_FRAME_ACTIVITY;
  const latestByShot = new Map<string, ReferenceImageJob>();
  for (const job of jobs) {
    if (!latestByShot.has(job.target_id)) latestByShot.set(job.target_id, job);
  }
  const pendingByShot = new Map<string, FramePending>();
  for (const [shotId, job] of latestByShot) {
    if (isActive(job)) pendingByShot.set(shotId, job.state === "running" ? "running" : "queued");
  }
  const batchId = jobs.find((job) => job.batch_id)?.batch_id ?? null;
  let batch: FirstFrameBatchProgress | null = null;
  if (batchId) {
    const batchJobs = jobs.filter((job) => job.batch_id === batchId);
    batch = {
      id: batchId,
      jobs: batchJobs,
      done: batchJobs.filter((job) => job.state === "succeeded").length,
      failed: batchJobs.filter((job) => job.state === "failed"),
      active: batchJobs.filter(isActive).length,
      stale: batchJobs.filter(
        (job) => job.stale && (job.state === "queued" || job.state === "running"),
      ).length,
    };
  }
  return { latestByShot, pendingByShot, batch, anyActive: pendingByShot.size > 0 };
}
