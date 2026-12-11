import type { StoryBibleEntity } from "@/entities/story-bible/api";
import { isSetImageJob, setJobTarget } from "@/entities/story-bible/set-target";
import type { Connection } from "@/entities/connection/api";
import {
  isReferenceImageJobWaiting,
  type ReferenceImageJob,
} from "@/entities/reference-image/state";
import type { ProjectShot } from "@/entities/shot/api";
import { navigatorOrder } from "@/entities/shot/order";
import { isShotBlocked } from "@/entities/shot/status";
import { digestQueueTasks } from "@/entities/task/digest";
import type { QueueTask, QueueTaskPage } from "@/entities/task/state";

export type AttentionShot = Pick<
  ProjectShot,
  | "id"
  | "scene_id"
  | "sequence_index"
  | "title"
  | "generation_state"
  | "lint_report"
  | "selected_take_id"
  | "last_frame_asset_id"
  | "first_frame_asset_id"
>;

/** Why a blocked shot cannot generate; the Shot stage tab that explains it follows from this. */
export type BlockReason = "upstream_frame" | "reference" | "lint";

/** Health states that stop or degrade generation; `unknown` (never checked) is not one. */
export type ConnectionProblem = "degraded" | "auth_error" | "unavailable";

/** Work waiting on the user. Each item links to where it is resolved. */
export type AttentionItem =
  | { kind: "no_connection" }
  | {
      kind: "connection_issue";
      connection: Pick<Connection, "id" | "name"> & { health_state: ConnectionProblem };
    }
  | { kind: "needs_input"; task: QueueTask; shot: AttentionShot | undefined }
  /** Questions beyond the newest tasks the page reads; answered in the queue. */
  | { kind: "more_questions"; count: number }
  | { kind: "failed"; shot: AttentionShot }
  | { kind: "blocked"; shot: AttentionShot; reason: BlockReason }
  | { kind: "needs_take"; shot: AttentionShot }
  /**
   * Image jobs whose model asked a question and keeps its conversation open (ADR-020); a batch
   * of first frames waits until it is answered. Answered where the image is used.
   */
  | {
      kind: "image_questions";
      count: number;
      target: "shot_first_frame" | "bible_entry" | "set";
      /** For a set image: the location code and camera id the question is about. */
      set?: string;
      cam?: string;
    }
  /** Several shots without a take: one row, resolved by a batch launch on the storyboard. */
  | { kind: "needs_takes"; shots: AttentionShot[] };

function isConnectionProblem(state: Connection["health_state"]): state is ConnectionProblem {
  return state === "degraded" || state === "auth_error" || state === "unavailable";
}

/**
 * The reason a blocked shot shows first, matching the Shot stage tab the overview's next step
 * opens: a lint blocker is explained on Prompt & lint, a blocked generation state on Details.
 */
export function blockReason(
  shot: Pick<ProjectShot, "generation_state" | "lint_report">,
): BlockReason {
  if (shot.lint_report.some((issue) => issue.severity === "blocker")) return "lint";
  if (shot.generation_state === "blocked_upstream_frame") return "upstream_frame";
  return "reference";
}

/**
 * Workspace connection problems: none enabled, then each enabled connection whose last health
 * check failed. They stop every project from generating, so they do not depend on a project.
 */
export function connectionAttention(
  connections: readonly Pick<Connection, "id" | "name" | "enabled" | "health_state">[],
): AttentionItem[] {
  const enabled = connections.filter((connection) => connection.enabled);
  const items: AttentionItem[] = enabled.length === 0 ? [{ kind: "no_connection" }] : [];
  for (const connection of enabled) {
    const health = connection.health_state;
    if (isConnectionProblem(health)) {
      items.push({
        kind: "connection_issue",
        connection: { id: connection.id, name: connection.name, health_state: health },
      });
    }
  }
  return items;
}

