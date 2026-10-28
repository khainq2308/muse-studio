import type { NodeExecutionState } from "@/features/workflow-canvas/components/flow-model";
import type { WorkflowExecutorKind } from "@/features/workflow-canvas/graph-edit";
import i18n from "@/lib/i18n";

/**
 * Theme-token classes for a node execution state badge (text label is always rendered too).
 * `blocked` is how the backend creates every planned node before it runs, so it is neutral,
 * not an error.
 */
export function nodeStateBadgeClass(state: NodeExecutionState | undefined): string {
  switch (state) {
    case "succeeded":
      return "border-success/30 bg-success/10 text-success";
    case "waiting_approval":
      return "border-warning/40 bg-warning/15 text-warning";
    case "running":
    case "queued":
      return "border-primary/30 bg-primary/10 text-primary";
    case "failed":
      return "border-destructive/30 bg-destructive/10 text-destructive";
    default:
      return "border-border bg-secondary text-muted-foreground";
  }
}

/** Border accent of the node card on the canvas, keyed by execution state. */
export function nodeStateBorderClass(state: NodeExecutionState | undefined): string {
  switch (state) {
    case "succeeded":
      return "border-success/50";
    case "waiting_approval":
      return "border-warning/60";
    case "running":
    case "queued":
      return "border-primary/50";
    case "failed":
      return "border-destructive/60";
    default:
      return "border-border";
  }
}

/** Localized label for a node execution state; nodes without a run show "not run". */
export function nodeStateLabel(state: NodeExecutionState | undefined): string {
  if (!state) return i18n.t("workflow-canvas:nodeStates.notRun");
  return i18n.t(`workflow-canvas:nodeStates.${state}`, { defaultValue: state.replace("_", " ") });
}

/** Badge classes of a node's executor kind from the catalog. */
export function executorBadgeClass(kind: WorkflowExecutorKind | undefined): string {
  switch (kind) {
    case "real":
      return "border-primary/30 bg-primary/10 text-primary";
    case "gate":
      return "border-warning/40 bg-warning/10 text-warning";
    case "simulated":
      return "border-border bg-muted text-muted-foreground";
    default:
      return "border-border bg-secondary text-muted-foreground";
  }
}

/** "Real" / "Gate" / "Simulated"; unknown when the catalog has not loaded or lacks the type. */
export function executorLabel(kind: WorkflowExecutorKind | undefined): string {
  return i18n.t(`workflow-canvas:executor.${kind ?? "unknown"}`);
}
