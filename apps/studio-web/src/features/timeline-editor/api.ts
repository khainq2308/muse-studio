import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  EXPORT_DOWNLOAD_MAX_BYTES,
  EXPORT_PREVIEW_MAX_BYTES,
} from "@/features/timeline-editor/export-options";
import { QUEUE_POLL_WINDOW_MS, getQueuePollIntervalMs } from "@/entities/task/state";
import { apiGet, apiPost, apiRequest, downloadFile, saveBlobAsFile } from "@/lib/api/client";
import { queryKeys } from "@/lib/api/queryKeys";
import type { components } from "@/lib/api/schema";
import { getCachedAssetMedia } from "@/lib/media/use-asset-media";
import { useSessionStore } from "@/lib/stores/session-store";

export type TimelineSequence = components["schemas"]["TimelineSequenceOut"];
export type TimelineAssembleRequest = components["schemas"]["TimelineAssembleIn"];
export type TimelineAssembleResponse = components["schemas"]["TimelineAssembleOut"];
export type ExportLaunchRequest = components["schemas"]["ExportLaunchIn"];
export type ExportLaunchResponse = components["schemas"]["ExportLaunchOut"];
export type ExportJobStatus = components["schemas"]["ExportJobStatusOut"];
export type ProjectAsset = components["schemas"]["AssetOut"];

/** Largest page of `GET /projects/{id}/assets` (`limit` 1 – 200, newest first). */
export const PROJECT_AUDIO_ASSETS_LIMIT = 200;

/** The project's uploaded audio files, newest first, for the music track picker. */
export function useProjectAudioAssets(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  return useQuery({
    queryKey: queryKeys.projectAssets(sessionVersion, projectId, "audio"),
    queryFn: ({ signal }) =>
      apiGet("/api/v1/projects/{project_id}/assets", {
        signal,
        pathParams: { project_id: projectId },
        query: { asset_type: "audio", limit: PROJECT_AUDIO_ASSETS_LIMIT },
      }),
  });
}

/**
 * Upload one audio file (`POST /api/v1/assets/upload`, multipart, `asset_type=audio`). The server
 * checks magic bytes and probes the stream with FFprobe; the caller has already normalized the
 * MIME type (`normalizeAudioUpload`). The audio list is refreshed afterwards.
 */