/**
 * What needs the user in one project, one row per shot (a question beats a failure, which
 * beats a block, which beats a missing take), in Shot stage order:
 * - provider questions (`awaiting_input`), then a count of questions outside the task window;
 * - shots whose last generation failed, blocked shots, then shots with no selected take that
 *   have no active task and are not generating (one grouped row when there are several: they
 *   are all resolved the same way, so 59 identical rows would only bury the rest).
 *
 * `generating` (queued or running tasks) is information, not work for the user, and is
 * returned apart from the items. Paused tasks are neither.
 */
/** How many things the items stand for: a grouped row counts each of its shots. */
export function attentionCount(items: readonly AttentionItem[]): number {
  return items.reduce(
    (sum, item) =>
      sum +
      (item.kind === "needs_takes"
        ? item.shots.length
        : item.kind === "image_questions"
          ? item.count
          : 1),
    0,
  );
}

/**
 * Image jobs waiting on the operator, one row per place they are answered: first frames on the
 * storyboard, Story Bible references in the Story Bible. Shown before the shot rows.
 */
export function imageQuestionAttention(
  jobs: readonly ReferenceImageJob[],
  entries: readonly StoryBibleEntity[] = [],
): AttentionItem[] {
  const items: AttentionItem[] = [];
  for (const target of ["shot_first_frame", "bible_entry"] as const) {
    const count = jobs.filter(
      (job) => job.target_kind === target && isReferenceImageJobWaiting(job),
    ).length;
    if (count > 0) items.push({ kind: "image_questions", count, target });
  }
  // A set's floor plan and camera views are answered on the set design stage.
  const setJobs = jobs.filter((job) => isSetImageJob(job) && isReferenceImageJobWaiting(job));
  if (setJobs.length > 0) {
    const where = setJobTarget(setJobs[0], entries);
    items.push({
      kind: "image_questions",
      count: setJobs.length,
      target: "set",
      set: where?.entry.code_name,
      cam: where?.cameraId,
    });
  }
  return items;
}

export function projectAttention(
  shots: readonly AttentionShot[],
  tasks: Pick<QueueTaskPage, "items" | "summary">,
): { items: AttentionItem[]; generating: number } {
  const digest = digestQueueTasks(tasks.items);
  const byId = new Map(shots.map((shot) => [shot.id, shot]));
  const listed = new Set<string>();
  const items: AttentionItem[] = [];

  for (const task of digest.needsInput) {
    listed.add(task.shot_id);
    items.push({ kind: "needs_input", task, shot: byId.get(task.shot_id) });
  }
  const hiddenQuestions = tasks.summary.awaiting_input_tasks - digest.needsInput.length;
  if (hiddenQuestions > 0) items.push({ kind: "more_questions", count: hiddenQuestions });

  const busy = new Set(digest.active.map((task) => task.shot_id));
  const ordered = navigatorOrder(shots).filter((shot) => !listed.has(shot.id));
  const failed = ordered.filter((shot) => shot.generation_state === "failed");
  const blocked = ordered.filter(
    (shot) => shot.generation_state !== "failed" && isShotBlocked(shot),
  );
  const needsTake = ordered.filter(
    (shot) =>
      shot.selected_take_id === null &&
      shot.generation_state !== "failed" &&
      shot.generation_state !== "queued" &&
      shot.generation_state !== "running" &&
      !isShotBlocked(shot) &&
      !busy.has(shot.id),
  );
  items.push(
    ...failed.map((shot) => ({ kind: "failed" as const, shot })),
    ...blocked.map((shot) => ({ kind: "blocked" as const, shot, reason: blockReason(shot) })),
  );
  if (needsTake.length === 1) items.push({ kind: "needs_take", shot: needsTake[0]! });
  if (needsTake.length > 1) items.push({ kind: "needs_takes", shots: needsTake });

  const generating = digest.active.filter(
    (task) => task.state === "queued" || task.state === "running",
  ).length;
  return { items, generating };
}
