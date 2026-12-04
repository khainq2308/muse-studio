import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { apiGet, apiPatch, apiPost, type ApiJsonResponse } from "@/lib/api/client";
import { queryKeys } from "@/lib/api/queryKeys";
import type { components } from "@/lib/api/schema";
import { useSessionStore } from "@/lib/stores/session-store";

export type Project = components["schemas"]["ProjectOut"];
/** A project as `GET /api/v1/projects` lists it: with `last_activity_at` (work inside it). */
export type ProjectListItem = components["schemas"]["ProjectListItemOut"];
export type ProjectCreateRequest = components["schemas"]["ProjectCreateIn"];
export type ProjectDuplicate = components["schemas"]["ProjectDuplicateOut"];
export type ProjectUpdateRequest = components["schemas"]["ProjectUpdateIn"];

const PROJECT_PATCH_PATH = "/api/v1/projects/{project_id}";

/**
 * Change a project's settings (`PATCH /api/v1/projects/{project_id}`, changed fields only).
 * Refreshes the project list, which every page reads the project from.
 */
export function useUpdateProject(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: queryKeys.projectActions(sessionVersion),
    mutationFn: (request: ProjectUpdateRequest) =>
      apiPatch<ApiJsonResponse<typeof PROJECT_PATCH_PATH, "patch">>(PROJECT_PATCH_PATH, request, {
        pathParams: { project_id: projectId },
      }),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: queryKeys.projects(sessionVersion) }),
  });
}

export function useProjects() {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  return useQuery({
    queryKey: queryKeys.projects(sessionVersion),
    queryFn: ({ signal }) => apiGet("/api/v1/projects", { signal }),
  });
}

export function useCreateProject() {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: queryKeys.projectActions(sessionVersion),
    mutationFn: ({ request }: { request: ProjectCreateRequest; sessionVersion: number }) =>
      apiPost("/api/v1/projects", request),
    onSettled: (_data, _error, variables) =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: queryKeys.projects(variables.sessionVersion),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.metricsSummary(variables.sessionVersion),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.projectRevisionsPrefix(variables.sessionVersion),
        }),
      ]),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (
      request: ProjectCreateRequest,
      callbacks?: {
        onSuccess?: (project: Project) => void;
        onError?: (error: unknown) => void;
      },
    ) =>
      rawMutate(
        { request, sessionVersion },
        {
          onSuccess: (data) => callbacks?.onSuccess?.(data),
          onError: (error) => callbacks?.onError?.(error),
        },
      ),
    [rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

export function useDuplicateProject() {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: queryKeys.projectActions(sessionVersion),
    mutationFn: ({
      projectId,
      includeContent,
      storyBibleOnly,
      name,
    }: {
      projectId: string;
      includeContent: boolean;
      storyBibleOnly: boolean;
      name?: string;
      sessionVersion: number;
    }) =>
      apiPost(
        "/api/v1/projects/{project_id}/duplicate",
        // Settings only stays body-less (the backend default); content and a new episode (only
        // the Story Bible) are opted into explicitly.
        storyBibleOnly
          ? { include_content: false, story_bible_only: true, name: name?.trim() || null }
          : includeContent
            ? { include_content: true, story_bible_only: false }
            : undefined,
        { pathParams: { project_id: projectId } },
      ),
    onSettled: (_data, _error, variables) =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: queryKeys.projects(variables.sessionVersion),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.metricsSummary(variables.sessionVersion),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.projectRevisionsPrefix(variables.sessionVersion),
        }),
      ]),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (
      projectId: string,
      callbacks?: {
        onSuccess?: (project: ProjectDuplicate) => void;
        onError?: (error: unknown) => void;
      },
      options?: { includeContent?: boolean; storyBibleOnly?: boolean; name?: string },
    ) =>
      rawMutate(
        {
          projectId,
          includeContent: options?.includeContent ?? false,
          storyBibleOnly: options?.storyBibleOnly ?? false,
          name: options?.name,
          sessionVersion,
        },
        {
          onSuccess: (data) => callbacks?.onSuccess?.(data),
          onError: (error) => callbacks?.onError?.(error),
        },
      ),
    [rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}
