import type { QueueTask, QueueTaskPage } from "@/entities/task/state";

export interface QueueDigest {
  needsInput: QueueTask[];
  active: QueueTask[];
  failed: QueueTask[];
  done: QueueTask[];
  /** All listed successes; `done` holds only the newest QUEUE_DIGEST_DONE_LIMIT of them. */
  doneTotal: number;
}

export type QueueDigestGroup = "needsInput" | "active" | "failed" | "done";

/** How many recent successes the drawer lists; the queue page has the full history. */
export const QUEUE_DIGEST_DONE_LIMIT = 5;

const ACTIVE_STATES: ReadonlySet<QueueTask["state"]> = new Set([
  "awaiting_input",
  "queued",
  "running",
  "paused",
]);

/**
 * Group tasks for the queue drawer by what the operator should do next. Every active task is
 * listed, so the drawer always explains the pill's server-side counts. A finished task is only
 * listed while it is the newest task of its shot (the API lists newest first): a failure that
 * was later retried is not reported again. Tasks without a shot are kept individually.
 */
export function digestQueueTasks(tasks: readonly QueueTask[]): QueueDigest {
  const seenShots = new Set<string>();
  const digest: QueueDigest = { needsInput: [], active: [], failed: [], done: [], doneTotal: 0 };
  for (const task of tasks) {
    const supersededFinish =
      !ACTIVE_STATES.has(task.state) && task.shot_id !== null && seenShots.has(task.shot_id);
    if (task.shot_id) seenShots.add(task.shot_id);
    if (supersededFinish) continue;
    switch (task.state) {
      case "awaiting_input":
        digest.needsInput.push(task);
        break;
      case "queued":
      case "running":
      case "paused":
        digest.active.push(task);
        break;
      case "failed":
      case "poll_timeout":
        digest.failed.push(task);
        break;
      case "succeeded":
        digest.doneTotal += 1;
        if (digest.done.length < QUEUE_DIGEST_DONE_LIMIT) digest.done.push(task);
        break;
      default:
        break;
    }
  }
  return digest;
}

export interface QueuePillStatus {
  running: number;
  needsInput: number;
  failed: number;
}

/**
 * Counts for the queue pill. Running and needs-input come from the server summary (all tasks
 * of the project); failures come from the digest so a failure that was retried disappears.
 */
export function queuePillStatus(page: QueueTaskPage | undefined): QueuePillStatus {
  if (!page) return { running: 0, needsInput: 0, failed: 0 };
  const needsInput = page.summary.awaiting_input_tasks;
  return {
    // awaiting_input tasks are a subset of active_tasks.
    running: Math.max(0, page.summary.active_tasks - needsInput),
    needsInput,
    failed: digestQueueTasks(page.items).failed.length,
  };
}
