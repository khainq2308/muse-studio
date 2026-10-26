import type { ExportJob } from "@/entities/export/api";
import type { ProjectShot } from "@/entities/shot/api";
import { navigatorOrder } from "@/entities/shot/order";
import { isShotBlocked } from "@/entities/shot/status";
import i18n from "@/lib/i18n";

/** Shot fields the overview reads; everything else in `ProjectShotOut` is irrelevant here. */
export type ProgressShot = Pick<
  ProjectShot,
  | "id"
  | "scene_id"
  | "sequence_index"
  | "generation_state"
  | "approval_state"
  | "selected_take_id"
  | "lint_report"
  | "last_frame_asset_id"
>;

/** In-browser limit for a project poster (a full PNG frame), as for Shot stage frames. */
export const POSTER_MAX_BYTES = 20 * 1024 * 1024;

/**
 * The frame that stands for a project: the last frame of the first shot, in Shot stage order,
 * that has a selected take. There is no poster endpoint; this is an existing frame asset.
 */
export function posterFrame(shots: readonly ProgressShot[]): string | null {
  return (
    navigatorOrder(shots).find((shot) => shot.selected_take_id && shot.last_frame_asset_id)
      ?.last_frame_asset_id ?? null
  );
}

export interface ProjectProgress {
  total: number;
  /** Shots with a selected take, i.e. ready for the timeline. */
  withTake: number;
  approved: number;
  blocked: number;
  failed: number;
  /** Queued or running in the generation queue. */
  inFlight: number;
}

/**
 * Where the next action takes the user; module names match the project routes, except
 * `fix_connection`, which opens the workspace-level Connections page. A retry of failed shots
 * carries `connectionProblem` when an enabled connection is missing or unhealthy, so the copy
 * can say generation may fail until it is fixed; a step that would generate (`pick_takes`,
 * `wait_generation`) becomes `fix_connection` instead, because that is what unblocks it.
 */
export type NextStep =
  | { kind: "import_script"; module: "script-studio" }
  | { kind: "answer_question"; module: "queue-monitor"; count: number }
  | {
      kind: "resolve_blocked";
      module: "shot-board";
      count: number;
      shotId: string;
      /** Shot Board tab that explains the block: lint issues or the generation state. */
      tab: "prompt" | "details";
    }
  | { kind: "check_failed"; module: "queue-monitor"; count: number; connectionProblem?: true }
  | {
      kind: "pick_takes";
      module: "shot-board";
      count: number;
      shotId: string;
    }
  | { kind: "wait_generation"; module: "queue-monitor"; count: number }
  | {
      kind: "fix_connection";
      /** Workspace route `/connections`, not a project module. */
      module: "connections";
      /** Shots that wait for generation (to take, or already queued/running). */
      count: number;
    }
  | { kind: "assemble"; module: "timeline-editor" }
  | { kind: "wait_export"; module: "deliver"; count: number }
  | { kind: "export_failed"; module: "deliver" }
  | { kind: "deliver"; module: "deliver" };

/**
 * What the overview already knows beyond the shot list. Every field is optional: a missing one
 * means "not known (yet)" and never changes the step, so a slow or failed request cannot
 * produce a wrong instruction.
 */
export interface NextStepContext {
  /** Provider questions waiting for an answer (`summary.awaiting_input_tasks` of the queue). */
  awaitingInput?: number;
  /** An enabled connection is missing or its last health check failed. */
  connectionProblem?: boolean;
  /**
   * Export history of the project, or undefined when it was not requested or has not loaded.
   * It is only consulted once every shot has a take (see `shouldReadExports`). Newest first,
   * as the backend lists it (at most the 20 most recent jobs).
   */
  exports?: readonly Pick<ExportJob, "state">[];
}

function isInFlight(shot: ProgressShot): boolean {
  return shot.generation_state === "queued" || shot.generation_state === "running";
}

export function summarizeProgress(shots: readonly ProgressShot[]): ProjectProgress {
  return {
    total: shots.length,
    withTake: shots.filter((shot) => shot.selected_take_id !== null).length,
    approved: shots.filter((shot) => shot.approval_state === "approved").length,
    blocked: shots.filter(isShotBlocked).length,
    failed: shots.filter((shot) => shot.generation_state === "failed").length,
    inFlight: shots.filter(isInFlight).length,
  };
}

/**
 * The single most useful next action for a project, from real shot fields plus what the page
 * already loaded (see {@link NextStepContext}). Order: nothing to work on, a provider question
 * waiting for the user, blockers, failures, missing takes, waiting for the queue, then the
 * delivery chain: an export in progress, a finished export to download, a failed export,
 * and finally assembling and exporting. Blockers come before failures because they stop
 * downstream generation entirely; a question comes first because it holds a task.
 */
