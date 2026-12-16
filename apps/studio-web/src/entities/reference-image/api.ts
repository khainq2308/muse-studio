import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import {
  REFERENCE_IMAGE_POLL_MS,
  REFERENCE_IMAGE_POLL_WINDOW_MS,
  isReferenceImageJobFinished,
  type BibleReferenceRequest,
  type FirstFrameRequest,
  type ImageAnswer,
} from "@/entities/reference-image/state";
import { apiGet, apiPost } from "@/lib/api/client";
import { queryKeys } from "@/lib/api/queryKeys";
import type { components } from "@/lib/api/schema";
import { useSessionStore } from "@/lib/stores/session-store";

interface MutationScope {
  projectId: string;
  sessionVersion: number;
}

/**
 * Render a reference image for a Story Bible entry (ADR-020,
 * `POST /api/v1/projects/{project_id}/story-bible/{code_name}/reference-images`, 202). The
 * worker appends the image to the entry's `reference_asset_ids`. Spends one image generation.
 */
export function useStartBibleReferenceImage(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const mutation = useMutation({
    mutationKey: queryKeys.referenceImageActions(sessionVersion, projectId),
    mutationFn: ({
      codeName,
      request,
      projectId: scopeProjectId,
    }: { codeName: string; request: BibleReferenceRequest } & MutationScope) =>
      apiPost("/api/v1/projects/{project_id}/story-bible/{code_name}/reference-images", request, {
        pathParams: { project_id: scopeProjectId, code_name: codeName },
      }),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (codeName: string, request: BibleReferenceRequest) =>
      rawMutate({ codeName, request, projectId, sessionVersion }),
    [projectId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

/**
 * Render the opening still of a shot (ADR-020,
 * `POST /api/v1/projects/{project_id}/shots/{shot_id}/first-frame-image`, 202). The worker sets
 * it as the shot's `first_frame_asset_id`. Spends one image generation.
 */
export function useStartShotFirstFrameImage(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const mutation = useMutation({
    mutationKey: queryKeys.referenceImageActions(sessionVersion, projectId),
    mutationFn: ({
      shotId,
      request,
      projectId: scopeProjectId,
    }: { shotId: string; request: FirstFrameRequest } & MutationScope) =>
      apiPost("/api/v1/projects/{project_id}/shots/{shot_id}/first-frame-image", request, {
        pathParams: { project_id: scopeProjectId, shot_id: shotId },
      }),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (shotId: string, request: FirstFrameRequest) =>
      rawMutate({ shotId, request, projectId, sessionVersion }),
    [projectId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

export type FirstFrameEditRequest = components["schemas"]["FirstFrameEditIn"];

/**
 * Redraw a shot's first frame with one change (`POST …/first-frame-image/edit`): the current frame
 * goes back as the reference, an optional region as a red box on a copy. Spends one image.
 */
export function useEditShotFirstFrame(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const mutation = useMutation({
    mutationKey: queryKeys.referenceImageActions(sessionVersion, projectId),
    mutationFn: ({
      shotId,
      request,
      projectId: scopeProjectId,
    }: { shotId: string; request: FirstFrameEditRequest } & MutationScope) =>
      apiPost("/api/v1/projects/{project_id}/shots/{shot_id}/first-frame-image/edit", request, {
        pathParams: { project_id: scopeProjectId, shot_id: shotId },
      }),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (shotId: string, request: FirstFrameEditRequest) =>
      rawMutate({ shotId, request, projectId, sessionVersion }),
    [projectId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

/**
 * One reference image job (`GET /api/v1/projects/{project_id}/reference-image-jobs/{job_id}`),
 * polled until it succeeds, fails or turns stale, within a bounded window.
 */
export function useReferenceImageJob(projectId: string, jobId: string | null) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  return useQuery({
    queryKey: queryKeys.referenceImageJob(sessionVersion, projectId, jobId ?? ""),
    queryFn: ({ signal }) =>
      apiGet("/api/v1/projects/{project_id}/reference-image-jobs/{job_id}", {
        signal,
        pathParams: { project_id: projectId, job_id: jobId! },
      }),
    enabled: Boolean(jobId),
    refetchInterval: (query) => {
      if (isReferenceImageJobFinished(query.state.data)) return false;
      const startedAt =
        query.state.dataUpdatedAt - query.state.dataUpdateCount * REFERENCE_IMAGE_POLL_MS;
      return Date.now() - startedAt > REFERENCE_IMAGE_POLL_WINDOW_MS
        ? false
        : REFERENCE_IMAGE_POLL_MS;
    },
  });
}

/**
 * Answer the image model's question in its open conversation, or skip the image
 * (`POST /api/v1/projects/{project_id}/reference-image-jobs/{job_id}/reply|cancel`). The worker
 * keeps polling the same provider task, so an answer spends no new image. Refreshes the job
 * queries so the question disappears at once.
 */
export function useAnswerReferenceImageJob(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: queryKeys.referenceImageActions(sessionVersion, projectId),
    mutationFn: ({ jobId, answer }: { jobId: string; answer: ImageAnswer | "skip" }) =>
      answer === "skip"
        ? apiPost("/api/v1/projects/{project_id}/reference-image-jobs/{job_id}/cancel", undefined, {
            pathParams: { project_id: projectId, job_id: jobId },
          })
        : apiPost("/api/v1/projects/{project_id}/reference-image-jobs/{job_id}/reply", answer, {
            pathParams: { project_id: projectId, job_id: jobId },
          }),
    onSettled: () =>
      queryClient.invalidateQueries({
        predicate: (query) =>
          query.queryKey.includes(projectId) &&
          String(query.queryKey[0] ?? "").startsWith("reference-image"),
      }),
  });
}

/** Image jobs are polled every 4 s while any is queued or running (the server marks dead ones stale). */
export const REFERENCE_IMAGE_LIST_POLL_MS = 4000;

/**
 * The project's reference image jobs of every kind, newest first
 * (`GET /api/v1/projects/{project_id}/reference-image-jobs`), for the queue and its pill.
 */
export function useReferenceImageJobList(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  return useQuery({
    queryKey: queryKeys.referenceImageJobs(sessionVersion, projectId, "all"),
    queryFn: ({ signal }) =>
      apiGet("/api/v1/projects/{project_id}/reference-image-jobs", {
        signal,
        pathParams: { project_id: projectId },
        query: { limit: 100 },
      }),
    refetchInterval: (query) =>
      query.state.data?.items?.some((job) => !isReferenceImageJobFinished(job))
        ? REFERENCE_IMAGE_LIST_POLL_MS
        : false,
  });
}
