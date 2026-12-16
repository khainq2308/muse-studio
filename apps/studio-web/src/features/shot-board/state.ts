import { groupShotsByScene as groupShotsByEntityScene } from "@/entities/shot/order";
import { ApiError } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import i18n from "@/lib/i18n";

export type ProjectShot = components["schemas"]["ProjectShotOut"];
export type FirstFrameQc = components["schemas"]["FirstFrameQcResultOut"];

/** A check older than this is treated as abandoned (worker gone), so polling stops. */
export const QC_POLL_WINDOW_MS = 30 * 60 * 1000;

/** Whether a first-frame check is still waiting or running within the polling window. */
export function isQcInFlight(
  qc: FirstFrameQc | null | undefined,
  now: number = Date.now(),
): boolean {
  if (!qc || (qc.state !== "queued" && qc.state !== "running")) return false;
  const queuedAt = qc.queued_at ? Date.parse(qc.queued_at) : Number.NaN;
  return Number.isNaN(queuedAt) || now - queuedAt < QC_POLL_WINDOW_MS;
}

/** Shots whose current first frame has no finished check yet (what "check all" would queue). */
export function uncheckedFirstFrameShots(shots: readonly ProjectShot[]): ProjectShot[] {
  return shots.filter((shot) => {
    if (!shot.first_frame_asset_id) return false;
    const qc = shot.first_frame_qc;
    if (!qc || !qc.current || qc.outdated) return true;
    return qc.state === "failed";
  });
}
export type ShotUpdate = components["schemas"]["ShotUpdateIn"];
export type ShotReview = components["schemas"]["ShotReviewOut"];
export type ShotApprovalState = components["schemas"]["ShotApprovalState"];
export type ShotGenerationState = components["schemas"]["ShotGenerationState"];
export type ShotLintIssue = components["schemas"]["PipelineLintIssueOut"];
export type ShotContinuityMode = NonNullable<ShotUpdate["continuity_mode"]>;
export type EnqueueTaskRequest = components["schemas"]["EnqueueTaskIn"];
export type EnqueuedTask = components["schemas"]["EnqueuedQueueTaskOut"];
export type GenerationTaskType = EnqueueTaskRequest["task_type"];
export type BatchLaunchRequest = components["schemas"]["BatchLaunchIn"];
export type BatchLaunchResult = components["schemas"]["BatchLaunchOut"];
export type RetryFailedResult = components["schemas"]["RetryFailedTasksOut"];
export type BatchWarning = components["schemas"]["BatchWarningOut"];
export type Connection = components["schemas"]["ConnectionOut"];

/** Editable `ShotUpdateIn` fields offered by the shot board edit panel. */
export type ShotEditField =
  | "action"
  | "action_start"
  | "action_end"
  | "duration_seconds"
  | "shot_size"
  | "camera_motion"
  | "composition"
  | "continuity_mode"
  | "previous_shot_id"
  | "approval_state"
  | "subject_codes"
  | "audio_notes"
  | "emotion"
  | "lighting"
  | "continuity_state"
  | "screen_direction"
  | "shot_negative_prompt";

export const SHOT_APPROVAL_STATES = [
  "draft",
  "needs_review",
  "approved",
  "rejected",
] as const satisfies readonly ShotApprovalState[];

export const SHOT_CONTINUITY_MODES = [
  "standard",
  "frame_chain",
] as const satisfies readonly ShotContinuityMode[];

const SHOT_APPROVAL_TONES: Record<ShotApprovalState, string> = {
  draft: "border border-border bg-secondary text-secondary-foreground",
  needs_review: "border border-warning/30 bg-warning/10 text-warning",
  approved: "border border-success/30 bg-success/10 text-success",
  rejected: "border border-destructive/30 bg-destructive/10 text-destructive",
};

const SHOT_GENERATION_TONES: Record<ShotGenerationState, string> = {
  not_started: "border border-border bg-muted text-muted-foreground",
  blocked_reference: "border border-destructive/30 bg-destructive/10 text-destructive",
  blocked_upstream_frame: "border border-destructive/30 bg-destructive/10 text-destructive",
  queued: "border border-primary/30 bg-primary/10 text-primary",
  running: "border border-warning/30 bg-warning/10 text-warning",
  succeeded: "border border-success/30 bg-success/10 text-success",
  failed: "border border-destructive/30 bg-destructive/10 text-destructive",
  canceled: "border border-border bg-muted text-muted-foreground",
};