export function useUploadAudioAsset(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: queryKeys.timelineActions(sessionVersion, projectId),
    mutationFn: ({
      file,
      projectId: scopeProjectId,
    }: {
      file: File;
      projectId: string;
      sessionVersion: number;
    }) => {
      const formData = new FormData();
      formData.append("project_id", scopeProjectId);
      formData.append("asset_type", "audio");
      formData.append("file", file);
      return apiRequest<ProjectAsset>("/api/v1/assets/upload", { method: "POST", body: formData });
    },
    onSettled: (_data, _error, variables) =>
      queryClient.invalidateQueries({
        queryKey: queryKeys.projectAssets(variables.sessionVersion, variables.projectId, "audio"),
      }),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (
      file: File,
      callbacks?: {
        onSuccess?: (asset: ProjectAsset) => void;
        onError?: (error: unknown) => void;
      },
    ) =>
      rawMutate(
        { file, projectId, sessionVersion },
        {
          onSuccess: (data) => callbacks?.onSuccess?.(data),
          onError: (error) => callbacks?.onError?.(error),
        },
      ),
    [projectId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

export function useProjectTimeline(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  return useQuery({
    queryKey: queryKeys.projectTimeline(sessionVersion, projectId),
    queryFn: ({ signal }) =>
      apiGet("/api/v1/projects/{project_id}/timeline", {
        signal,
        pathParams: { project_id: projectId },
      }),
    retry: false,
  });
}

export function useAssembleTimeline(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: queryKeys.timelineActions(sessionVersion, projectId),
    mutationFn: ({
      request,
      projectId: scopeProjectId,
    }: {
      request: TimelineAssembleRequest;
      projectId: string;
      sessionVersion: number;
    }) =>
      apiPost("/api/v1/projects/{project_id}/timeline/assemble", request, {
        pathParams: { project_id: scopeProjectId },
      }),
    onSuccess: (data, variables) => {
      // The new sequence is the latest one; show it right away (the refetch below confirms it),
      // so a saved clip draft is replaced by the server's result instead of lingering as dirty.
      const latest: TimelineSequence = {
        sequence_id: data.sequence_id,
        name: data.name,
        aspect_ratio: data.aspect_ratio,
        fps: data.fps,
        resolution: data.resolution,
        total_duration_seconds: data.total_duration_seconds,
        warnings: data.warnings,
        manifest: data.manifest,
      };
      queryClient.setQueryData(
        queryKeys.projectTimeline(variables.sessionVersion, variables.projectId),
        latest,
      );
    },
    onSettled: (_data, _error, variables) =>
      queryClient.invalidateQueries({
        queryKey: queryKeys.projectTimeline(variables.sessionVersion, variables.projectId),
      }),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (
      request: TimelineAssembleRequest,
      callbacks?: {
        onSuccess?: (result: TimelineAssembleResponse) => void;
        onError?: (error: unknown) => void;
      },
    ) =>
      rawMutate(
        { request, projectId, sessionVersion },
        {
          onSuccess: (data) => callbacks?.onSuccess?.(data),
          onError: (error) => callbacks?.onError?.(error),
        },
      ),
    [projectId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

export function useLaunchTimelineExport(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: queryKeys.timelineActions(sessionVersion, projectId),
    mutationFn: ({
      request,
      projectId: scopeProjectId,
    }: {
      request: ExportLaunchRequest;
      projectId: string;
      sessionVersion: number;
    }) =>
      apiPost("/api/v1/projects/{project_id}/timeline/exports", request, {
        pathParams: { project_id: scopeProjectId },
      }),
    onSettled: (_data, _error, variables) =>
      queryClient.invalidateQueries({
        queryKey: queryKeys.timelineExports(variables.sessionVersion, variables.projectId),
      }),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (
      request: ExportLaunchRequest,
      callbacks?: {
        onSuccess?: (result: ExportLaunchResponse) => void;
        onError?: (error: unknown) => void;
      },
    ) =>
      rawMutate(
        { request, projectId, sessionVersion },
        {
          onSuccess: (data) => callbacks?.onSuccess?.(data),
          onError: (error) => callbacks?.onError?.(error),
        },
      ),
    [projectId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

/**
 * Cancel a queued or running export. The response is the job as the server now sees it (state
 * "canceled"), so both caches flip at once. On any outcome the status and history are refetched:
 * a 409 `export_already_finished` means the job had already succeeded or failed, and the refetch
 * shows that real final state instead of a cancel that never happened.
 */
export function useCancelExport(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: queryKeys.timelineActions(sessionVersion, projectId),
    mutationFn: ({
      exportId,
      projectId: scopeProjectId,
    }: {
      exportId: string;
      projectId: string;
      sessionVersion: number;
    }) =>
      apiPost("/api/v1/projects/{project_id}/timeline/exports/{export_id}/cancel", undefined, {
        pathParams: { project_id: scopeProjectId, export_id: exportId },
      }),
    onSuccess: (data, variables) => {
      queryClient.setQueryData(
        queryKeys.timelineExport(variables.sessionVersion, variables.projectId, variables.exportId),
        data,
      );
      queryClient.setQueryData<ExportJobStatus[]>(
        queryKeys.timelineExports(variables.sessionVersion, variables.projectId),
        (items) => items?.map((job) => (job.export_id === data.export_id ? data : job)),
      );
    },
    onSettled: (_data, _error, variables) =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: queryKeys.timelineExport(
            variables.sessionVersion,
            variables.projectId,
            variables.exportId,
          ),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.timelineExports(variables.sessionVersion, variables.projectId),
        }),
      ]),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (
      exportId: string,
      callbacks?: {
        onSuccess?: (result: ExportJobStatus) => void;
        onError?: (error: unknown) => void;
      },
    ) =>
      rawMutate(
        { exportId, projectId, sessionVersion },
        {
          onSuccess: (data) => callbacks?.onSuccess?.(data),
          onError: (error) => callbacks?.onError?.(error),
        },
      ),
    [projectId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

/** First (fastest) step of the export polling backoff: 2s, then 5s, then 10s. */
export const EXPORT_STATUS_POLL_INTERVAL_MS = 2_000;
/** After this long without a terminal state, automatic refreshing stops until the user asks. */
export const EXPORT_POLL_WINDOW_MS = QUEUE_POLL_WINDOW_MS;

function isExportInFlight(state: string | undefined): boolean {
  return state === "queued" || state === "running";
}

/**
 * Bounded polling window for one export resource (FRONTEND_ARCHITECTURE section 5.1): the
 * backoff steps and the 30-minute ceiling reuse the queue policy in `entities/task/state.ts`.
 * The window restarts when `resetKey` changes (a new launch) or when the user refreshes.
 * It also restarts when `activityKey` (the ids of the jobs in flight) gains a job that was not in
 * flight before: a launch after a long idle period must not inherit the idle time, and a new
 * launch while an old job is still shown in flight gets its own window.
 * `stopped` turns true when the ceiling is hit while the job is still in flight.
 */
function useExportPollWindow(resetKey: string, inFlight: boolean, activityKey = "") {
  const startRef = useRef(Date.now());
  const [stopped, setStopped] = useState(false);
  const [epoch, setEpoch] = useState(0);

  useEffect(() => {
    startRef.current = Date.now();
    setStopped(false);
  }, [resetKey]);

  useEffect(() => {
    if (!inFlight || stopped) return;
    // A single timeout (not an interval) only flips the "stopped" notice; polling itself is
    // driven by TanStack Query's refetchInterval below.
    const remaining = Math.max(0, EXPORT_POLL_WINDOW_MS - (Date.now() - startRef.current));
    const timer = setTimeout(() => setStopped(true), remaining);
    return () => clearTimeout(timer);
  }, [inFlight, stopped, resetKey, epoch]);

  const intervalMs = useCallback(
    (): number | false => getQueuePollIntervalMs(Date.now() - startRef.current),
    [],
  );
  const restart = useCallback(() => {
    startRef.current = Date.now();
    setStopped(false);
    setEpoch((value) => value + 1);
  }, []);

  const seenActivity = useRef(new Set<string>());
  useEffect(() => {
    const current = new Set(activityKey ? activityKey.split(",") : []);
    const hasNewJob = [...current].some((id) => !seenActivity.current.has(id));
    seenActivity.current = current;
    // The epoch bump re-renders, so the query re-reads its refetch interval with the new start.
    if (hasNewJob) restart();
  }, [activityKey, restart]);
  return { intervalMs, restart, stopped: stopped && inFlight };
}

export function useProjectTimelineExports(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const [inFlight, setInFlight] = useState(false);
  const [activityKey, setActivityKey] = useState("");
  const pollWindow = useExportPollWindow(`${sessionVersion}:${projectId}`, inFlight, activityKey);
  const query = useQuery({
    queryKey: queryKeys.timelineExports(sessionVersion, projectId),
    queryFn: ({ signal }) =>
      apiGet("/api/v1/projects/{project_id}/timeline/exports", {
        signal,
        pathParams: { project_id: projectId },
      }),
    refetchInterval: (current) => {
      if (current.state.status === "error") return false;
      const items = current.state.data ?? [];
      return items.some((job) => isExportInFlight(job.state)) ? pollWindow.intervalMs() : false;
    },
    refetchIntervalInBackground: false,
  });
  const inFlightIds = (query.data ?? [])
    .filter((job) => isExportInFlight(job.state))
    .map((job) => job.export_id)
    .sort()
    .join(",");
  const anyInFlight = inFlightIds !== "";
  useEffect(() => {
    setInFlight(anyInFlight);
    setActivityKey(inFlightIds);
  }, [anyInFlight, inFlightIds]);
  const { refetch } = query;
  const { restart } = pollWindow;
  const refresh = useCallback(() => {
    restart();
    return refetch();
  }, [refetch, restart]);
  return { ...query, pollingStopped: pollWindow.stopped, refresh };
}

export function useTimelineExportStatus(projectId: string, exportId: string | null) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const [inFlight, setInFlight] = useState(false);
  const pollWindow = useExportPollWindow(
    `${sessionVersion}:${projectId}:${exportId ?? ""}`,
    inFlight,
  );
  const query = useQuery({
    queryKey: queryKeys.timelineExport(sessionVersion, projectId, exportId ?? ""),
    queryFn: ({ signal }) =>
      apiGet("/api/v1/projects/{project_id}/timeline/exports/{export_id}", {
        signal,
        pathParams: { project_id: projectId, export_id: exportId! },
      }),
    enabled: Boolean(exportId),
    refetchInterval: (current) => {
      // A failed refetch keeps the last (possibly "running") data; stop polling instead of
      // retrying forever. The page surfaces the error and the user can retry.
      if (current.state.status === "error") return false;
      return isExportInFlight(current.state.data?.state) ? pollWindow.intervalMs() : false;
    },
    refetchIntervalInBackground: false,
  });
  const active = isExportInFlight(query.data?.state);
  useEffect(() => setInFlight(active), [active]);
  const { refetch } = query;
  const { restart } = pollWindow;
  const refresh = useCallback(() => {
    restart();
    return refetch();
  }, [refetch, restart]);
  return { ...query, pollingStopped: pollWindow.stopped, refresh };
}

export interface ExportDownloadProgress {
  loaded: number;
  /** Bytes expected, or null when the server did not announce a Content-Length. */
  total: number | null;
}

/**
 * Download a rendered export. When the same asset is already loaded in the Deliver preview its
 * Blob is saved as is (no second copy and no second request); otherwise the file streams with
 * progress, an upper bound and a cancel handle. Large MP4 files are held in memory by the
 * Blob-based download, hence the bound.
 */
export function useDownloadExportedAsset(projectId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const [progress, setProgress] = useState<ExportDownloadProgress | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const mutation = useMutation({
    mutationKey: queryKeys.timelineActions(sessionVersion, projectId),
    mutationFn: async ({ assetId, filename }: { assetId: string; filename: string }) => {
      const cached = getCachedAssetMedia(
        queryClient,
        sessionVersion,
        assetId,
        EXPORT_PREVIEW_MAX_BYTES,
      );
      if (cached) {
        saveBlobAsFile(cached, filename);
        return;
      }
      const controller = new AbortController();
      controllerRef.current = controller;
      setProgress({ loaded: 0, total: null });
      try {
        await downloadFile("/api/v1/assets/{asset_id}/download", filename, {
          pathParams: { asset_id: assetId },
          signal: controller.signal,
          maxBytes: EXPORT_DOWNLOAD_MAX_BYTES,
          onProgress: (loaded, total) => setProgress({ loaded, total }),
        });
      } finally {
        controllerRef.current = null;
        setProgress(null);
      }
    },
  });
  const cancel = useCallback(() => controllerRef.current?.abort(), []);
  // Leaving the page abandons a running download instead of finishing it in the background.
  useEffect(() => () => controllerRef.current?.abort(), []);
  return { ...mutation, progress, cancel };
}
