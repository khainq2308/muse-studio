import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import { useReferenceImageJobList } from "@/entities/reference-image/api";
import {
  isReferenceImageJobFinished,
  type ReferenceImageJob,
} from "@/entities/reference-image/state";
import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from "@/lib/api/client";
import { queryKeys } from "@/lib/api/queryKeys";
import type { components } from "@/lib/api/schema";
import { useSessionStore } from "@/lib/stores/session-store";
import type {
  SetCameraIn,
  SetCameraOut,
  SetCameraUpdateIn,
  SetDesignOut,
  SetWallsIn,
} from "@/features/set-design/set-utils";

type ImageGenerateIn = components["schemas"]["ReferenceImageGenerateIn"];

const SET_PATH = "/api/v1/projects/{project_id}/locations/{code_name}/set";

function useInvalidateSet(projectId: string, codeName: string) {
  const queryClient = useQueryClient();
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  return () => {
    void queryClient.invalidateQueries({
      queryKey: queryKeys.setDesign(sessionVersion, projectId, codeName),
    });
    // The Story Bible entry carries the set (navigator readiness) and every shot recompiles
    // (camera lint, setting line).
    void queryClient.invalidateQueries({
      queryKey: queryKeys.storyBible(sessionVersion, projectId),
    });
    void queryClient.invalidateQueries({
      queryKey: queryKeys.projectShots(sessionVersion, projectId),
    });
  };
}

/** The set design of a location (`GET …/locations/{code_name}/set`); empty when nothing is set. */
export function useSetDesign(projectId: string, codeName: string | undefined) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  return useQuery({
    queryKey: queryKeys.setDesign(sessionVersion, projectId, codeName ?? ""),
    queryFn: ({ signal }) =>
      apiGet("/api/v1/projects/{project_id}/locations/{code_name}/set", {
        signal,
        pathParams: { project_id: projectId, code_name: codeName! },
      }),
    enabled: Boolean(codeName),
  });
}

/** Replace the wall-by-wall layout (`PUT …/set/walls`); a changed layout unapproves every view. */
export function useSaveSetWalls(projectId: string, codeName: string) {
  const queryClient = useQueryClient();
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const invalidate = useInvalidateSet(projectId, codeName);
  return useMutation({
    mutationFn: (body: SetWallsIn) =>
      apiPut<SetDesignOut>(`${SET_PATH}/walls`, body, {
        pathParams: { project_id: projectId, code_name: codeName },
      }),
    onSuccess: (data) => {
      queryClient.setQueryData(queryKeys.setDesign(sessionVersion, projectId, codeName), data);
      invalidate();
    },
  });
}

/** Place a camera (`POST …/set/cameras`, 201); without a label it is the next free C1, C2, … */
export function useAddSetCamera(projectId: string, codeName: string) {
  const queryClient = useQueryClient();
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const invalidate = useInvalidateSet(projectId, codeName);
  return useMutation({
    mutationFn: (body: SetCameraIn) =>
      apiPost("/api/v1/projects/{project_id}/locations/{code_name}/set/cameras", body, {
        pathParams: { project_id: projectId, code_name: codeName },
      }),
    onSuccess: (created) => {
      // In the cache at once, so the new camera can be selected before the set is read again.
      queryClient.setQueryData<SetDesignOut>(
        queryKeys.setDesign(sessionVersion, projectId, codeName),
        (previous) =>
          previous && !previous.cameras.some((c) => c.id === created.id)
            ? { ...previous, cameras: [...previous.cameras, created] }
            : previous,
      );
      invalidate();
    },
  });
}

/** Move, turn or rename a camera, or approve its view (`PATCH …/set/cameras/{camera_id}`). */
export function useUpdateSetCamera(projectId: string, codeName: string) {
  const queryClient = useQueryClient();
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const invalidate = useInvalidateSet(projectId, codeName);
  const key = queryKeys.setDesign(sessionVersion, projectId, codeName);
  const mutationKey = ["set-camera-update", sessionVersion, projectId, codeName] as const;
  return useMutation({
    mutationKey,
    // One camera write at a time: each one locks the entry and recompiles the project's shots,
    // and a later optimistic change must not be overtaken by an earlier response.
    scope: { id: `set-camera-${projectId}-${codeName}` },
    mutationFn: ({ cameraId, body }: { cameraId: string; body: SetCameraUpdateIn }) =>
      apiPatch<SetCameraOut>(`${SET_PATH}/cameras/{camera_id}`, body, {
        pathParams: { project_id: projectId, code_name: codeName, camera_id: cameraId },
      }),
    // A dragged camera stays where it was dropped while the request runs.
    onMutate: async ({ cameraId, body }) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<SetDesignOut>(key);
      if (previous) {
        queryClient.setQueryData<SetDesignOut>(key, {
          ...previous,
          cameras: previous.cameras.map((camera) =>
            camera.id === cameraId
              ? ({ ...camera, ...withoutNulls(body) } as SetCameraOut)
              : camera,
          ),
        });
      }
      return { previous };
    },
    onError: (_error, _vars, context) => {
      if (context?.previous) queryClient.setQueryData(key, context.previous);
    },
    // Read the set again only after the last queued write, so the plan does not jump back.
    onSettled: () => {
      if (queryClient.isMutating({ mutationKey }) <= 1) invalidate();
    },
  });
}

