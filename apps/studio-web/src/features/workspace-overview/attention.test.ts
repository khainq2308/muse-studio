import { describe, expect, it } from "vitest";
import type { QueueTask } from "@/entities/task/state";
import type { ReferenceImageJob } from "@/entities/reference-image/state";
import {
  attentionCount,
  blockReason,
  imageQuestionAttention,
  connectionAttention,
  projectAttention,
  type AttentionShot,
} from "@/features/workspace-overview/attention";

function shot(id: string, overrides: Partial<AttentionShot> = {}): AttentionShot {
  return {
    id,
    scene_id: "scene-1",
    sequence_index: Number(id.replace(/\D/g, "")) || 1,
    title: id,
    generation_state: "not_started",
    lint_report: [],
    selected_take_id: null,
    last_frame_asset_id: null,
    first_frame_asset_id: null,
    ...overrides,
  };
}

function task(shotId: string, state: QueueTask["state"]): QueueTask {
  return { id: `task-${shotId}-${state}`, shot_id: shotId, state } as QueueTask;
}

function page(
  items: QueueTask[],
  awaitingInput = items.filter((item) => item.state === "awaiting_input").length,
) {
  return {
    items,
    summary: {
      total_tasks: items.length,
      active_tasks: 0,
      failed_tasks: 0,
      awaiting_input_tasks: awaitingInput,
    },
  };
}

const LINT_BLOCKER = { code: "X", severity: "blocker" as const, message: "x", field: null };
const kinds = (items: { kind: string }[]) => items.map((item) => item.kind);

describe("blockReason", () => {
  it("names a lint blocker first, as the overview's next step opens Prompt & lint for it", () => {
    expect(
      blockReason(
        shot("s1", { generation_state: "blocked_reference", lint_report: [LINT_BLOCKER] }),
      ),
    ).toBe("lint");
    expect(blockReason(shot("s1", { generation_state: "blocked_upstream_frame" }))).toBe(
      "upstream_frame",
    );
    expect(blockReason(shot("s1", { generation_state: "blocked_reference" }))).toBe("reference");
  });
});

describe("connectionAttention", () => {
  it("reports no enabled connection, then enabled connections whose health check failed", () => {
    expect(
      connectionAttention([{ id: "c1", name: "Off", enabled: false, health_state: "healthy" }]),
    ).toEqual([{ kind: "no_connection" }]);
    expect(
      connectionAttention([
        { id: "c1", name: "Primary", enabled: true, health_state: "auth_error" },
        { id: "c2", name: "Off", enabled: false, health_state: "unavailable" },
        { id: "c3", name: "Fresh", enabled: true, health_state: "unknown" },
      ]),
    ).toEqual([
      {
        kind: "connection_issue",
        connection: { id: "c1", name: "Primary", health_state: "auth_error" },
      },
    ]);
  });
});

describe("projectAttention", () => {
  it("orders questions, failures, blocks and missing takes, and keeps generation apart", () => {
    const { items, generating } = projectAttention(
      [
        shot("s4"),
        shot("s3", { lint_report: [LINT_BLOCKER] }),
        shot("s1", { generation_state: "failed" }),
        shot("s2"),
        shot("s5", { selected_take_id: "t5" }),
      ],
      page([
        task("s2", "awaiting_input"),
        task("s6", "running"),
        task("s7", "queued"),
        task("s8", "paused"),
      ]),
    );
    expect(kinds(items)).toEqual(["needs_input", "failed", "blocked", "needs_take"]);
    expect(items[0]).toMatchObject({ shot: { id: "s2" } });
    expect(items[2]).toMatchObject({ shot: { id: "s3" }, reason: "lint" });
    expect(items[3]).toMatchObject({ shot: { id: "s4" } });
    // Paused tasks are not generating.
    expect(generating).toBe(2);
  });

  it("groups several shots without a take into one row, counted per shot", () => {
    const { items } = projectAttention(
      [shot("s3"), shot("s1", { generation_state: "failed" }), shot("s2"), shot("s4")],
      page([]),
    );
    expect(kinds(items)).toEqual(["failed", "needs_takes"]);
    expect(items[1]).toMatchObject({ shots: [{ id: "s2" }, { id: "s3" }, { id: "s4" }] });
    expect(attentionCount(items)).toBe(4);
  });

  it("lists a shot once, by its most urgent reason", () => {
    const { items } = projectAttention(
      [shot("s1", { generation_state: "failed", lint_report: [LINT_BLOCKER] }), shot("s2")],
      page([task("s2", "awaiting_input")]),
    );
    expect(kinds(items)).toEqual(["needs_input", "failed"]);
  });

  it("does not ask for a take while the shot has an active task, even with a stale shot list", () => {
    expect(projectAttention([shot("s1")], page([task("s1", "queued")])).items).toEqual([]);
  });

  it("does not report a failure that was retried in the queue twice", () => {
    const { items, generating } = projectAttention(
      [shot("s1", { generation_state: "running" })],
      page([task("s1", "running"), task("s1", "failed")]),
    );
    expect(items).toEqual([]);
    expect(generating).toBe(1);
  });

  it("counts questions outside the newest tasks it reads", () => {
    const { items } = projectAttention([], page([task("s1", "awaiting_input")], 3));
    expect(items[1]).toEqual({ kind: "more_questions", count: 2 });
  });

  it("lists image questions per place they are answered and counts each image", () => {
    const asking = (target: "shot_first_frame" | "bible_entry") =>
      ({
        target_kind: target,
        state: "awaiting_input",
        stale: false,
        question: { kind: "question", text: "?", options: [] },
      }) as unknown as ReferenceImageJob;
    const items = imageQuestionAttention([
      asking("shot_first_frame"),
      asking("shot_first_frame"),
      asking("bible_entry"),
      { ...asking("shot_first_frame"), stale: true },
      { ...asking("shot_first_frame"), state: "running", question: null },
    ]);
    expect(items).toEqual([
      { kind: "image_questions", count: 2, target: "shot_first_frame" },
      { kind: "image_questions", count: 1, target: "bible_entry" },
    ]);
    expect(attentionCount(items)).toBe(3);
  });
});
