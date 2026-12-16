import { useMemo } from "react";
import { useProjectShots } from "@/entities/shot/api";
import { useStoryBible } from "@/entities/story-bible/api";
import { stageProgress, type StageProgress } from "@/entities/story-bible/needs";

/** Progress of the open project's stages, once its shots and Story Bible are loaded. */
export function useStageProgress(projectId: string): StageProgress | undefined {
  const shots = useProjectShots(projectId);
  const bible = useStoryBible(projectId);
  return useMemo(
    () =>
      Array.isArray(shots.data) && Array.isArray(bible.data)
        ? stageProgress(shots.data, bible.data)
        : undefined,
    [shots.data, bible.data],
  );
}
