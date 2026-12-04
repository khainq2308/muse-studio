import { describe, expect, it } from "vitest";
import {
  deriveNextStep,
  nextStepCopy,
  posterFrame,
  shouldReadExports,
  summarizeProgress,
  type ProgressShot,
} from "@/features/workspace-overview/progress";

let counter = 0;
function shot(overrides: Partial<ProgressShot> = {}): ProgressShot {
  counter += 1;
  return {
    id: `shot-${counter}`,
    scene_id: "scene-1",
    sequence_index: counter,
    generation_state: "not_started",
    approval_state: "draft",
    selected_take_id: null,
    lint_report: [],
    last_frame_asset_id: null,
    first_frame_asset_id: null,
    ...overrides,
  };
}

const LINT_BLOCKER = {
  code: "MISSING_REF",
  severity: "blocker" as const,
  message: "Reference missing",
  field: null,
};

describe("summarizeProgress", () => {
  it("counts each shot state from real fields", () => {
    const progress = summarizeProgress([
      shot({ selected_take_id: "take-1", approval_state: "approved" }),
      shot({ generation_state: "blocked_upstream_frame" }),
      shot({ lint_report: [LINT_BLOCKER] }),
      shot({ generation_state: "failed" }),
      shot({ generation_state: "running" }),
      shot({ generation_state: "queued" }),
    ]);
    expect(progress).toEqual({
      total: 6,
      withTake: 1,
      approved: 1,
      blocked: 2,
      failed: 1,
      inFlight: 2,
    });
  });
});

describe("deriveNextStep", () => {
  it("asks for a script when the project has no shots", () => {
    expect(deriveNextStep([])).toEqual({ kind: "import_script", module: "script-studio" });
  });

  it("puts blockers first and deep-links the earliest blocked shot to the tab that explains it", () => {
    const late = shot({ sequence_index: 9, lint_report: [LINT_BLOCKER] });
    const early = shot({ sequence_index: 2, generation_state: "blocked_reference" });
    const step = deriveNextStep([shot({ generation_state: "failed" }), late, early]);
    expect(step).toEqual({
      kind: "resolve_blocked",
      module: "shot-board",
      count: 2,
      shotId: early.id,
      tab: "details",
    });

    const lintOnly = shot({ lint_report: [LINT_BLOCKER] });
    expect(deriveNextStep([lintOnly])).toMatchObject({ shotId: lintOnly.id, tab: "prompt" });
  });

  it("picks the first blocked shot in Shot Board order: scene of the first shot, then sequence", () => {
    // Scene A opens with shot 1 and also holds shot 5; scene B holds shots 2 and 3. The rail
    // lists 1, 5, 2, 3, so shot 5 is the first blocked shot the user sees.
    const shots = [
      shot({ id: "a1", scene_id: "scene-a", sequence_index: 1 }),
      shot({
        id: "a5",
        scene_id: "scene-a",
        sequence_index: 5,
        generation_state: "blocked_reference",
      }),
      shot({
        id: "b2",
        scene_id: "scene-b",
        sequence_index: 2,
        generation_state: "blocked_reference",
      }),
      shot({ id: "b3", scene_id: "scene-b", sequence_index: 3 }),
    ];
    expect(deriveNextStep(shots)).toMatchObject({ kind: "resolve_blocked", shotId: "a5" });
  });

  it("sends failed shots to the queue, where task errors are visible", () => {
    expect(
      deriveNextStep([shot({ generation_state: "failed" }), shot({ selected_take_id: "t" })]),
    ).toEqual({ kind: "check_failed", module: "queue-monitor", count: 1 });
  });

  it("points at shots without a selected take that are not already generating", () => {
    const waiting = shot({ sequence_index: 1, generation_state: "running" });
    const idle = shot({ sequence_index: 2 });
    expect(deriveNextStep([waiting, idle])).toEqual({
      kind: "pick_takes",
      module: "shot-board",
      count: 1,
      shotId: idle.id,
    });
  });

  it("waits for the queue when every remaining shot is generating", () => {
    expect(
      deriveNextStep([shot({ generation_state: "queued" }), shot({ selected_take_id: "t" })]),
    ).toEqual({ kind: "wait_generation", module: "queue-monitor", count: 1 });
  });

  it("moves to assembly once every shot has a selected take", () => {
    expect(
      deriveNextStep([shot({ selected_take_id: "a" }), shot({ selected_take_id: "b" })]),
    ).toEqual({ kind: "assemble", module: "timeline-editor" });
  });
});

