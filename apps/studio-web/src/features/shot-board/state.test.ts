import { describe, expect, it } from "vitest";
import {
  batchTargetShots,
  buildBatchLaunchRequest,
  buildEnqueueRequest,
  buildShotUpdate,
  connectionModelOptions,
  generationErrorMessage,
  groupShotsByScene,
  mapShotUpdateError,
  modelOptionsForTaskType,
  previousShotCandidates,
  shotApprovalLabel,
  shotEditDefaults,
  shotGenerationLabel,
  type ShotApprovalState,
  type ShotGenerationState,
} from "@/features/shot-board/state";
import { makeConnection, makeShot } from "@/features/shot-board/test-fixtures";
import { ApiError } from "@/lib/api/client";

describe("groupShotsByScene", () => {
  it("groups by scene in first-appearance order and sorts shots by sequence index", () => {
    const groups = groupShotsByScene([
      makeShot({ id: "b2", scene_id: "scene-b", sequence_index: 4 }),
      makeShot({ id: "a1", scene_id: "scene-a", sequence_index: 1 }),
      makeShot({ id: "b1", scene_id: "scene-b", sequence_index: 3 }),
      makeShot({ id: "a2", scene_id: "scene-a", sequence_index: 2 }),
    ]);

    expect(groups.map((group) => group.sceneId)).toEqual(["scene-a", "scene-b"]);
    expect(groups[0]?.shots.map((shot) => shot.id)).toEqual(["a1", "a2"]);
    expect(groups[1]?.shots.map((shot) => shot.id)).toEqual(["b1", "b2"]);
  });
});

describe("buildShotUpdate", () => {
  it("sends the continuity state only when it changes", () => {
    const shot = makeShot({ continuity_state: "Library door: broken open" });
    expect(buildShotUpdate(shot, shotEditDefaults(shot))).toEqual({});
    expect(
      buildShotUpdate(shot, { ...shotEditDefaults(shot), continuity_state: " Library door: - " }),
    ).toEqual({ continuity_state: "Library door: -" });
  });

  it("sends the shot's emotion and lighting only when they change, trimmed", () => {
    const shot = makeShot({ emotion: "calm", lighting: "" });
    const values = {
      ...shotEditDefaults(shot),
      emotion: "  calm  ",
      lighting: " a white lightning flash fills the room ",
    };
    expect(buildShotUpdate(shot, values)).toEqual({
      lighting: "a white lightning flash fills the room",
    });
    expect(buildShotUpdate(shot, { ...shotEditDefaults(shot), emotion: "" })).toEqual({
      emotion: "",
    });
  });

  it("returns an empty patch when nothing changed", () => {
    const shot = makeShot();
    expect(buildShotUpdate(shot, shotEditDefaults(shot))).toEqual({});
  });

  it("sends only changed fields, trims text and maps an empty previous shot to null", () => {
    const shot = makeShot({ previous_shot_id: "shot-0", continuity_mode: "frame_chain" });
    const update = buildShotUpdate(shot, {
      ...shotEditDefaults(shot),
      action: "  The hero runs.  ",
      duration_seconds: 6.5,
      previous_shot_id: "",
      continuity_mode: "standard",
      approval_state: "needs_review",
    });

    expect(update).toEqual({
      action: "The hero runs.",
      duration_seconds: 6.5,
      previous_shot_id: null,
      continuity_mode: "standard",
      approval_state: "needs_review",
    });
  });

  it("sends changed action boundaries trimmed, allows clearing them and omits unchanged ones", () => {
    const shot = makeShot({ action_start: "in position", action_end: "Hero sits down" });
    expect(buildShotUpdate(shot, shotEditDefaults(shot))).toEqual({});
    expect(shotEditDefaults(shot)).toMatchObject({
      action_start: "in position",
      action_end: "Hero sits down",
    });

    expect(
      buildShotUpdate(shot, {
        ...shotEditDefaults(shot),
        action_start: "  Hero crouches at the ledge  ",
        action_end: "",
      }),
    ).toEqual({ action_start: "Hero crouches at the ledge", action_end: "" });
    expect(
      buildShotUpdate(shot, { ...shotEditDefaults(shot), action_end: " Hero sits down " }),
    ).toEqual({});
  });

  it("offers only other shots of the same scene as previous shots", () => {
    const shot = makeShot({ id: "s2", scene_id: "scene-a", sequence_index: 2 });
    const candidates = previousShotCandidates(shot, [
      shot,
      makeShot({ id: "s1", scene_id: "scene-a", sequence_index: 1 }),
      makeShot({ id: "x1", scene_id: "scene-b", sequence_index: 1 }),
    ]);
    expect(candidates.map((candidate) => candidate.id)).toEqual(["s1"]);
  });
});

