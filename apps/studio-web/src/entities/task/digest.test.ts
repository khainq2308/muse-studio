import { describe, expect, it } from "vitest";
import { QUEUE_DIGEST_DONE_LIMIT, digestQueueTasks, queuePillStatus } from "@/entities/task/digest";
import type { QueueTask, QueueTaskPage } from "@/entities/task/state";

function task(id: string, state: QueueTask["state"], shotId: string | null): QueueTask {
  return { id, state, shot_id: shotId } as QueueTask;
}

describe("digestQueueTasks", () => {
  it("keeps only the newest task of each shot and groups it by next step", () => {
    const digest = digestQueueTasks([
      task("t5", "succeeded", "shot-a"), // newest for shot-a: the older failure was retried
      task("t4", "awaiting_input", "shot-b"),
      task("t3", "running", "shot-c"),
      task("t2", "failed", "shot-a"),
      task("t1", "poll_timeout", "shot-d"),
    ]);
    expect(digest.done.map((t) => t.id)).toEqual(["t5"]);
    expect(digest.needsInput.map((t) => t.id)).toEqual(["t4"]);
    expect(digest.active.map((t) => t.id)).toEqual(["t3"]);
    expect(digest.failed.map((t) => t.id)).toEqual(["t1"]);
  });

  it("lists every active task even when the shot has a newer task", () => {
    const digest = digestQueueTasks([
      task("t3", "succeeded", "shot-a"),
      task("t2", "awaiting_input", "shot-a"),
      task("t1", "failed", "shot-a"),
    ]);
    expect(digest.needsInput.map((t) => t.id)).toEqual(["t2"]);
    expect(digest.done.map((t) => t.id)).toEqual(["t3"]);
    expect(digest.failed).toEqual([]);
  });

  it("keeps tasks without a shot individually and drops cancelled ones", () => {
    const digest = digestQueueTasks([
      task("t3", "queued", null),
      task("t2", "paused", null),
      task("t1", "canceled", "shot-a"),
    ]);
    expect(digest.active.map((t) => t.id)).toEqual(["t3", "t2"]);
    expect(digest.done).toEqual([]);
  });

  it("limits recent successes", () => {
    const tasks = Array.from({ length: QUEUE_DIGEST_DONE_LIMIT + 3 }, (_, index) =>
      task(`t${index}`, "succeeded", `shot-${index}`),
    );
    const digest = digestQueueTasks(tasks);
    expect(digest.done).toHaveLength(QUEUE_DIGEST_DONE_LIMIT);
    expect(digest.doneTotal).toBe(QUEUE_DIGEST_DONE_LIMIT + 3);
  });
});

describe("queuePillStatus", () => {
  it("separates tasks awaiting input from running ones", () => {
    const page = {
      items: [task("t2", "failed", "shot-a"), task("t1", "failed", "shot-a")],
      summary: { active_tasks: 3, awaiting_input_tasks: 1, failed_tasks: 9, total_tasks: 12 },
    } as QueueTaskPage;
    expect(queuePillStatus(page)).toEqual({ running: 2, needsInput: 1, failed: 1 });
  });

  it("reports nothing before the first response", () => {
    expect(queuePillStatus(undefined)).toEqual({ running: 0, needsInput: 0, failed: 0 });
  });
});