describe("deriveNextStep with project context", () => {
  const done = () => [shot({ selected_take_id: "a" }), shot({ selected_take_id: "b" })];

  it("puts a waiting provider question ahead of blockers and failures", () => {
    const shots = [
      shot({ generation_state: "blocked_reference" }),
      shot({ generation_state: "failed" }),
    ];
    expect(deriveNextStep(shots, { awaitingInput: 2 })).toEqual({
      kind: "answer_question",
      module: "queue-monitor",
      count: 2,
    });
    expect(deriveNextStep(shots, { awaitingInput: 0 }).kind).toBe("resolve_blocked");
    expect(deriveNextStep([], { awaitingInput: 2 }).kind).toBe("import_script");
  });

  it("sends generation steps to Connections when a connection has a problem", () => {
    expect(deriveNextStep([shot()], { connectionProblem: true })).toEqual({
      kind: "fix_connection",
      module: "connections",
      count: 1,
    });
    expect(
      deriveNextStep([shot({ generation_state: "queued" })], { connectionProblem: true }),
    ).toEqual({ kind: "fix_connection", module: "connections", count: 1 });
    expect(deriveNextStep([shot()]).kind).toBe("pick_takes");
    expect(deriveNextStep([shot({ generation_state: "queued" })]).kind).toBe("wait_generation");
  });

  it("keeps the existing priority around fix_connection", () => {
    const problem = { connectionProblem: true };
    // A provider question comes first, then blockers; failures still point at the queue.
    expect(deriveNextStep([shot()], { ...problem, awaitingInput: 1 }).kind).toBe("answer_question");
    expect(deriveNextStep([shot({ generation_state: "blocked_reference" })], problem).kind).toBe(
      "resolve_blocked",
    );
    expect(deriveNextStep([shot({ generation_state: "failed" })], problem)).toMatchObject({
      kind: "check_failed",
      connectionProblem: true,
    });
    expect(deriveNextStep(done(), problem)).toEqual({
      kind: "assemble",
      module: "timeline-editor",
    });
  });

  it("walks the delivery chain from the export history", () => {
    expect(deriveNextStep(done(), { exports: [] }).kind).toBe("assemble");
    expect(deriveNextStep(done(), { exports: undefined }).kind).toBe("assemble");
    expect(
      deriveNextStep(done(), { exports: [{ state: "failed" }, { state: "running" }] }),
    ).toEqual({ kind: "wait_export", module: "deliver", count: 1 });
    // The history is newest first: the newest finished job decides.
    expect(
      deriveNextStep(done(), { exports: [{ state: "succeeded" }, { state: "failed" }] }),
    ).toEqual({ kind: "deliver", module: "deliver" });
    expect(
      deriveNextStep(done(), { exports: [{ state: "failed" }, { state: "succeeded" }] }),
    ).toEqual({ kind: "export_failed", module: "deliver" });
    expect(
      deriveNextStep(done(), { exports: [{ state: "failed" }, { state: "canceled" }] }),
    ).toEqual({ kind: "export_failed", module: "deliver" });
  });

  it("does not treat a user-canceled export as a failure", () => {
    // Only canceled exports: nothing was delivered or failed, so the next step is to export.
    expect(deriveNextStep(done(), { exports: [{ state: "canceled" }] })).toEqual({
      kind: "assemble",
      module: "timeline-editor",
    });
    expect(
      deriveNextStep(done(), { exports: [{ state: "canceled" }, { state: "canceled" }] }).kind,
    ).toBe("assemble");
    // A cancel after a verified export leaves that export deliverable.
    expect(
      deriveNextStep(done(), { exports: [{ state: "canceled" }, { state: "succeeded" }] }),
    ).toEqual({ kind: "deliver", module: "deliver" });
    // A cancel after a failure does not hide the failure.
    expect(
      deriveNextStep(done(), { exports: [{ state: "canceled" }, { state: "failed" }] }).kind,
    ).toBe("export_failed");
    expect(shouldReadExports(done())).toBe(true);
  });

  it("ignores the export history while earlier steps are open", () => {
    expect(deriveNextStep([shot()], { exports: [{ state: "succeeded" }] }).kind).toBe("pick_takes");
  });

  it("asks for the export history only when every shot has a take", () => {
    expect(shouldReadExports(done())).toBe(true);
    expect(shouldReadExports([shot()])).toBe(false);
    expect(shouldReadExports([])).toBe(false);
    expect(shouldReadExports(done(), { awaitingInput: 1 })).toBe(false);
  });
});

