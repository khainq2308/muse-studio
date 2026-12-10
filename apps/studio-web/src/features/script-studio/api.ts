import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import {
  NORMALIZATION_POLL_MS,
  NORMALIZATION_POLL_WINDOW_MS,
  isNormalizationFinished,
  type BibleEntryCreateRequest,
  type ScriptImportRequest,
  type ScriptNormalizeRequest,
  type ScriptRevisionApplyRequest,
  type ShotExportFormat,
  type UploadedAsset,
} from "@/features/script-studio/state";
import { apiGet, apiPost, apiRequest, downloadFile } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { queryKeys } from "@/lib/api/queryKeys";
import { useAssetMedia } from "@/lib/media/use-asset-media";
import { useSessionStore } from "@/lib/stores/session-store";

export const ASSET_UPLOAD_PATH = "/api/v1/assets/upload";
export const SHOTS_EXPORT_PATH = "/api/v1/projects/{project_id}/shots/export";

interface MutationScope {
  projectId: string;
  sessionVersion: number;
}

export { useStoryBible } from "@/entities/story-bible/api";

/** Saved script revisions for one project (`GET /api/v1/projects/{project_id}/script-revisions`). */
export function useScriptRevisions(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  return useQuery({
    queryKey: queryKeys.scriptRevisions(sessionVersion, projectId),
    queryFn: ({ signal }) =>
      apiGet("/api/v1/projects/{project_id}/script-revisions", {
        signal,
        pathParams: { project_id: projectId },
      }),
    retry: false,
  });
}

export { useProjectShots } from "@/entities/shot/api";

function invalidateStoryBibleAndShots(
  queryClient: ReturnType<typeof useQueryClient>,
  scope: MutationScope,
) {
  return Promise.all([
    queryClient.invalidateQueries({
      queryKey: queryKeys.storyBible(scope.sessionVersion, scope.projectId),
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.projectShots(scope.sessionVersion, scope.projectId),
    }),
  ]);
}

/**
 * Create or update a Story Bible entry by `(project_id, code_name)`
 * (`POST /api/v1/projects/{project_id}/story-bible`). The backend atomically recompiles every
 * shot of the project, so both the Story Bible and the project shot list are invalidated.
 */
