import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { apiGet, apiPatch, apiPost, type ApiJsonResponse } from "@/lib/api/client";
import { queryKeys } from "@/lib/api/queryKeys";
import { isReferenceImageJobFinished } from "@/entities/reference-image/state";
import type { components } from "@/lib/api/schema";
import { useAssetMedia } from "@/lib/media/use-asset-media";
import type {
  BatchLaunchRequest,
  EnqueueTaskRequest,
  ShotUpdate,
} from "@/features/shot-board/state";
import {
  REGENERATE_REQUEST_TIMEOUT_MS,
  type ContinuityFlagRequest,
} from "@/features/shot-board/takes";
import { useSessionStore } from "@/lib/stores/session-store";

export const SHOT_PATCH_PATH = "/api/v1/projects/{project_id}/shots/{shot_id}";
type ShotPatchResponse = ApiJsonResponse<typeof SHOT_PATCH_PATH, "patch">;

export { useProjectShots } from "@/entities/shot/api";

/** Project and admin session captured when a mutation starts, so settling refreshes them. */
interface MutationScope {
  projectId: string;
  sessionVersion: number;
}

export interface ShotUpdateVariables {
  shotId: string;
  update: ShotUpdate;
}

/**
 * PATCH a shot. The backend recompiles every shot of the project after a change (prompt
 * hashes and lint of neighbours can move), so the whole project shot list is invalidated.
 */
