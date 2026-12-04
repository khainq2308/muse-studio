import {
  isReferenceImageJobFinished,
  isReferenceImageJobWaiting,
  type ReferenceImageJob,
} from "@/entities/reference-image/state";

/**
 * A first frame that is being rendered (`running`), waits its turn in a batch (`queued`), or
 * whose image model asked the operator a question (`asking`).
 */
export type FramePending = "queued" | "running" | "asking";

export interface FirstFrameBatchProgress {
  id: string;
  jobs: ReferenceImageJob[];
  done: number;
  /** Jobs the server marked failed. */
  failed: ReferenceImageJob[];
  /** Queued or running but silent: the worker is gone (never also counted as failed). */
  stalled: ReferenceImageJob[];
  /**
   * Failed and stalled jobs that are still their shot's newest first-frame job. A shot that got a
   * newer job since (an answered question, a single regenerate) is left out, so a retry never
   * pays twice for the same frame.
   */
  retryable: ReferenceImageJob[];
  /** Jobs whose image model asked a question and waits for the operator's answer. */
  waiting: ReferenceImageJob[];
  /** Queued or running and still reported by the worker. */
  active: number;
  /** `stalled.length`. */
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
    if (isActive(job)) {
      pendingByShot.set(
        shotId,
        isReferenceImageJobWaiting(job) ? "asking" : job.state === "queued" ? "queued" : "running",
      );
    }
  }
  const batchId = jobs.find((job) => job.batch_id)?.batch_id ?? null;
  let batch: FirstFrameBatchProgress | null = null;
  if (batchId) {
    const batchJobs = jobs.filter((job) => job.batch_id === batchId);
    const failed = batchJobs.filter((job) => job.state === "failed");
    const stalled = batchJobs.filter(
      (job) => job.stale && !isReferenceImageJobFinished({ ...job, stale: false }),
    );
    batch = {
      id: batchId,
      jobs: batchJobs,
      done: batchJobs.filter((job) => job.state === "succeeded").length,
      failed,
      stalled,
      retryable: [...failed, ...stalled].filter(
        (job) => latestByShot.get(job.target_id)?.id === job.id,
      ),
      waiting: batchJobs.filter(isReferenceImageJobWaiting),
      active: batchJobs.filter(isActive).length,
      stale: stalled.length,
    };
  }
  return { latestByShot, pendingByShot, batch, anyActive: pendingByShot.size > 0 };
}
