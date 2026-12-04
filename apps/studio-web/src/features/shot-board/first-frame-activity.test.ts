import { describe, expect, it } from "vitest";
import type { ReferenceImageJob } from "@/entities/reference-image/state";
import { summarizeFirstFrameJobs } from "@/features/shot-board/first-frame-activity";

function job(
  id: string,
  shotId: string,
  overrides: Partial<ReferenceImageJob> = {},
): ReferenceImageJob {
  return {
    id,
    target_kind: "shot_first_frame",
    target_id: shotId,
    batch_id: null,
    state: "queued",
    connection_id: "conn_gw",
    model_id: "muse-image",
    aspect_ratio: "16:9",
    prompt: "p",
    reference_asset_ids: [],
    external_task_id: null,
    result_asset_id: null,
    error_message: null,
    question: null,
    stale: false,
    created_at: "2026-10-27T00:00:00Z",
    finished_at: null,
    ...overrides,
  };
}

describe("summarizeFirstFrameJobs", () => {
  it("marks each shot by its newest job and reports the newest batch", () => {
    // Newest first, as the API lists them.
    const activity = summarizeFirstFrameJobs([
      job("j5", "s3", { batch_id: "b2", state: "running" }),
      job("j4", "s2", { batch_id: "b2" }),
      job("j3", "s1", { batch_id: "b2", state: "failed" }),
      job("j2", "s2", { batch_id: "b1", state: "succeeded" }),
      job("j1", "s4", { state: "running", stale: true }),
    ]);
    expect([...activity.pendingByShot]).toEqual([
      ["s3", "running"],
      ["s2", "queued"],
    ]);
    expect(activity.latestByShot.get("s2")?.id).toBe("j4");
    expect(activity.batch).toMatchObject({ id: "b2", done: 0, active: 2, stale: 0 });
    expect(activity.batch?.failed.map((j) => j.id)).toEqual(["j3"]);
    expect(activity.anyActive).toBe(true);
  });

  it("counts a stalled job once, apart from failures, and retries only shots with no newer job", () => {
    const activity = summarizeFirstFrameJobs([
      // s1 was answered with a single job after its batch job failed: not retried again.
      job("j9", "s1", { state: "running" }),
      job("j4", "s4", { batch_id: "b1", state: "running", stale: true }),
      job("j3", "s3", { batch_id: "b1", state: "failed" }),
      job("j2", "s2", { batch_id: "b1", state: "succeeded" }),
      job("j1", "s1", { batch_id: "b1", state: "failed" }),
    ]);
    expect(activity.batch?.failed.map((j) => j.id)).toEqual(["j3", "j1"]);
    expect(activity.batch?.stalled.map((j) => j.id)).toEqual(["j4"]);
    expect(activity.batch?.stale).toBe(1);
    expect(activity.batch?.retryable.map((j) => j.target_id)).toEqual(["s3", "s4"]);
  });

  it("treats a stale job as finished and reports no batch for single jobs", () => {
    const activity = summarizeFirstFrameJobs([job("j1", "s1", { state: "running", stale: true })]);
    expect(activity.pendingByShot.size).toBe(0);
    expect(activity.batch).toBeNull();
    expect(summarizeFirstFrameJobs(undefined).anyActive).toBe(false);
  });

  it("marks a shot whose image model asks a question and keeps the batch waiting on it", () => {
    const question = { kind: "question" as const, text: "Wider?", options: [] };
    const activity = summarizeFirstFrameJobs([
      job("j2", "s2", { batch_id: "b1" }),
      job("j1", "s1", { batch_id: "b1", state: "awaiting_input", question }),
    ]);
    expect(activity.pendingByShot.get("s1")).toBe("asking");
    expect(activity.batch).toMatchObject({ active: 2, waiting: [{ id: "j1" }], failed: [] });
  });
});
