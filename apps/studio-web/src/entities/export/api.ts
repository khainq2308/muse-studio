import { useQuery } from "@tanstack/react-query";
import { apiGet } from "@/lib/api/client";
import { queryKeys } from "@/lib/api/queryKeys";
import type { components } from "@/lib/api/schema";
import { useSessionStore } from "@/lib/stores/session-store";

export type ExportJob = components["schemas"]["ExportJobStatusOut"];

/**
 * Export history of a project (`GET /api/v1/projects/{project_id}/timeline/exports`, the 20
 * newest jobs), read without polling. It shares its cache entry with the Deliver stage, which
 * polls it while a job is queued or running, so the workspace overview needs no second request
 * once the operator has been there. `enabled` lets a caller pay for the request only when the
 * answer matters (the backend has no per-project summary endpoint).
 */
export function useProjectExportHistory(projectId: string, enabled: boolean) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  return useQuery({
    queryKey: queryKeys.timelineExports(sessionVersion, projectId),
    queryFn: ({ signal }) =>
      apiGet("/api/v1/projects/{project_id}/timeline/exports", {
        signal,
        pathParams: { project_id: projectId },
      }),
    enabled,
    retry: false,
  });
}