export function deriveNextStep(
  shots: readonly ProgressShot[],
  context: NextStepContext = {},
): NextStep {
  if (shots.length === 0) return { kind: "import_script", module: "script-studio" };

  const awaitingInput = context.awaitingInput ?? 0;
  if (awaitingInput > 0) {
    return { kind: "answer_question", module: "queue-monitor", count: awaitingInput };
  }
  const connectionProblem = context.connectionProblem === true;
  const connection = connectionProblem ? ({ connectionProblem: true } as const) : {};

  // Filter the whole project in Shot Board navigator order, so "first" names the shot the rail
  // lists first. (Ordering a filtered subset would reorder scenes by their first match.)
  const ordered = navigatorOrder(shots);
  const blocked = ordered.filter(isShotBlocked);
  const firstBlocked = blocked[0];
  if (firstBlocked) {
    return {
      kind: "resolve_blocked",
      module: "shot-board",
      count: blocked.length,
      shotId: firstBlocked.id,
      tab: firstBlocked.lint_report.some((issue) => issue.severity === "blocker")
        ? "prompt"
        : "details",
    };
  }

  const failed = shots.filter((shot) => shot.generation_state === "failed");
  if (failed.length > 0) {
    return { kind: "check_failed", module: "queue-monitor", count: failed.length, ...connection };
  }

  const needsTake = ordered.filter((shot) => shot.selected_take_id === null && !isInFlight(shot));
  const firstNeedsTake = needsTake[0];
  if (firstNeedsTake) {
    if (connectionProblem) {
      return { kind: "fix_connection", module: "connections", count: needsTake.length };
    }
    return {
      kind: "pick_takes",
      module: "shot-board",
      count: needsTake.length,
      shotId: firstNeedsTake.id,
    };
  }

  const inFlight = shots.filter(isInFlight).length;
  if (inFlight > 0) {
    if (connectionProblem) {
      return { kind: "fix_connection", module: "connections", count: inFlight };
    }
    return { kind: "wait_generation", module: "queue-monitor", count: inFlight };
  }

  const exports = context.exports;
  if (exports && exports.length > 0) {
    const running = exports.filter((job) => job.state === "queued" || job.state === "running");
    if (running.length > 0) {
      return { kind: "wait_export", module: "deliver", count: running.length };
    }
    // The history is newest first and capped at 20 jobs by the backend, so only the newest
    // finished job is trusted. A cancel is the operator's own choice, not an outcome: it is
    // skipped, which leaves an older success deliverable and "no export yet" as assemble.
    const latestFinished = exports.find((job) => job.state !== "canceled");
    if (latestFinished?.state === "succeeded") return { kind: "deliver", module: "deliver" };
    if (latestFinished) return { kind: "export_failed", module: "deliver" };
  }
  return { kind: "assemble", module: "timeline-editor" };
}

/**
 * Whether the export history can change the answer, i.e. every earlier step is done. The
 * backend has no per-project summary endpoint, and the overview already pays one
 * `GET /shots` per project card, so the export history (`GET .../timeline/exports`) is read
 * only for the hero project and only at this point, not for every card.
 */
export function shouldReadExports(
  shots: readonly ProgressShot[],
  context: Omit<NextStepContext, "exports"> = {},
): boolean {
  return deriveNextStep(shots, context).kind === "assemble";
}

export function nextStepCopy(step: NextStep): { title: string; detail: string; action: string } {
  const copy = baseNextStepCopy(step);
  if ("connectionProblem" in step && step.connectionProblem) {
    return {
      ...copy,
      detail: `${copy.detail} ${i18n.t("workspace-overview:nextSteps.connectionHint", {
        defaultValue:
          "A connection needs attention, so generation may fail. Check Connections first.",
      })}`,
    };
  }
  return copy;
}