const UNKNOWN_TONE = "border border-border bg-muted text-muted-foreground";

function hasKey<T extends string>(record: Record<T, string>, key: string): key is T {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function rawValue(value: string): string {
  return String(value) || i18n.t("shot-board:states.empty");
}

/** A newer backend may add a state before the client is regenerated; show the raw value. */
export function shotApprovalLabel(state: ShotApprovalState): string {
  return hasKey(SHOT_APPROVAL_TONES, state)
    ? i18n.t(`shot-board:states.approval.${state}`)
    : i18n.t("shot-board:states.unknownApproval", { value: rawValue(state) });
}

export function shotApprovalTone(state: ShotApprovalState): string {
  return hasKey(SHOT_APPROVAL_TONES, state) ? SHOT_APPROVAL_TONES[state] : UNKNOWN_TONE;
}

export function shotGenerationLabel(state: ShotGenerationState): string {
  return hasKey(SHOT_GENERATION_TONES, state)
    ? i18n.t(`shot-board:states.generation.${state}`)
    : i18n.t("shot-board:states.unknownGeneration", { value: rawValue(state) });
}

export function shotGenerationTone(state: ShotGenerationState): string {
  return hasKey(SHOT_GENERATION_TONES, state) ? SHOT_GENERATION_TONES[state] : UNKNOWN_TONE;
}

/** `ProjectShotOut.continuity_mode` is an untyped string in the contract; label known values. */
export function shotContinuityLabel(mode: string): string {
  return isKnownContinuityMode(mode)
    ? i18n.t(`shot-board:states.continuity.${mode}`)
    : mode || i18n.t("shot-board:states.unknown");
}

export function isKnownContinuityMode(mode: string): mode is ShotContinuityMode {
  return (SHOT_CONTINUITY_MODES as readonly string[]).includes(mode);
}

export function shotLintBlockers(issues: readonly ShotLintIssue[]): ShotLintIssue[] {
  return issues.filter((issue) => issue.severity === "blocker");
}

export function shotLintWarnings(issues: readonly ShotLintIssue[]): ShotLintIssue[] {
  return issues.filter((issue) => issue.severity === "warning");
}

/** Short operator-facing label: "Shot 3 · Hero enters". */
export function shotLabel(shot: Pick<ProjectShot, "sequence_index" | "title">): string {
  const title = shot.title.trim();
  return title
    ? i18n.t("shot-board:shotLabelWithTitle", { number: shot.sequence_index, title })
    : i18n.t("shot-board:shotLabel", { number: shot.sequence_index });
}

export interface ShotSceneGroup {
  sceneId: string;
  shots: ProjectShot[];
}

/**
 * Group shots by scene, keeping scenes in the order of their first shot and shots in
 * `sequence_index` order. The API returns shots ordered by sequence index but does not
 * promise it, so sort defensively. Shared with the overview through `entities/shot/order`.
 */
export function groupShotsByScene(shots: readonly ProjectShot[]): ShotSceneGroup[] {
  return groupShotsByEntityScene(shots);
}

/** Backend `ShotUpdateIn` bounds (`MAX_SHOT_DURATION_SECONDS` and column lengths). */
export const SHOT_LIMITS = {
  maxDurationSeconds: 600,
  shotSizeMaxChars: 64,
  cameraMotionMaxChars: 64,
  compositionMaxChars: 2_000,
  actionMaxChars: 4_000,
  /** `action_start`/`action_end`: the longest value the script parser stores (one line). */
  actionBoundaryMaxChars: 10_000,
  /** `subject_codes`: characters in the shot. */
  maxSubjects: 32,
  /** `audio_notes`, `emotion`, `lighting`, `shot_negative_prompt` (MuseFlow v2 fields). */
  notesMaxChars: 10_000,
} as const;

/** Lint codes about the action handoff between adjacent shots (ADR-010 boundaries). */
const ACTION_HANDOFF_LINT_CODES: ReadonlySet<string> = new Set([
  "ACTION_HANDOFF_UNSPECIFIED",
  "ACTION_HANDOFF_CONFLICT",
]);

/** Whether a lint issue is fixed by editing the shot's action start/end. */
export function isActionHandoffIssue(issue: Pick<ShotLintIssue, "code">): boolean {
  return ACTION_HANDOFF_LINT_CODES.has(issue.code);
}

/** Values held by the edit form; mapped to a `ShotUpdateIn` patch containing changes only. */
export interface ShotEditValues {
  action: string;
  /** May be empty: an empty or generic boundary stays out of the prompt (ADR-010). */
  action_start: string;
  action_end: string;
  duration_seconds: number;
  shot_size: string;
  camera_motion: string;
  composition: string;
  continuity_mode: ShotContinuityMode;
  /** Empty string means "no previous shot" (sent as null). */
  previous_shot_id: string;
  approval_state: ShotApprovalState;
  /** Story Bible character codes in the shot, in the order they were picked. */
  subject_codes: string[];
  audio_notes: string;
  /** Emotion and expression of the shot ("Cảm xúc"); in the first-frame, full and motion prompts. */
  emotion: string;
  /** This shot's lighting ("Ánh sáng"); replaces the location's default lighting. */
  lighting: string;
  /** Facts that hold in later shots of the scene ("Liên tục": `subject: state; …`). */
  continuity_state: string;
  /** Each character's screen side and facing ("Hướng": `CODE: screen-left, looks screen-right; …`). */
  screen_direction: string;
  shot_negative_prompt: string;
}

export function shotEditDefaults(shot: ProjectShot): ShotEditValues {
  return {
    action: shot.action,
    action_start: shot.action_start,
    action_end: shot.action_end,
    duration_seconds: shot.duration_seconds,
    shot_size: shot.shot_size,
    camera_motion: shot.camera_motion,
    composition: shot.composition,
    continuity_mode: isKnownContinuityMode(shot.continuity_mode)
      ? shot.continuity_mode
      : "standard",
    previous_shot_id: shot.previous_shot_id ?? "",
    approval_state: shot.approval_state,
    subject_codes: [...(shot.subject_codes ?? [])],
    audio_notes: shot.audio_notes ?? "",
    emotion: shot.emotion ?? "",
    lighting: shot.lighting ?? "",
    continuity_state: shot.continuity_state ?? "",
    screen_direction: shot.screen_direction ?? "",
    shot_negative_prompt: shot.shot_negative_prompt ?? "",
  };
}

/**
 * Build a PATCH body with only the fields that differ from the stored shot. The backend
 * applies `exclude_unset`, so unchanged fields must be omitted rather than resent.
 */
export function buildShotUpdate(shot: ProjectShot, values: ShotEditValues): ShotUpdate {
  const update: ShotUpdate = {};
  const action = values.action.trim();
  if (action !== shot.action.trim()) update.action = action;
  const actionStart = values.action_start.trim();
  if (actionStart !== shot.action_start.trim()) update.action_start = actionStart;
  const actionEnd = values.action_end.trim();
  if (actionEnd !== shot.action_end.trim()) update.action_end = actionEnd;
  if (values.duration_seconds !== shot.duration_seconds) {
    update.duration_seconds = values.duration_seconds;
  }
  const shotSize = values.shot_size.trim();
  if (shotSize !== shot.shot_size.trim()) update.shot_size = shotSize;
  const cameraMotion = values.camera_motion.trim();
  if (cameraMotion !== shot.camera_motion.trim()) update.camera_motion = cameraMotion;
  const composition = values.composition.trim();
  if (composition !== shot.composition.trim()) update.composition = composition;
  if (values.continuity_mode !== shot.continuity_mode) {
    update.continuity_mode = values.continuity_mode;
  }
  const previousShotId = values.previous_shot_id || null;
  if (previousShotId !== shot.previous_shot_id) update.previous_shot_id = previousShotId;
  if (values.approval_state !== shot.approval_state) update.approval_state = values.approval_state;
  const subjects = values.subject_codes;
  if (subjects.join("\n") !== (shot.subject_codes ?? []).join("\n")) {
    update.subject_codes = subjects;
  }
  const audioNotes = values.audio_notes.trim();
  if (audioNotes !== (shot.audio_notes ?? "").trim()) update.audio_notes = audioNotes;
  const emotion = values.emotion.trim();
  if (emotion !== (shot.emotion ?? "").trim()) update.emotion = emotion;
  const lighting = values.lighting.trim();
  if (lighting !== (shot.lighting ?? "").trim()) update.lighting = lighting;
  const continuityState = values.continuity_state.trim();
  if (continuityState !== (shot.continuity_state ?? "").trim()) {
    update.continuity_state = continuityState;
  }
  const screenDirection = values.screen_direction.trim();
  if (screenDirection !== (shot.screen_direction ?? "").trim()) {
    update.screen_direction = screenDirection;
  }
  const negative = values.shot_negative_prompt.trim();
  if (negative !== (shot.shot_negative_prompt ?? "").trim()) update.shot_negative_prompt = negative;
  return update;
}

/** Shots that may precede `shot`: the backend only accepts a predecessor in the same scene. */
export function previousShotCandidates(
  shot: ProjectShot,
  shots: readonly ProjectShot[],
): ProjectShot[] {
  return shots
    .filter((candidate) => candidate.id !== shot.id && candidate.scene_id === shot.scene_id)
    .sort((left, right) => left.sequence_index - right.sequence_index);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const SHOT_EDIT_FIELDS: readonly ShotEditField[] = [
  "action",
  "action_start",
  "action_end",
  "duration_seconds",
  "shot_size",
  "camera_motion",
  "composition",
  "continuity_mode",
  "previous_shot_id",
  "approval_state",
  "subject_codes",
  "audio_notes",
  "emotion",
  "lighting",
  "continuity_state",
  "screen_direction",
  "shot_negative_prompt",
];

function isShotEditField(value: unknown): value is ShotEditField {
  return typeof value === "string" && (SHOT_EDIT_FIELDS as readonly string[]).includes(value);
}

export interface ShotUpdateErrorMapping {
  /** Messages for fields the edit form shows inline. */
  fieldErrors: Partial<Record<ShotEditField, string>>;
  /** Message shown above the form; null when every problem maps to a field. */
  formError: string | null;
}

/** Field names the backend mentions in its plain-text application errors. */
const FIELD_HINTS: ReadonlyArray<[ShotEditField, RegExp]> = [
  ["previous_shot_id", /previous_shot_id/i],
  ["approval_state", /approve|blocker/i],
];

/**
 * Map a failed `PATCH /api/v1/projects/{project_id}/shots/{shot_id}` to form errors.
 * Request validation (422) returns `detail` as a list of `{loc, msg}` items; application
 * errors (409/422) return a plain-text `detail`.
 */
export function mapShotUpdateError(error: unknown): ShotUpdateErrorMapping {
  if (!(error instanceof ApiError)) {
    return {
      fieldErrors: {},
      formError: i18n.t("shot-board:errors.saveShotFailed", {
        message:
          error instanceof Error && error.message
            ? error.message
            : i18n.t("shot-board:errors.unknownError"),
      }),
    };
  }
  if (error.status === 401 || error.status === 403) {
    return {
      fieldErrors: {},
      formError:
        error.status === 403
          ? i18n.t("common:errors.actionPermissionDenied", {
              action: i18n.t("shot-board:actions.saveShot"),
            })
          : i18n.t("common:errors.actionTokenRejected", {
              action: i18n.t("shot-board:actions.saveShot"),
            }),
    };
  }
  if (error.status === 404) {
    return {
      fieldErrors: {},
      formError: i18n.t("shot-board:errors.shotNotFound"),
    };
  }

  const fieldErrors: Partial<Record<ShotEditField, string>> = {};
  const unmapped: string[] = [];
  if (Array.isArray(error.detail)) {
    for (const item of error.detail) {
      if (!isRecord(item)) continue;
      const message =
        typeof item.msg === "string" ? item.msg : i18n.t("shot-board:errors.invalidValue");
      const location = Array.isArray(item.loc) ? item.loc : [];
      const field = location[0] === "body" ? location[1] : undefined;
      if (isShotEditField(field) && !fieldErrors[field]) fieldErrors[field] = message;
      else unmapped.push(field ? `${String(field)}: ${message}` : message);
    }
  } else if (error.status === 409 || error.status === 422) {
    const field = FIELD_HINTS.find(([, pattern]) => pattern.test(error.message))?.[0];
    if (field) fieldErrors[field] = error.message;
    else unmapped.push(error.message);
  } else {
    unmapped.push(error.message);
  }

  const hasFieldErrors = Object.keys(fieldErrors).length > 0;
  let formError: string | null = null;
  if (unmapped.length > 0) {
    formError = i18n.t("shot-board:errors.saveShotFailed", { message: unmapped.join("; ") });
  } else if (!hasFieldErrors) {
    formError = i18n.t("shot-board:errors.saveShotFailed", { message: error.message });
  }
  return { fieldErrors, formError };
}

/** A model discovered by the last connection test (`capabilities_snapshot.models`). */
export interface ConnectionModelOption {
  modelId: string;
  modality: string;
  verificationStatus: string;
}

/**
 * `capabilities_snapshot` is generic JSON in the OpenAPI contract. Read the `models` list
 * written by the connection test defensively and ignore anything malformed.
 */
export function connectionModelOptions(connection: Connection): ConnectionModelOption[] {
  const models = connection.capabilities_snapshot.models;
  if (!Array.isArray(models)) return [];
  const options: ConnectionModelOption[] = [];
  for (const model of models) {
    if (!isRecord(model) || typeof model.model_id !== "string" || !model.model_id.trim()) continue;
    options.push({
      modelId: model.model_id,
      modality: typeof model.modality === "string" ? model.modality : "unknown",
      verificationStatus:
        typeof model.verification_status === "string" ? model.verification_status : "unknown",
    });
  }
  return options;
}

/** Discovered models for a task type; models of an unknown modality are offered for both. */
export function modelOptionsForTaskType(
  connection: Connection | undefined,
  taskType: GenerationTaskType,
): ConnectionModelOption[] {
  if (!connection) return [];
  return connectionModelOptions(connection).filter(
    (model) => model.modality === taskType || model.modality === "unknown",
  );
}

/** The mock provider never calls a paid upstream; every other provider may consume quota. */
export function isMockConnection(connection: Pick<Connection, "provider_type">): boolean {
  return connection.provider_type === "mock";
}

/**
 * Backend defaults for `EnqueueTaskIn` (generated types mark defaulted fields required).
 * `idempotency_key` is deliberately omitted so the backend deduplicates by content, and
 * `force_retry` defaults to false: only the "Start a new task" confirmation sets it
 * (`buildEnqueueRequest({ forceRetry: true })`).
 */
export const ENQUEUE_DEFAULTS = { priority: 10, max_polls: 60, force_retry: false } as const;

export function buildEnqueueRequest(input: {
  shotId: string;
  connectionId: string;
  modelId: string;
  taskType: GenerationTaskType;
  /** Start a new task even when an identical request already ran; needs explicit consent. */
  forceRetry?: boolean;
}): EnqueueTaskRequest {
  return {
    shot_id: input.shotId,
    connection_id: input.connectionId,
    model_id: input.modelId.trim(),
    task_type: input.taskType,
    ...ENQUEUE_DEFAULTS,
    force_retry: input.forceRetry ?? false,
  };
}

export type BatchScope =
  | { kind: "project" }
  | { kind: "scene"; sceneId: string }
  /** The shots picked on the storyboard. */
  | { kind: "shots"; shotIds: readonly string[] };

export function buildBatchLaunchRequest(input: {
  connectionId: string;
  modelId: string;
  scope: BatchScope;
  onlyChanged: boolean;
  /** Hold back shots whose own first frame has not passed the vision check. */
  requireFirstFrameQc?: boolean;
}): BatchLaunchRequest {
  return {
    connection_id: input.connectionId,
    model_id: input.modelId.trim(),
    only_changed: input.onlyChanged,
    require_first_frame_qc: input.requireFirstFrameQc ?? false,
    ...(input.scope.kind === "scene" ? { scene_id: input.scope.sceneId } : {}),
    ...(input.scope.kind === "shots" ? { shot_ids: [...input.scope.shotIds] } : {}),
  };
}

/** Shots a batch would target, mirroring the backend scene filter. */
export function batchTargetShots(shots: readonly ProjectShot[], scope: BatchScope): ProjectShot[] {
  if (scope.kind === "scene") return shots.filter((shot) => shot.scene_id === scope.sceneId);
  if (scope.kind === "shots") {
    const ids = new Set(scope.shotIds);
    return shots.filter((shot) => ids.has(shot.id));
  }
  return [...shots];
}

/** Operator-facing message for a failed enqueue or batch launch. */
export function generationErrorMessage(error: unknown, action: "enqueue" | "batch"): string {
  const errorKey =
    action === "batch" ? "shot-board:errors.batchFailed" : "shot-board:errors.enqueueFailed";
  if (!(error instanceof ApiError)) {
    const message = error instanceof Error ? error.message : "";
    return i18n.t(errorKey, { message: message || i18n.t("shot-board:errors.unknownError") });
  }
  if (error.status === 401) {
    return i18n.t("common:errors.actionTokenRejected", {
      action: i18n.t(
        action === "batch" ? "shot-board:actions.launchBatch" : "shot-board:actions.enqueue",
      ),
    });
  }
  if (error.status === 403) {
    return i18n.t("common:errors.actionPermissionDenied", {
      action: i18n.t(
        action === "batch"
          ? "shot-board:actions.launchBatch"
          : "shot-board:actions.startGeneration",
      ),
    });
  }
  if (
    action === "batch" &&
    error.status === 503 &&
    isRecord(error.detail) &&
    error.detail.code === "queue_dispatch_unavailable"
  ) {
    const batch = typeof error.detail.batch_id === "string" ? ` (${error.detail.batch_id})` : "";
    return i18n.t("shot-board:errors.batchDispatchUnavailable", { batch, message: error.message });
  }
  return i18n.t(errorKey, { message: error.message });
}

/** Why "Retry failed shots" cannot be confirmed yet (the same gates as the batch launch). */
export type RetryFailedBlockedReason = "noConnection" | "notVideo" | "noModel";

/**
 * Retry-failed always sends the generation settings' connection AND model, so the retry is
 * never run with a model that belongs to another gateway. It only produces video.
 */
export function retryFailedBlockedReason(input: {
  connection: Connection | undefined;
  modelId: string;
  taskType: GenerationTaskType;
}): RetryFailedBlockedReason | null {
  if (!input.connection) return "noConnection";
  if (input.taskType !== "video") return "notVideo";
  if (!input.modelId.trim()) return "noModel";
  return null;
}

/** A shot the retry-failed endpoint refused (`detail.shots[]` of a 422). */
export interface RetryShotError {
  shotId: string;
  message: string;
}

export interface RetryFailedFeedback {
  message: string;
  /** Per-shot refusals; empty unless the backend listed them. */
  shotErrors: RetryShotError[];
}

/**
 * Operator-facing feedback for a failed `POST .../batch/retry-failed`. A 422
 * `retry_precondition_failed` lists the refused shots (nothing was enqueued); a 422
 * `retry_partially_applied` means some tasks were already created and published.
 */
export function retryFailedFeedback(error: unknown): RetryFailedFeedback {
  if (!(error instanceof ApiError)) {
    const message = error instanceof Error ? error.message : "";
    return {
      message: i18n.t("shot-board:errors.retryFailedFailed", {
        message: message || i18n.t("shot-board:errors.unknownError"),
      }),
      shotErrors: [],
    };
  }
  const action = i18n.t("shot-board:actions.retryFailed");
  if (error.status === 401) {
    return {
      message: i18n.t("common:errors.actionTokenRejected", { action }),
      shotErrors: [],
    };
  }
  if (error.status === 403) {
    return {
      message: i18n.t("common:errors.actionPermissionDenied", { action }),
      shotErrors: [],
    };
  }
  const detail = isRecord(error.detail) ? error.detail : null;
  if (error.status === 422 && detail?.code === "retry_precondition_failed") {
    const shotErrors = Array.isArray(detail.shots)
      ? detail.shots.flatMap((item): RetryShotError[] =>
          isRecord(item) && typeof item.shot_id === "string" && typeof item.message === "string"
            ? [{ shotId: item.shot_id, message: item.message }]
            : [],
        )
      : [];
    return { message: i18n.t("shot-board:errors.retryPreconditionFailed"), shotErrors };
  }
  if (error.status === 422 && detail?.code === "retry_partially_applied") {
    const created = Array.isArray(detail.new_task_ids) ? detail.new_task_ids.length : 0;
    return {
      message: i18n.t("shot-board:errors.retryPartiallyApplied", {
        count: created,
        message: error.message,
      }),
      shotErrors: [],
    };
  }
  return {
    message: i18n.t("shot-board:errors.retryFailedFailed", { message: error.message }),
    shotErrors: [],
  };
}