export function useUpsertStoryBibleEntry(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: queryKeys.scriptStudioActions(sessionVersion, projectId),
    mutationFn: ({
      request,
      projectId: scopeProjectId,
    }: { request: BibleEntryCreateRequest; editorKey: string } & MutationScope) =>
      apiPost("/api/v1/projects/{project_id}/story-bible", request, {
        pathParams: { project_id: scopeProjectId },
      }),
    onSettled: (_data, _error, variables) => invalidateStoryBibleAndShots(queryClient, variables),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (request: BibleEntryCreateRequest, options?: { editorKey?: string }) =>
      rawMutate({
        request,
        editorKey: options?.editorKey ?? request.code_name,
        projectId,
        sessionVersion,
      }),
    [projectId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

function invalidatePipelineAfterImport(
  queryClient: ReturnType<typeof useQueryClient>,
  scope: MutationScope,
) {
  return Promise.all([
    queryClient.invalidateQueries({
      queryKey: queryKeys.storyBible(scope.sessionVersion, scope.projectId),
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.scriptRevisions(scope.sessionVersion, scope.projectId),
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.projectShots(scope.sessionVersion, scope.projectId),
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.shotTakesPrefix(scope.sessionVersion, scope.projectId),
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.shotTakeComparePrefix(scope.sessionVersion, scope.projectId),
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.queueTasksPrefix(scope.sessionVersion, scope.projectId),
    }),
    queryClient.invalidateQueries({
      queryKey: queryKeys.projects(scope.sessionVersion),
    }),
  ]);
}

/**
 * Import and analyze a script (`POST /api/v1/projects/{project_id}/scripts/import`).
 * When `auto_apply_proposal` is true, the backend replaces the Story Bible, scenes, and shots
 * (and, with `replace_existing`, existing takes and finished tasks), then recompiles prompts.
 */
export function useImportScript(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: queryKeys.scriptStudioActions(sessionVersion, projectId),
    mutationFn: ({
      request,
      projectId: scopeProjectId,
    }: { request: ScriptImportRequest } & MutationScope) =>
      apiPost("/api/v1/projects/{project_id}/scripts/import", request, {
        pathParams: { project_id: scopeProjectId },
      }),
    onSettled: (_data, _error, variables) => {
      if (!variables) return;
      if (variables.request.auto_apply_proposal) {
        return invalidatePipelineAfterImport(queryClient, variables);
      }
      return Promise.all([
        queryClient.invalidateQueries({
          queryKey: queryKeys.scriptRevisions(variables.sessionVersion, variables.projectId),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.projects(variables.sessionVersion),
        }),
      ]);
    },
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (request: ScriptImportRequest) => rawMutate({ request, projectId, sessionVersion }),
    [projectId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

export interface ApplyScriptRevisionVariables {
  revisionId: string;
  request?: ScriptRevisionApplyRequest;
}

/**
 * Apply a saved script revision (`POST /api/v1/projects/{project_id}/script-revisions/{revision_id}/apply`).
 * Compiles the revision's screenplay into Story Bible entries, scenes, and shots.
 */
export function useApplyScriptRevision(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: queryKeys.scriptStudioActions(sessionVersion, projectId),
    mutationFn: ({
      revisionId,
      request = { replace_existing: false, keep_story_bible: false },
      projectId: scopeProjectId,
    }: ApplyScriptRevisionVariables & MutationScope) =>
      apiPost("/api/v1/projects/{project_id}/script-revisions/{revision_id}/apply", request, {
        pathParams: { project_id: scopeProjectId, revision_id: revisionId },
      }),
    onSettled: (_data, _error, variables) => {
      if (!variables) return;
      return invalidatePipelineAfterImport(queryClient, variables);
    },
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (variables: ApplyScriptRevisionVariables) =>
      rawMutate({ ...variables, projectId, sessionVersion }),
    [projectId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

export interface UploadReferenceAssetVariables {
  file: File;
  isLockedReference?: boolean;
  editorKey?: string;
}

/**
 * Upload a reference image asset (`POST /api/v1/assets/upload` as `multipart/form-data`).
 * Returns the persisted `AssetOut` record so its `id` can be attached to `reference_asset_ids`.
 */
export function useUploadReferenceAsset(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: queryKeys.scriptStudioActions(sessionVersion, projectId),
    mutationFn: ({
      file,
      isLockedReference = true,
      projectId: scopeProjectId,
    }: UploadReferenceAssetVariables & { editorKey: string } & MutationScope) => {
      const formData = new FormData();
      formData.append("project_id", scopeProjectId);
      formData.append("asset_type", "reference");
      formData.append("is_locked_reference", String(Boolean(isLockedReference)));
      formData.append("file", file);
      return apiRequest<UploadedAsset>(ASSET_UPLOAD_PATH, {
        method: "POST",
        body: formData,
      });
    },
    onSettled: (_data, _error, variables) =>
      queryClient.invalidateQueries({
        queryKey: queryKeys.projects(variables.sessionVersion),
      }),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (variables: UploadReferenceAssetVariables) =>
      rawMutate({
        ...variables,
        editorKey: variables.editorKey ?? "__new__",
        projectId,
        sessionVersion,
      }),
    [projectId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

/**
 * Authenticated bytes of one reference asset (`GET /api/v1/assets/{asset_id}/download`).
 * Shares `queryKeys.assetMedia` with the Shot Board so downloaded thumbnails are reused.
 */
export const useReferenceAssetMedia = useAssetMedia;

/**
 * Download the project shot list as JSON or CSV
 * (`GET /api/v1/projects/{project_id}/shots/export?format=json|csv`).
 */
export function useExportProjectShots(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const mutation = useMutation({
    mutationKey: queryKeys.scriptStudioActions(sessionVersion, projectId),
    mutationFn: ({
      format,
      projectId: scopeProjectId,
    }: { format: ShotExportFormat } & MutationScope) =>
      downloadFile(SHOTS_EXPORT_PATH, `${scopeProjectId}-shots.${format}`, {
        pathParams: { project_id: scopeProjectId },
        query: { format },
      }),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (format: ShotExportFormat) => rawMutate({ format, projectId, sessionVersion }),
    [projectId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

/**
 * The documented MuseFlow v2 example (`GET /api/v1/projects/{project_id}/scripts/v2-template`).
 * Fetched on demand when the operator inserts it; the content never changes at runtime.
 */
export function useScriptV2Template(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  return useQuery({
    queryKey: queryKeys.scriptV2Template(sessionVersion, projectId),
    queryFn: ({ signal }) =>
      apiGet("/api/v1/projects/{project_id}/scripts/v2-template", {
        signal,
        pathParams: { project_id: projectId },
      }),
    enabled: false,
    staleTime: Infinity,
  });
}

/**
 * Check a script without saving it (`POST /api/v1/projects/{project_id}/scripts/validate`):
 * MuseFlow v2 issues by line, or the lenient analyzer's warnings for other scripts.
 */
export function useValidateScript(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const mutation = useMutation({
    mutationKey: queryKeys.scriptStudioActions(sessionVersion, projectId),
    mutationFn: ({
      rawContent,
      projectId: scopeProjectId,
    }: { rawContent: string } & MutationScope) =>
      apiPost(
        "/api/v1/projects/{project_id}/scripts/validate",
        { raw_content: rawContent },
        { pathParams: { project_id: scopeProjectId } },
      ),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (rawContent: string) => rawMutate({ rawContent, projectId, sessionVersion }),
    [projectId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

/**
 * Start a chat-model conversion of a script into a MuseFlow v2 draft
 * (`POST /api/v1/projects/{project_id}/scripts/normalize`, 202). Nothing is applied.
 */
export function useStartScriptNormalization(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const mutation = useMutation({
    mutationKey: queryKeys.scriptStudioActions(sessionVersion, projectId),
    mutationFn: ({
      request,
      projectId: scopeProjectId,
    }: { request: ScriptNormalizeRequest } & MutationScope) =>
      apiPost("/api/v1/projects/{project_id}/scripts/normalize", request, {
        pathParams: { project_id: scopeProjectId },
      }),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (request: ScriptNormalizeRequest) => rawMutate({ request, projectId, sessionVersion }),
    [projectId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

/**
 * One normalization job (`GET /api/v1/projects/{project_id}/scripts/normalize/{job_id}`),
 * polled until it succeeds, fails or is reported stale, within a bounded window.
 */
export function useScriptNormalization(projectId: string, jobId: string | null) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  return useQuery({
    queryKey: queryKeys.scriptNormalization(sessionVersion, projectId, jobId ?? ""),
    queryFn: ({ signal }) =>
      apiGet("/api/v1/projects/{project_id}/scripts/normalize/{job_id}", {
        signal,
        pathParams: { project_id: projectId, job_id: jobId! },
      }),
    enabled: Boolean(jobId),
    refetchInterval: (query) => {
      if (isNormalizationFinished(query.state.data)) return false;
      const startedAt =
        query.state.dataUpdatedAt - query.state.dataUpdateCount * NORMALIZATION_POLL_MS;
      return Date.now() - startedAt > NORMALIZATION_POLL_WINDOW_MS ? false : NORMALIZATION_POLL_MS;
    },
  });
}

export type LogicReview = components["schemas"]["LogicReviewOut"];
export type LogicIssue = components["schemas"]["LogicIssueOut"];

/** Whether a logic review is still waiting or running on the worker. */
export function isLogicReviewRunning(review: { state: string } | undefined): boolean {
  return review?.state === "queued" || review?.state === "running";
}

/** The latest story-logic review of the script, polled while it runs. */
export function useLogicReview(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  return useQuery({
    queryKey: queryKeys.logicReview(sessionVersion, projectId),
    queryFn: ({ signal }) =>
      apiGet("/api/v1/projects/{project_id}/logic-review", {
        signal,
        pathParams: { project_id: projectId },
      }),
    enabled: Boolean(projectId),
    refetchInterval: (query) => (isLogicReviewRunning(query.state.data) ? 5000 : false),
  });
}

/**
 * Ask the chat model to review the whole script for story-logic faults
 * (`POST /api/v1/projects/{project_id}/logic-review`, 202). Chat turns only; nothing changes.
 */
export function useStartLogicReview(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: queryKeys.scriptStudioActions(sessionVersion, projectId),
    mutationFn: ({
      connectionId,
      projectId: scopeProjectId,
    }: { connectionId: string } & MutationScope) =>
      apiPost(
        "/api/v1/projects/{project_id}/logic-review",
        { connection_id: connectionId },
        { pathParams: { project_id: scopeProjectId } },
      ),
    onSettled: (_data, _error, variables) =>
      queryClient.invalidateQueries({
        queryKey: queryKeys.logicReview(variables.sessionVersion, variables.projectId),
      }),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (connectionId: string) => rawMutate({ connectionId, projectId, sessionVersion }),
    [projectId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}