function baseNextStepCopy(step: NextStep): { title: string; detail: string; action: string } {
  switch (step.kind) {
    case "answer_question":
      return {
        title: i18n.t("workspace-overview:nextSteps.answerQuestion.title", {
          count: step.count,
          defaultValue: `Answer ${step.count} provider question${step.count === 1 ? "" : "s"}`,
        }),
        detail: i18n.t("workspace-overview:nextSteps.answerQuestion.detail", {
          defaultValue: "The provider is waiting for your answer before it continues.",
        }),
        action: i18n.t("workspace-overview:nextSteps.answerQuestion.action", {
          defaultValue: "Open Generation Queue",
        }),
      };
    case "wait_export":
      return {
        title: i18n.t("workspace-overview:nextSteps.waitExport.title", {
          count: step.count,
          defaultValue: `${step.count} export${step.count === 1 ? "" : "s"} rendering`,
        }),
        detail: i18n.t("workspace-overview:nextSteps.waitExport.detail", {
          defaultValue: "An MP4 is being rendered and verified. Follow it in Deliver.",
        }),
        action: i18n.t("workspace-overview:nextSteps.waitExport.action", {
          defaultValue: "Open Deliver",
        }),
      };
    case "deliver":
      return {
        title: i18n.t("workspace-overview:nextSteps.deliver.title", {
          defaultValue: "Download your MP4",
        }),
        detail: i18n.t("workspace-overview:nextSteps.deliver.detail", {
          defaultValue: "A verified export is ready. Preview and download it, or export again.",
        }),
        action: i18n.t("workspace-overview:nextSteps.deliver.action", {
          defaultValue: "Open Deliver",
        }),
      };
    case "export_failed":
      return {
        title: i18n.t("workspace-overview:nextSteps.exportFailed.title", {
          defaultValue: "Export did not finish",
        }),
        detail: i18n.t("workspace-overview:nextSteps.exportFailed.detail", {
          defaultValue: "No export of this project succeeded. Open Deliver to see why and retry.",
        }),
        action: i18n.t("workspace-overview:nextSteps.exportFailed.action", {
          defaultValue: "Open Deliver",
        }),
      };
    case "import_script":
      return {
        title: i18n.t("workspace-overview:nextSteps.importScript.title", {
          defaultValue: "Import a script",
        }),
        detail: i18n.t("workspace-overview:nextSteps.importScript.detail", {
          defaultValue:
            "This project has no shots yet. Import a script to break it into scenes and shots.",
        }),
        action: i18n.t("workspace-overview:nextSteps.importScript.action", {
          defaultValue: "Open Script & Story Bible",
        }),
      };
    case "resolve_blocked":
      return {
        title: i18n.t("workspace-overview:nextSteps.resolveBlocked.title", {
          count: step.count,
          defaultValue: `Resolve ${step.count} blocked shot${step.count === 1 ? "" : "s"}`,
        }),
        detail: i18n.t("workspace-overview:nextSteps.resolveBlocked.detail", {
          defaultValue:
            "A missing reference, a missing upstream frame or a lint blocker stops generation. Open the first blocked shot to see why.",
        }),
        action: i18n.t("workspace-overview:nextSteps.resolveBlocked.action", {
          defaultValue: "Open first blocked shot",
        }),
      };
    case "check_failed":
      return {
        title: i18n.t("workspace-overview:nextSteps.checkFailed.title", {
          count: step.count,
          defaultValue: `Check ${step.count} failed shot${step.count === 1 ? "" : "s"}`,
        }),
        detail: i18n.t("workspace-overview:nextSteps.checkFailed.detail", {
          defaultValue:
            "The last generation of these shots failed. The queue shows each task's error.",
        }),
        action: i18n.t("workspace-overview:nextSteps.checkFailed.action", {
          defaultValue: "Open Generation Queue",
        }),
      };
    case "pick_takes":
      return {
        title: i18n.t("workspace-overview:nextSteps.pickTakes.title", {
          count: step.count,
          defaultValue: `${step.count} shot${step.count === 1 ? "" : "s"} need a take`,
        }),
        detail: i18n.t("workspace-overview:nextSteps.pickTakes.detail", {
          defaultValue:
            "No take is selected and nothing is generating. Generate a take, or review existing takes and select one for the timeline.",
        }),
        action: i18n.t("workspace-overview:nextSteps.pickTakes.action", {
          defaultValue: "Open Shot Board",
        }),
      };
    case "wait_generation":
      return {
        title: i18n.t("workspace-overview:nextSteps.waitGeneration.title", {
          count: step.count,
          defaultValue: `${step.count} shot${step.count === 1 ? "" : "s"} generating`,
        }),
        detail: i18n.t("workspace-overview:nextSteps.waitGeneration.detail", {
          defaultValue: "Tasks are queued or running. Follow them in the queue.",
        }),
        action: i18n.t("workspace-overview:nextSteps.waitGeneration.action", {
          defaultValue: "Open Generation Queue",
        }),
      };
    case "fix_connection":
      return {
        title: i18n.t("workspace-overview:nextSteps.fixConnection.title", {
          defaultValue: "Fix a connection before generating",
        }),
        detail: i18n.t("workspace-overview:nextSteps.fixConnection.detail", {
          defaultValue:
            "No usable connection is available, so generation would fail. Check the connection's health and credentials.",
        }),
        action: i18n.t("workspace-overview:nextSteps.fixConnection.action", {
          defaultValue: "Open Connections",
        }),
      };
    case "assemble":
      return {
        title: i18n.t("workspace-overview:nextSteps.assemble.title", {
          defaultValue: "Assemble and export",
        }),
        detail: i18n.t("workspace-overview:nextSteps.assemble.detail", {
          defaultValue: "Every shot has a selected take. Assemble the timeline and export an MP4.",
        }),
        action: i18n.t("workspace-overview:nextSteps.assemble.action", {
          defaultValue: "Open Timeline & Export",
        }),
      };
  }
}