function withoutNulls(body: SetCameraUpdateIn): Partial<SetCameraOut> {
  return Object.fromEntries(
    Object.entries(body).filter(([, value]) => value !== null && value !== undefined),
  ) as Partial<SetCameraOut>;
}

/** Remove a camera (`DELETE …/set/cameras/{camera_id}`, 204); its shots lose it. */
export function useDeleteSetCamera(projectId: string, codeName: string) {
  const invalidate = useInvalidateSet(projectId, codeName);
  return useMutation({
    mutationFn: (cameraId: string) =>
      apiDelete<null>(`${SET_PATH}/cameras/{camera_id}`, {
        pathParams: { project_id: projectId, code_name: codeName, camera_id: cameraId },
      }),
    onSuccess: invalidate,
  });
}

function useInvalidateJobs(projectId: string) {
  const queryClient = useQueryClient();
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const key = queryKeys.referenceImageJobs(sessionVersion, projectId, "all");
  // The new job goes to the top of the list at once (the generate control closes on it and a
  // second confirm cannot start another), then the list is read again; it polls while a job is
  // unfinished.
  return (job: ReferenceImageJob) => {
    queryClient.setQueryData<{ items?: ReferenceImageJob[] }>(key, (previous) =>
      previous && !(previous.items ?? []).some((item) => item.id === job.id)
        ? { ...previous, items: [job, ...(previous.items ?? [])] }
        : previous,
    );
    void queryClient.invalidateQueries({ queryKey: key });
  };
}

/** Render the floor plan (`POST …/set/floor-plan`, 202). Spends one image generation. */
export function useStartSetFloorPlan(projectId: string, codeName: string) {
  const invalidateJobs = useInvalidateJobs(projectId);
  return useMutation({
    mutationFn: (body: ImageGenerateIn) =>
      apiPost("/api/v1/projects/{project_id}/locations/{code_name}/set/floor-plan", body, {
        pathParams: { project_id: projectId, code_name: codeName },
      }),
    onSuccess: invalidateJobs,
  });
}

/** Render a camera's view (`POST …/set/cameras/{camera_id}/view`, 202). Spends one image generation. */
export function useStartSetCameraView(projectId: string, codeName: string) {
  const invalidateJobs = useInvalidateJobs(projectId);
  return useMutation({
    mutationFn: ({ cameraId, body }: { cameraId: string; body: ImageGenerateIn }) =>
      apiPost(
        "/api/v1/projects/{project_id}/locations/{code_name}/set/cameras/{camera_id}/view",
        body,
        { pathParams: { project_id: projectId, code_name: codeName, camera_id: cameraId } },
      ),
    onSuccess: invalidateJobs,
  });
}

/**
 * The image jobs of one location's set, newest first: its floor plan (target = entry id) and the
 * views of its cameras (target = camera id). When one of them finishes, the set is read again.
 */
export function useSetImageJobs(
  projectId: string,
  codeName: string,
  entryId: string | undefined,
  cameraIds: readonly string[],
) {
  const list = useReferenceImageJobList(projectId);
  const invalidate = useInvalidateSet(projectId, codeName);
  const cameraKey = cameraIds.join(",");
  const jobs = useMemo<ReferenceImageJob[]>(() => {
    const cameras = new Set(cameraKey ? cameraKey.split(",") : []);
    return (list.data?.items ?? []).filter(
      (job) =>
        (job.target_kind === "set_plan" && job.target_id === entryId) ||
        (job.target_kind === "set_view" && cameras.has(job.target_id)),
    );
  }, [cameraKey, entryId, list.data]);
  const seenFinished = useRef<Set<string> | null>(null);
  const invalidateRef = useRef(invalidate);
  useEffect(() => {
    invalidateRef.current = invalidate;
  });
  const loaded = list.data !== undefined;
  useEffect(() => {
    // Before the list has loaded, nothing is known to have finished just now.
    if (!loaded) return;
    const finished = new Set(jobs.filter(isReferenceImageJobFinished).map((job) => job.id));
    const before = seenFinished.current;
    seenFinished.current = finished;
    if (before === null) return;
    if ([...finished].some((id) => !before.has(id))) invalidateRef.current();
  }, [jobs, loaded]);
  const planJob = jobs.find((job) => job.target_kind === "set_plan");
  const viewJobs = useMemo(() => {
    const latest = new Map<string, ReferenceImageJob>();
    for (const job of jobs) {
      if (job.target_kind === "set_view" && !latest.has(job.target_id))
        latest.set(job.target_id, job);
    }
    return latest;
  }, [jobs]);
  return { planJob, viewJobs, isError: list.isError };
}
