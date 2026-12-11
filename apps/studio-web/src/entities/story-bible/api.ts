import { useQuery } from "@tanstack/react-query";
import { apiGet } from "@/lib/api/client";
import { queryKeys } from "@/lib/api/queryKeys";
import type { components } from "@/lib/api/schema";
import { useSessionStore } from "@/lib/stores/session-store";

export type StoryBibleEntity = components["schemas"]["StoryBibleEntryOut"];

/** Story Bible entries for one project (`GET /api/v1/projects/{project_id}/story-bible`). */
export function useStoryBible(projectId: string, options: { enabled?: boolean } = {}) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  return useQuery({
    enabled: options.enabled ?? true,
    queryKey: queryKeys.storyBible(sessionVersion, projectId),
    queryFn: ({ signal }) =>
      apiGet("/api/v1/projects/{project_id}/story-bible", {
        signal,
        pathParams: { project_id: projectId },
      }),
  });
}
