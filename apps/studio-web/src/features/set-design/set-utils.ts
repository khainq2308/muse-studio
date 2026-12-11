import type { components } from "@/lib/api/schema";

export type SetDesignOut = components["schemas"]["SetDesignOut"];
export type SetCameraOut = components["schemas"]["SetCameraOut"];
export type SetCameraIn = components["schemas"]["SetCameraIn"];
export type SetCameraUpdateIn = components["schemas"]["SetCameraUpdateIn"];
export type SetWallsIn = components["schemas"]["SetWallsIn"];
export type Facing = SetCameraOut["facing"];
export type CameraHeight = SetCameraOut["height"];
export type CameraLens = SetCameraOut["lens"];
type StoryBibleEntry = components["schemas"]["StoryBibleEntryOut"];

/**
 * The eight sides of a room in compass order (north = 0°, clockwise), as the backend names them
 * (`services/set_design.py` SIDES). Walls are the four cardinal sides, corners the four others.
 */
export const SIDES = [
  "north",
  "north_east",
  "east",
  "south_east",
  "south",
  "south_west",
  "west",
  "north_west",
] as const satisfies readonly Facing[];

export const HEIGHTS = ["eye_level", "high", "low"] as const satisfies readonly CameraHeight[];
export const LENSES = ["wide", "normal", "tele"] as const satisfies readonly CameraLens[];

export function isCorner(side: Facing): boolean {
  return side.includes("_");
}

/** Bearing of a side in degrees, north = 0, clockwise (east = 90). */
export function bearing(side: Facing): number {
  return SIDES.indexOf(side) * 45;
}

/** The side a bearing points to, snapped to the nearest 45°. */
export function sideOf(degrees: number): Facing {
  const index = Math.round((((degrees % 360) + 360) % 360) / 45) % 8;
  return SIDES[index];
}

/** Turn a facing by `steps` × 45° (positive = clockwise). */
export function turn(side: Facing, steps: number): Facing {
  return sideOf(bearing(side) + steps * 45);
}

/**
 * The facing of a camera placed at plan position (x, y) (0–1, north at the top): toward the middle
 * of the room, so a camera dropped by a wall looks into the room.
 */
export function facingTowardCentre(x: number, y: number): Facing {
  const dx = 0.5 - x;
  const dy = 0.5 - y;
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return "north";
  // Screen y grows southward; compass bearing is measured clockwise from north.
  const degrees = (Math.atan2(dx, -dy) * 180) / Math.PI;
  return sideOf(degrees);
}

export function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** Plan coordinates rounded to what the backend stores meaningfully (three decimals). */
export function roundPlan(value: number): number {
  return Math.round(clamp01(value) * 1000) / 1000;
}

/** A camera's view state, the way the filmstrip and the navigator show it. */
export type ViewState = "approved" | "pending" | "missing";

export function viewState(
  camera: Pick<SetCameraOut, "view_asset_id" | "view_approved">,
): ViewState {
  if (!camera.view_asset_id) return "missing";
  return camera.view_approved ? "approved" : "pending";
}

/** How far a location's set design has come, read from the Story Bible entry itself. */
export interface SetReadiness {
  walls: number;
  hasPlan: boolean;
  cameras: number;
  approvedViews: number;
}

interface StoredSet {
  walls?: Record<string, unknown>;
  floor_plan_asset_id?: unknown;
  cameras?: Array<{ view_asset_id?: unknown; view_approved?: unknown }>;
}

/**
 * The set of a location as the Story Bible lists it (`mutable_attributes.set`), without a request
 * per location. The set page reads the full design from `GET …/set`.
 */
export function setReadiness(entry: Pick<StoryBibleEntry, "mutable_attributes">): SetReadiness {
  const raw = (entry.mutable_attributes as Record<string, unknown> | null | undefined)?.set;
  const set = raw && typeof raw === "object" ? (raw as StoredSet) : {};
  const walls = Object.values(set.walls ?? {}).filter(
    (text) => typeof text === "string" && text.trim().length > 0,
  ).length;
  const cameras = Array.isArray(set.cameras) ? set.cameras : [];
  return {
    walls,
    hasPlan: typeof set.floor_plan_asset_id === "string" && set.floor_plan_asset_id.length > 0,
    cameras: cameras.length,
    approvedViews: cameras.filter(
      (c) => typeof c.view_asset_id === "string" && c.view_approved === true,
    ).length,
  };
}

/** The next step a location needs, in order: walls, plan, cameras, views. */
export type SetNextStep = "walls" | "plan" | "cameras" | "views" | "ready";

export function nextSetStep(readiness: SetReadiness): SetNextStep {
  if (readiness.walls === 0) return "walls";
  if (!readiness.hasPlan) return "plan";
  if (readiness.cameras === 0) return "cameras";
  if (readiness.approvedViews < readiness.cameras) return "views";
  return "ready";
}

/** Walls as the editor holds them: every side, empty when the set has nothing there. */
export function wallsDraft(walls: Record<string, string> | undefined): Record<Facing, string> {
  return Object.fromEntries(SIDES.map((side) => [side, walls?.[side] ?? ""])) as Record<
    Facing,
    string
  >;
}

/** The PUT body: only the sides with text (an empty side is cleared). */
export function wallsRequest(draft: Record<Facing, string>): SetWallsIn {
  return {
    walls: Object.fromEntries(
      SIDES.map((side) => [side, draft[side].trim()]).filter(([, text]) => text.length > 0),
    ),
  };
}

/** Whitespace as the backend stores it (`" ".join(text.split())`). */
function normalized(text: string): string {
  return text.split(/\s+/).filter(Boolean).join(" ");
}

export function wallsEqual(a: Record<Facing, string>, b: Record<Facing, string>): boolean {
  return SIDES.every((side) => normalized(a[side]) === normalized(b[side]));
}