describe("mapShotUpdateError", () => {
  it("maps request-validation items to inline field errors", () => {
    const mapping = mapShotUpdateError(
      new ApiError({
        status: 422,
        category: "validation",
        retryable: false,
        detail: [
          { type: "greater_than", loc: ["body", "duration_seconds"], msg: "Input should be > 0" },
          { type: "value_error", loc: ["body", "action"], msg: "Value error, must not be blank" },
        ],
      }),
    );

    expect(mapping.fieldErrors).toEqual({
      duration_seconds: "Input should be > 0",
      action: "Value error, must not be blank",
    });
    expect(mapping.formError).toBeNull();
  });

  it("maps action boundary validation items to their inline fields", () => {
    const mapping = mapShotUpdateError(
      new ApiError({
        status: 422,
        detail: [
          { loc: ["body", "action_start"], msg: "String should have at most 10000 characters" },
          { loc: ["body", "action_end"], msg: "Input should be a valid string" },
        ],
      }),
    );
    expect(mapping.fieldErrors).toEqual({
      action_start: "String should have at most 10000 characters",
      action_end: "Input should be a valid string",
    });
    expect(mapping.formError).toBeNull();
  });

  it("keeps validation items for fields the form does not show at form level", () => {
    const mapping = mapShotUpdateError(
      new ApiError({
        status: 422,
        detail: [{ loc: ["body", "reference_asset_ids"], msg: "Too many items" }],
      }),
    );
    expect(mapping.fieldErrors).toEqual({});
    expect(mapping.formError).toBe("Không thể lưu shot: reference_asset_ids: Too many items");
  });

  it("attaches plain-text approval and predecessor errors to their fields", () => {
    const approval = mapShotUpdateError(
      new ApiError({
        status: 422,
        detail: "Không thể Approve Shot khi còn lỗi Blocker: MISSING_REF - Reference missing",
      }),
    );
    expect(approval.fieldErrors.approval_state).toContain("Blocker");
    expect(approval.formError).toBeNull();

    const conflict = mapShotUpdateError(
      new ApiError({ status: 409, detail: "Shot 'a' đã có shot kế tiếp 'b'; previous_shot_id" }),
    );
    expect(conflict.fieldErrors.previous_shot_id).toBeDefined();
  });

  it("reports auth, missing-shot and unknown failures at form level", () => {
    expect(mapShotUpdateError(new ApiError({ status: 401, detail: "no" })).formError).toMatch(
      /token quản trị/i,
    );
    expect(mapShotUpdateError(new ApiError({ status: 403, detail: "no" })).formError).toMatch(
      /không có quyền/i,
    );
    expect(mapShotUpdateError(new ApiError({ status: 404, detail: "gone" })).formError).toMatch(
      /không còn tồn tại/i,
    );
    expect(mapShotUpdateError(new ApiError({ status: 500, detail: "boom" })).formError).toBe(
      "Không thể lưu shot: boom",
    );
    expect(mapShotUpdateError(new TypeError("offline")).formError).toBe(
      "Không thể lưu shot: offline",
    );
  });
});

