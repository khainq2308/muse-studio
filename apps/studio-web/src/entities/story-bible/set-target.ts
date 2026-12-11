import type { components } from "@/lib/api/schema";

type StoryBibleEntity = components["schemas"]["StoryBibleEntryOut"];
type ReferenceImageJob = components["schemas"]["ReferenceImageJobOut"];

interface StoredCamera {
  id?: unknown;
  label?: unknown;
}

function storedCameras(entry: StoryBibleEntity): StoredCamera[] {
  const set = (entry.mutable_attributes as Record<string, unknown> | null)?.set as
    { cameras?: unknown } | undefined;
  return Array.isArray(set?.cameras) ? (set.cameras as StoredCamera[]) : [];
}

/**
 * Where a set image job belongs, read from the Story Bible: the location (its code) and, for a
 * view, the camera (its id and label). A floor plan targets the location entry id, a view its
 * camera id (`services/set_design.py`). Undefined for other jobs or a target that is gone.
 */
export function setJobTarget(
  job: Pick<ReferenceImageJob, "target_kind" | "target_id">,
  entries: readonly StoryBibleEntity[],
): { entry: StoryBibleEntity; cameraId?: string; cameraLabel?: string } | undefined {
  if (job.target_kind === "set_plan") {
    const entry = entries.find((e) => e.id === job.target_id);
    return entry ? { entry } : undefined;
  }
  if (job.target_kind === "set_view") {
    for (const entry of entries) {
      const camera = storedCameras(entry).find((c) => c.id === job.target_id);
      if (camera)
        return { entry, cameraId: job.target_id, cameraLabel: String(camera.label ?? "") };
    }
  }
  return undefined;
}

export function isSetImageJob(job: Pick<ReferenceImageJob, "target_kind">): boolean {
  return job.target_kind === "set_plan" || job.target_kind === "set_view";
}
