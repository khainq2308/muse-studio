/**
 * Workflow stage URL state: `?run=<run_id>` is the run whose node executions the canvas shows,
 * so a selected run deep-links and survives a reload. Without it the newest run is shown.
 */
export interface WorkflowCanvasSearch {
  run?: string;
}

export function parseWorkflowRunSearch(value: unknown): string | undefined {
  // The router's default parser JSON-decodes values, so a numeric-looking ID arrives as a number.
  const run = typeof value === "number" ? String(value) : value;
  return typeof run === "string" && /^[\w-]{1,64}$/.test(run) ? run : undefined;
}

/** Where a node's output can be followed in another stage of the same project. */
export type WorkflowNavigationTarget =
  { module: "queue-monitor" } | { module: "shot-board"; shotId: string } | { module: "deliver" };