describe("generation requests", () => {
  it("builds an enqueue payload without an idempotency key or forced retry", () => {
    const request = buildEnqueueRequest({
      shotId: "shot-1",
      connectionId: "conn-1",
      modelId: "  muse-image-v1 ",
      taskType: "image",
    });

    expect(request).toEqual({
      shot_id: "shot-1",
      connection_id: "conn-1",
      model_id: "muse-image-v1",
      task_type: "image",
      priority: 10,
      max_polls: 60,
      force_retry: false,
    });
    expect(request).not.toHaveProperty("idempotency_key");
  });

  it("builds a batch for the shots picked on the storyboard and counts only those", () => {
    expect(
      buildBatchLaunchRequest({
        connectionId: "conn-1",
        modelId: "m",
        scope: { kind: "shots", shotIds: ["shot-2", "shot-5"] },
        onlyChanged: true,
      }),
    ).toEqual({
      connection_id: "conn-1",
      model_id: "m",
      only_changed: true,
      require_first_frame_qc: false,
      shot_ids: ["shot-2", "shot-5"],
    });
    const shots = [makeShot({ id: "shot-1" }), makeShot({ id: "shot-2" })];
    expect(
      batchTargetShots(shots, { kind: "shots", shotIds: ["shot-2", "gone"] }).map((s) => s.id),
    ).toEqual(["shot-2"]);
  });

  it("builds batch payloads for the whole project or a single scene", () => {
    expect(
      buildBatchLaunchRequest({
        connectionId: "conn-1",
        modelId: "m",
        scope: { kind: "project" },
        onlyChanged: true,
      }),
    ).toEqual({
      connection_id: "conn-1",
      model_id: "m",
      only_changed: true,
      require_first_frame_qc: false,
    });

    expect(
      buildBatchLaunchRequest({
        connectionId: "conn-1",
        modelId: "m",
        scope: { kind: "scene", sceneId: "scene-2" },
        onlyChanged: false,
      }),
    ).toEqual({
      connection_id: "conn-1",
      model_id: "m",
      only_changed: false,
      require_first_frame_qc: false,
      scene_id: "scene-2",
    });

    expect(
      buildBatchLaunchRequest({
        connectionId: "conn-1",
        modelId: "m",
        scope: { kind: "project" },
        onlyChanged: true,
        requireFirstFrameQc: true,
      }),
    ).toEqual({
      connection_id: "conn-1",
      model_id: "m",
      only_changed: true,
      require_first_frame_qc: true,
    });
  });

  it("explains a persisted batch whose tasks could not be scheduled", () => {
    const message = generationErrorMessage(
      new ApiError({
        status: 503,
        detail: {
          code: "queue_dispatch_unavailable",
          batch_id: "bat_9",
          task_ids: ["t1"],
          message: "Batch and tasks are saved; do not relaunch the batch.",
        },
      }),
      "batch",
    );
    expect(message).toContain("bat_9");
    expect(message).toContain("do not relaunch");
    expect(generationErrorMessage(new ApiError({ status: 401, detail: "x" }), "enqueue")).toMatch(
      /token quản trị/i,
    );
  });
});

describe("connection models", () => {
  it("reads discovered models defensively from the untyped capability snapshot", () => {
    const connection = makeConnection({
      capabilities_snapshot: {
        models: [
          { model_id: "video-a", modality: "video", verification_status: "verified" },
          { model_id: "", modality: "video" },
          "not-a-model",
          { model_id: "any-b" },
        ],
      },
    });

    expect(connectionModelOptions(connection).map((model) => model.modelId)).toEqual([
      "video-a",
      "any-b",
    ]);
    expect(modelOptionsForTaskType(connection, "image").map((model) => model.modelId)).toEqual([
      "any-b",
    ]);
    expect(connectionModelOptions(makeConnection({ capabilities_snapshot: {} }))).toEqual([]);
  });
});

describe("state labels", () => {
  it("labels unknown states from a newer backend instead of rendering blanks", () => {
    expect(shotApprovalLabel("approved")).toBe("Đã duyệt");
    expect(shotApprovalLabel("archived" as ShotApprovalState)).toBe(
      "Trạng thái duyệt không xác định (archived)",
    );
    expect(shotGenerationLabel("blocked_upstream_frame")).toBe(
      "Bị chặn: thiếu frame của shot trước",
    );
    expect(shotGenerationLabel("exploded" as ShotGenerationState)).toBe(
      "Trạng thái không xác định (exploded)",
    );
  });
});