describe("nextStepCopy", () => {
  it("pluralizes counts", () => {
    expect(
      nextStepCopy({
        kind: "resolve_blocked",
        module: "shot-board",
        count: 1,
        shotId: "s",
        tab: "prompt",
      }).title,
    ).toBe("Xử lý 1 shot bị chặn");
    expect(nextStepCopy({ kind: "check_failed", module: "queue-monitor", count: 3 }).title).toBe(
      "Kiểm tra 3 shot thất bại",
    );
  });

  it("has copy for every delivery step and notes a connection problem", () => {
    expect(nextStepCopy({ kind: "deliver", module: "deliver" }).title).toBe("Tải MP4 của bạn");
    expect(nextStepCopy({ kind: "wait_export", module: "deliver", count: 2 }).title).toBe(
      "2 lượt xuất đang render",
    );
    expect(nextStepCopy({ kind: "export_failed", module: "deliver" }).action).toBe("Mở stage Xuất");
    expect(nextStepCopy({ kind: "answer_question", module: "queue-monitor", count: 1 }).title).toBe(
      "Trả lời 1 câu hỏi của nhà cung cấp",
    );
    expect(
      nextStepCopy({
        kind: "check_failed",
        module: "queue-monitor",
        count: 1,
        connectionProblem: true,
      }).detail,
    ).toContain("Kết nối");
    expect(nextStepCopy({ kind: "fix_connection", module: "connections", count: 2 })).toEqual({
      title: "Sửa kết nối trước khi sinh media",
      detail: expect.stringContaining("không có kết nối dùng được"),
      action: "Mở Kết nối",
    });
  });
});

describe("posterFrame", () => {
  it("uses the last frame of the first shot in Shot stage order that has a selected take", () => {
    const later = shot({
      scene_id: "scene-2",
      sequence_index: 999,
      selected_take_id: "t2",
      last_frame_asset_id: "f2",
    });
    const noTake = shot({ last_frame_asset_id: "f-unselected" });
    const first = shot({ selected_take_id: "t3", last_frame_asset_id: "f3" });
    expect(posterFrame([later, noTake, first])).toBe("f3");
    expect(posterFrame([noTake])).toBeNull();
    expect(posterFrame([])).toBeNull();
  });

  it("falls back to the first shot's first frame while no shot has a take", () => {
    const drawnLater = shot({ sequence_index: 900, first_frame_asset_id: "ff-later" });
    const drawnFirst = shot({ first_frame_asset_id: "ff-first" });
    expect(posterFrame([drawnLater, shot(), drawnFirst])).toBe("ff-first");
    // A take's frame still wins over any first frame.
    const taken = shot({ sequence_index: 950, selected_take_id: "t", last_frame_asset_id: "f" });
    expect(posterFrame([drawnFirst, taken])).toBe("f");
  });
});
