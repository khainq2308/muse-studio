import type {
  WorkflowNodeExecution,
  WorkflowSpendingNode,
  WorkflowTemplate,
} from "@/features/workflow-canvas/api";

/** Built-in graphs offered when creating a workflow, in display order. */
export const WORKFLOW_TEMPLATES: readonly WorkflowTemplate[] = ["production_v1", "m3_default"];

/** True when a spending node would certainly be refused by the per-run shot cap. */
export function exceedsShotCap(node: WorkflowSpendingNode): boolean {
  // With only_changed the count is an upper bound: unchanged shots are skipped before the cap.
  return !node.only_changed && node.shot_count > node.shot_cap;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.length > 0)
    : [];
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** What a node execution's `output_refs` point to in other stages of the project. */
export function nodeOutputRefs(execution: Pick<WorkflowNodeExecution, "output_refs">) {
  const refs = execution.output_refs ?? {};
  return {
    taskIds: stringList(refs.task_ids),
    pendingTaskIds: stringList(refs.pending_task_ids),
    failedTaskIds: stringList(refs.failed_task_ids),
    blockedShotIds: stringList(refs.blocked_shot_ids),
    exportId: stringValue(refs.export_id),
    assetId: stringValue(refs.asset_id),
  };
}
