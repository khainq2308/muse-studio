import { describe, expect, it } from "vitest";
import {
  WORKFLOW_RUN_POLL_WINDOW_MS,
  isWorkflowRunActive,
  workflowRunRefetchInterval,
} from "@/features/workflow-canvas/run-polling";
import { parseWorkflowRunSearch } from "@/features/workflow-canvas/search";

describe("workflow run polling", () => {
  it("polls only while a run is running (waiting_approval needs the operator)", () => {
    expect(isWorkflowRunActive("running")).toBe(true);
    for (const status of ["waiting_approval", "succeeded", "failed", "canceled"] as const) {
      expect(isWorkflowRunActive(status)).toBe(false);
    }
    expect(workflowRunRefetchInterval(["succeeded", "waiting_approval"], 0)).toBe(false);
    expect(workflowRunRefetchInterval([], 0)).toBe(false);
  });

  it("backs off 2 s -> 5 s -> 10 s and stops after 30 minutes", () => {
    expect(workflowRunRefetchInterval(["running"], 0)).toBe(2_000);
    expect(workflowRunRefetchInterval(["failed", "running"], 2 * 60_000)).toBe(5_000);
    expect(workflowRunRefetchInterval(["running"], 10 * 60_000)).toBe(10_000);
    expect(WORKFLOW_RUN_POLL_WINDOW_MS).toBe(30 * 60_000);
    expect(workflowRunRefetchInterval(["running"], WORKFLOW_RUN_POLL_WINDOW_MS)).toBe(false);
  });

  it("accepts only well-formed run ids from the URL", () => {
    expect(parseWorkflowRunSearch("run_ab12cd34ef")).toBe("run_ab12cd34ef");
    expect(parseWorkflowRunSearch(12345)).toBe("12345");
    expect(parseWorkflowRunSearch("../x")).toBeUndefined();
    expect(parseWorkflowRunSearch(undefined)).toBeUndefined();
  });
});