export function useUpdateShot(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: ({
      shotId,
      update,
      projectId: scopeProjectId,
    }: ShotUpdateVariables & MutationScope) =>
      apiPatch<ShotPatchResponse>(SHOT_PATCH_PATH, update, {
        pathParams: { project_id: scopeProjectId, shot_id: shotId },
      }),
    onSettled: (_data, _error, variables) =>
      queryClient.invalidateQueries({
        queryKey: queryKeys.projectShots(variables.sessionVersion, variables.projectId),
      }),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (variables: ShotUpdateVariables, options?: { onSuccess?: () => void }) =>
      rawMutate({ ...variables, projectId, sessionVersion }, { onSuccess: options?.onSuccess }),
    [projectId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

function invalidateGenerationViews(
  queryClient: ReturnType<typeof useQueryClient>,
  scope: MutationScope,
) {
  return Promise.all([
    queryClient.invalidateQueries({
      queryKey: queryKeys.projectShots(scope.sessionVersion, scope.projectId),
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.queueTasksPrefix(scope.sessionVersion, scope.projectId),
    }),
  ]);
}

/**
 * Enqueue one shot (`POST /api/v1/queue/tasks`). The request omits `idempotency_key` so the
 * backend deduplicates by content; `created_new: false` in the response means an existing
 * task was returned.
 */
export function useEnqueueShotTask(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: queryKeys.shotBoardGeneration(sessionVersion, projectId),
    mutationFn: ({ request }: { request: EnqueueTaskRequest } & MutationScope) =>
      apiPost("/api/v1/queue/tasks", request),
    onSettled: (_data, _error, variables) => invalidateGenerationViews(queryClient, variables),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (request: EnqueueTaskRequest) => rawMutate({ request, projectId, sessionVersion }),
    [projectId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

/**
 * Takes of one shot (`GET /api/v1/queue/shots/{shot_id}/takes`). The Shot Board loads them for
 * the selected shot only; the take review shares the same cache entry.
 */
export function useShotTakes(projectId: string, shotId: string, options?: { enabled?: boolean }) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  return useQuery({
    queryKey: queryKeys.shotTakes(sessionVersion, projectId, shotId),
    queryFn: ({ signal }) =>
      apiGet("/api/v1/queue/shots/{shot_id}/takes", { signal, pathParams: { shot_id: shotId } }),
    enabled: (options?.enabled ?? true) && Boolean(shotId),
    // A clip check runs on the worker: poll until it settles.
    refetchInterval: (query) => {
      const takes = query.state.data;
      return Array.isArray(takes) && takes.some((take) => isClipCheckRunning(take.clip_check))
        ? 5000
        : false;
    },
  });
}

/** Whether a take's clip check is still queued or running on the worker. */
export function isClipCheckRunning(check: { state: string } | null | undefined): boolean {
  return check?.state === "queued" || check?.state === "running";
}

export interface CheckClipVariables extends SelectTakeVariables {
  connectionId: string;
}

/**
 * Check frames sampled inside a take against the cast's reference images: chat turns on the
 * gateway, no image or video generation. The result arrives on the take (`clip_check`).
 */
export function useCheckTakeClip(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: queryKeys.shotTakeActions(sessionVersion, projectId),
    mutationFn: ({ shotId, takeId, connectionId }: CheckClipVariables & MutationScope) =>
      apiPost(
        "/api/v1/queue/shots/{shot_id}/takes/{take_id}/clip-check",
        { connection_id: connectionId },
        { pathParams: { shot_id: shotId, take_id: takeId } },
      ),
    onSettled: (_data, _error, variables) =>
      queryClient.invalidateQueries({
        queryKey: queryKeys.shotTakesPrefix(variables.sessionVersion, variables.projectId),
      }),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (variables: CheckClipVariables) => rawMutate({ ...variables, projectId, sessionVersion }),
    [projectId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

/** Server-side A/B comparison of two takes; disabled until two distinct takes are chosen. */
export function useCompareTakes(
  projectId: string,
  shotId: string,
  pair: readonly [string, string] | null,
) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const [takeAId = "", takeBId = ""] = pair ?? [];
  return useQuery({
    queryKey: queryKeys.shotTakeCompare(sessionVersion, projectId, shotId, takeAId, takeBId),
    queryFn: ({ signal }) =>
      apiGet("/api/v1/projects/{project_id}/shots/{shot_id}/compare-takes", {
        signal,
        pathParams: { project_id: projectId, shot_id: shotId },
        query: { take_a_id: takeAId, take_b_id: takeBId },
      }),
    enabled: Boolean(pair) && takeAId !== takeBId,
  });
}

export { useAssetMedia };

function invalidateTakeViews(queryClient: ReturnType<typeof useQueryClient>, scope: MutationScope) {
  return Promise.all([
    queryClient.invalidateQueries({
      queryKey: queryKeys.projectShots(scope.sessionVersion, scope.projectId),
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.shotTakesPrefix(scope.sessionVersion, scope.projectId),
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.shotTakeComparePrefix(scope.sessionVersion, scope.projectId),
    }),
  ]);
}

export interface SelectTakeVariables {
  shotId: string;
  takeId: string;
}

/**
 * Select a take (`POST /api/v1/queue/shots/{shot_id}/takes/{take_id}/select`). The shot's
 * last frame follows the selected take and frame-chained downstream shots may be re-pointed,
 * so the whole project shot list and every take view are invalidated.
 */
/**
 * Measure again whether a take starts from the still it was conditioned on: local FFmpeg work on
 * the server, no provider call or quota. 409 when the take was rendered without a first frame.
 */
export function useCheckTakeSeam(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: queryKeys.shotTakeActions(sessionVersion, projectId),
    mutationFn: ({ shotId, takeId }: SelectTakeVariables & MutationScope) =>
      apiPost("/api/v1/queue/shots/{shot_id}/takes/{take_id}/seam-check", undefined, {
        pathParams: { shot_id: shotId, take_id: takeId },
      }),
    onSettled: (_data, _error, variables) =>
      queryClient.invalidateQueries({
        queryKey: queryKeys.shotTakesPrefix(variables.sessionVersion, variables.projectId),
      }),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (variables: SelectTakeVariables) => rawMutate({ ...variables, projectId, sessionVersion }),
    [projectId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

export function useSelectTake(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: queryKeys.shotTakeActions(sessionVersion, projectId),
    mutationFn: ({ shotId, takeId }: SelectTakeVariables & MutationScope) =>
      apiPost("/api/v1/queue/shots/{shot_id}/takes/{take_id}/select", undefined, {
        pathParams: { shot_id: shotId, take_id: takeId },
      }),
    onSettled: (_data, _error, variables) => invalidateTakeViews(queryClient, variables),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (variables: SelectTakeVariables) => rawMutate({ ...variables, projectId, sessionVersion }),
    [projectId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

export interface FlagTakeVariables {
  shotId: string;
  takeId: string;
  request: ContinuityFlagRequest;
}

/**
 * Flag (or clear) continuity on a take, optionally regenerating the shot now
 * (`POST /api/v1/projects/{project_id}/shots/{shot_id}/takes/{take_id}/flag-continuity`).
 * A regeneration enqueues a new task, so queue views are refreshed too.
 */
export function useFlagTakeContinuity(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: queryKeys.shotTakeActions(sessionVersion, projectId),
    mutationFn: ({
      shotId,
      takeId,
      request,
      projectId: scopeProjectId,
    }: FlagTakeVariables & MutationScope) =>
      apiPost(
        "/api/v1/projects/{project_id}/shots/{shot_id}/takes/{take_id}/flag-continuity",
        request,
        {
          pathParams: { project_id: scopeProjectId, shot_id: shotId, take_id: takeId },
          ...(request.regenerate_now ? { timeoutMs: REGENERATE_REQUEST_TIMEOUT_MS } : {}),
        },
      ),
    onSettled: (_data, _error, variables) =>
      Promise.all([
        invalidateTakeViews(queryClient, variables),
        queryClient.invalidateQueries({
          queryKey: queryKeys.queueTasksPrefix(variables.sessionVersion, variables.projectId),
        }),
      ]),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (variables: FlagTakeVariables) => rawMutate({ ...variables, projectId, sessionVersion }),
    [projectId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

/** Launch a batch render (`POST /api/v1/projects/{project_id}/batch/launch`). */
export function useLaunchBatch(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: queryKeys.shotBoardGeneration(sessionVersion, projectId),
    mutationFn: ({
      request,
      projectId: scopeProjectId,
    }: { request: BatchLaunchRequest } & MutationScope) =>
      apiPost("/api/v1/projects/{project_id}/batch/launch", request, {
        pathParams: { project_id: scopeProjectId },
      }),
    onSettled: (_data, _error, variables) => invalidateGenerationViews(queryClient, variables),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (request: BatchLaunchRequest) => rawMutate({ request, projectId, sessionVersion }),
    [projectId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

/**
 * Retry every failed shot of the project
 * (`POST /api/v1/projects/{project_id}/batch/retry-failed`). The endpoint takes no body: the
 * `connection_id` and `model_id` queries (always both, from the generation settings, like batch
 * launch) apply to every retried shot, so a model id is never replayed on another gateway. It
 * creates new tasks (`force_retry`), so callers must confirm first.
 */
export function useRetryFailedShots(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: queryKeys.shotBoardGeneration(sessionVersion, projectId),
    mutationFn: ({
      connectionId,
      modelId,
      projectId: scopeProjectId,
    }: RetryFailedVariables & MutationScope) =>
      apiPost("/api/v1/projects/{project_id}/batch/retry-failed", undefined, {
        pathParams: { project_id: scopeProjectId },
        query: { connection_id: connectionId, model_id: modelId.trim() },
      }),
    // Also on error: a 422 `retry_partially_applied` has already created tasks.
    onSettled: (_data, _error, variables) => invalidateGenerationViews(queryClient, variables),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (variables: RetryFailedVariables) => rawMutate({ ...variables, projectId, sessionVersion }),
    [projectId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

export interface RetryFailedVariables {
  /** The connection every failed shot is retried on. */
  connectionId: string;
  /** The model requested for every retried shot (the generation settings' model). */
  modelId: string;
}

export type FirstFrameBatchRequest = components["schemas"]["FirstFrameBatchIn"];

/**
 * First-frame jobs are polled every 4 s while any is queued or running. The poll ends by itself:
 * the server marks a job `stale` once the worker stops reporting, and stale jobs are not active.
 */
export const FIRST_FRAME_POLL_MS = 4000;

/**
 * Render the first frame of many shots one image at a time (ADR-020,
 * `POST /api/v1/projects/{project_id}/first-frame-images`, 202). Each image spends one image
 * generation; chained shots, shots with a first frame and shots with a running job are skipped.
 */
export function useStartFirstFrameBatch(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: queryKeys.referenceImageActions(sessionVersion, projectId),
    mutationFn: ({
      request,
      projectId: scopeProjectId,
    }: { request: FirstFrameBatchRequest } & MutationScope) =>
      apiPost("/api/v1/projects/{project_id}/first-frame-images", request, {
        pathParams: { project_id: scopeProjectId },
      }),
    onSettled: (_data, _error, variables) =>
      queryClient.invalidateQueries({
        queryKey: queryKeys.referenceImageJobs(
          variables.sessionVersion,
          variables.projectId,
          "shot_first_frame",
        ),
      }),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (request: FirstFrameBatchRequest) => rawMutate({ request, projectId, sessionVersion }),
    [projectId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

export type FirstFrameQcRequest = components["schemas"]["FirstFrameQcIn"];

/**
 * Check shot first frames against the Story Bible with the vision chat model
 * (`POST /api/v1/projects/{project_id}/first-frame-qc`, 202). One chat turn per frame; no image or
 * video generation is spent. Results arrive on the shots (`first_frame_qc`).
 */
export function useStartFirstFrameQc(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: queryKeys.referenceImageActions(sessionVersion, projectId),
    mutationFn: ({
      request,
      projectId: scopeProjectId,
    }: { request: FirstFrameQcRequest } & MutationScope) =>
      apiPost("/api/v1/projects/{project_id}/first-frame-qc", request, {
        pathParams: { project_id: scopeProjectId },
      }),
    onSettled: (_data, _error, variables) =>
      queryClient.invalidateQueries({
        queryKey: queryKeys.projectShots(variables.sessionVersion, variables.projectId),
      }),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (request: FirstFrameQcRequest) => rawMutate({ request, projectId, sessionVersion }),
    [projectId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

/**
 * The project's first-frame jobs, newest first (`GET .../reference-image-jobs`): the source of
 * the Shot stage's "rendering" markers and batch progress, so they survive a reload.
 */
export function useFirstFrameJobs(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  return useQuery({
    queryKey: queryKeys.referenceImageJobs(sessionVersion, projectId, "shot_first_frame"),
    queryFn: ({ signal }) =>
      apiGet("/api/v1/projects/{project_id}/reference-image-jobs", {
        signal,
        pathParams: { project_id: projectId },
        query: { target_kind: "shot_first_frame", limit: 200 },
      }),
    refetchInterval: (query) =>
      query.state.data?.items?.some((job) => !isReferenceImageJobFinished(job))
        ? FIRST_FRAME_POLL_MS
        : false,
  });
}

export type SetCameraSuggestion = components["schemas"]["SetCameraSuggestionOut"];

/** Cameras the server suggests for shots without one, or whose camera has the action behind it. */
export function useSetCameraSuggestions(projectId: string, options?: { enabled?: boolean }) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  return useQuery({
    queryKey: queryKeys.setCameraSuggestions(sessionVersion, projectId),
    queryFn: ({ signal }) =>
      apiGet("/api/v1/projects/{project_id}/set-camera-suggestions", {
        signal,
        pathParams: { project_id: projectId },
      }),
    enabled: options?.enabled ?? true,
  });
}

/**
 * Take shots from their suggested cameras: one shot PATCH (`set_camera_id`) after another, since
 * each recompiles the project's shots, then one refresh of the shot list (and the suggestions).
 * Stops at the first failure; the shots patched before it keep their new camera.
 */
export function useApplyCameraSuggestions(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: queryKeys.applyCameraSuggestions(sessionVersion, projectId),
    mutationFn: async (suggestions: readonly SetCameraSuggestion[]) => {
      for (const suggestion of suggestions) {
        await apiPatch<ShotPatchResponse>(
          SHOT_PATCH_PATH,
          { set_camera_id: suggestion.camera_id },
          { pathParams: { project_id: projectId, shot_id: suggestion.shot_id } },
        );
      }
    },
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: queryKeys.projectShots(sessionVersion, projectId),
      }),
  });
}

/** One shot's first-frame jobs, newest first: every frame it has had (its history). */
export function useShotFirstFrameHistory(projectId: string, shotId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  return useQuery({
    queryKey: queryKeys.shotFirstFrameHistory(sessionVersion, projectId, shotId),
    queryFn: ({ signal }) =>
      apiGet("/api/v1/projects/{project_id}/reference-image-jobs", {
        signal,
        pathParams: { project_id: projectId },
        query: { target_kind: "shot_first_frame", target_id: shotId, limit: 200 },
      }),
  });
}
