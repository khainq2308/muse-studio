import type { components } from "@/lib/api/schema";

type StoryBibleEntity = components["schemas"]["StoryBibleEntryOut"];
type ReferenceImageJob = components["schemas"]["ReferenceImageJobOut"];

interface StoredCamera {
  id?: unknown;
  label?: unknown;
  facing?: unknown;
  x?: unknown;
  y?: unknown;
  view_asset_id?: unknown;
  view_approved?: unknown;
}

/** A camera of a location's set as the Story Bible entry stores it (`services/set_design.py`). */
export interface LocationCamera {
  id: string;
  label: string;
  /** Compass side it looks toward (north, north_east, …). */
  facing: string;
  /** Position on the floor plan, 0–1 from the west and the north edge; null when placed in words. */
  x: number | null;
  y: number | null;
  viewAssetId: string | null;
  viewApproved: boolean;
}

export interface LocationSet {
  floorPlanAssetId: string | null;
  cameras: LocationCamera[];
}

const num = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/** The set design of a location entry, read without a request; empty when it has none. */
export function locationSet(entry: StoryBibleEntity | undefined): LocationSet {
  if (!entry || entry.entry_type !== "location") return { floorPlanAssetId: null, cameras: [] };
  const set = (entry.mutable_attributes as Record<string, unknown> | null)?.set as
    { floor_plan_asset_id?: unknown } | undefined;
  return {
    floorPlanAssetId: typeof set?.floor_plan_asset_id === "string" ? set.floor_plan_asset_id : null,
    cameras: storedCameras(entry)
      .filter((c): c is StoredCamera & { id: string } => typeof c.id === "string")
      .map((c) => ({
        id: c.id,
        label: String(c.label ?? ""),
        facing: String(c.facing ?? "north"),
        x: num(c.x),
        y: num(c.y),
        viewAssetId: typeof c.view_asset_id === "string" ? c.view_asset_id : null,
        viewApproved: c.view_approved === true,
      })),
  };
}

/** The set camera a shot is taken from (`shot_state.set_camera`), if it still exists. */
export function shotCamera(
  shot: { shot_state?: unknown },
  set: LocationSet,
): LocationCamera | undefined {
  const state = shot.shot_state as { set_camera?: unknown } | null | undefined;
  const id = typeof state?.set_camera === "string" ? state.set_camera : undefined;
  return id ? set.cameras.find((c) => c.id === id) : undefined;
}

function storedCameras(entry: StoryBibleEntity): StoredCamera[] {
  const set = (entry.mutable_attributes as Record<string, unknown> | null)?.set as
    { cameras?: unknown } | undefined;
  return Array.isArray(set?.cameras)
    ? (set.cameras as unknown[]).filter(
        (c): c is StoredCamera => typeof c === "object" && c !== null,
      )
    : [];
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
