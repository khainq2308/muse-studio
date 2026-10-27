import { isShotBlocked } from "@/entities/shot/status";
import {
  groupShotsByScene,
  shotLintBlockers,
  shotLintWarnings,
  type ProjectShot,
  type ShotSceneGroup,
} from "@/features/shot-board/state";
import i18n from "@/lib/i18n";
import { formatSeconds as formatSecondsShared } from "@/lib/i18n/formatters";

/** Placeholder for a value the API did not provide; never replaced by an invented default. */
export const MISSING = "—";

/** Locale-aware seconds ("1,5 s" / "1.5 s"); the missing-value dash for a non-finite value. */
export function formatSeconds(value: number): string {
  return formatSecondsShared(value) || MISSING;
}

/** `HH:MM:SS:FF` at the project frame rate, as editors show it (24 fps when unknown). */
export function formatTimecode(seconds: number, fps: number | undefined): string {
  const rate = fps && fps > 0 ? Math.round(fps) : 24;
  const total = Math.max(0, Math.round((Number.isFinite(seconds) ? seconds : 0) * rate));
  const frames = total % rate;
  const wholeSeconds = Math.floor(total / rate);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(Math.floor(wholeSeconds / 3600))}:${pad(Math.floor(wholeSeconds / 60) % 60)}:${pad(
    wholeSeconds % 60,
  )}:${pad(frames)}`;
}

/** A non-empty trimmed string, or the missing-value dash. */
export function textOrMissing(value: string | null | undefined): string {
  return value && value.trim() ? value : MISSING;
}

export { isShotBlocked };

/** Rail filters, each derived from a real `ProjectShotOut` field. */
export const SHOT_FILTERS = ["all", "needs_take", "blocked", "approved"] as const;
export type ShotFilter = (typeof SHOT_FILTERS)[number];

/** Short label of a rail filter. */
export function shotFilterLabel(filter: ShotFilter): string {
  return i18n.t(`shot-board:filters.labels.${filter}`);
}

/** What a rail filter keeps, shown as its tooltip. */
export function shotFilterDescription(filter: ShotFilter): string {
  return i18n.t(`shot-board:filters.descriptions.${filter}`);
}

export function shotMatchesFilter(shot: ProjectShot, filter: ShotFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "needs_take":
      return shot.selected_take_id === null;
    case "blocked":
      return isShotBlocked(shot);
    case "approved":
      return shot.approval_state === "approved";
  }
}

export function shotFilterCounts(shots: readonly ProjectShot[]): Record<ShotFilter, number> {
  const counts = { all: 0, needs_take: 0, blocked: 0, approved: 0 } satisfies Record<
    ShotFilter,
    number
  >;
  for (const shot of shots) {
    for (const filter of SHOT_FILTERS) {
      if (shotMatchesFilter(shot, filter)) counts[filter] += 1;
    }
  }
  return counts;
}

/** Scene groups (scene order, then sequence order) keeping only shots that match the filter. */
export function filterSceneGroups(
  shots: readonly ProjectShot[],
  filter: ShotFilter,
): ShotSceneGroup[] {
  return groupShotsByScene(shots)
    .map((group) => ({
      sceneId: group.sceneId,
      shots: group.shots.filter((shot) => shotMatchesFilter(shot, filter)),
    }))
    .filter((group) => group.shots.length > 0);
}

/** Shots in navigator order: scenes in order of their first shot, then sequence index. */
export function orderedShots(shots: readonly ProjectShot[]): ProjectShot[] {
  return groupShotsByScene(shots).flatMap((group) => group.shots);
}

/**
 * The shot named by the URL, or the first shot in navigator order when the URL names none
 * (or names a shot that is not in this project).
 */
export function resolveSelectedShot(
  shots: readonly ProjectShot[],
  shotId: string | undefined,
): ProjectShot | undefined {
  const ordered = orderedShots(shots);
  return (shotId ? ordered.find((shot) => shot.id === shotId) : undefined) ?? ordered[0];
}

export interface ShotLintSummary {
  level: "blocker" | "warning" | "clear";
  label: string;
  tone: string;
}

/** One-line Prompt Linter status: blockers win over warnings. */
export function shotLintSummary(shot: Pick<ProjectShot, "lint_report">): ShotLintSummary {
  const blockers = shotLintBlockers(shot.lint_report).length;
  if (blockers > 0) {
    return {
      level: "blocker",
      label: i18n.t("shot-board:lint.blockerCount", { count: blockers }),
      tone: "border border-destructive/30 bg-destructive/10 text-destructive",
    };
  }
  const warnings = shotLintWarnings(shot.lint_report).length;
  if (warnings > 0) {
    return {
      level: "warning",
      label: i18n.t("shot-board:lint.warningCount", { count: warnings }),
      tone: "border border-warning/30 bg-warning/10 text-warning",
    };
  }
  return {
    level: "clear",
    label: i18n.t("shot-board:lint.clear"),
    tone: "border border-success/30 bg-success/10 text-success",
  };
}

/** Gap between scenes (gap-x-10) and the connector between two cards (w-6 + mx-2), in px. */
const SCENE_GAP_PX = 40;
const CONNECTOR_PX = 40;
/** Cards grow up to this factor of their base width to fill the row. */
const MAX_GROWTH = 1.5;

/**
 * Card width that fills the row: as many scenes of the usual size as fit at the base width,
 * then the cards widened to use the rest (up to MAX_GROWTH). Null until the width is known.
 */
export function fittedCardWidth(
  containerPx: number,
  basePx: number,
  shotsPerScene: number,
): number | null {
  if (containerPx <= 0 || basePx <= 0) return null;
  const n = Math.max(1, shotsPerScene);
  const sceneAt = (card: number) => n * card + (n - 1) * CONNECTOR_PX;
  const scenes = Math.max(
    1,
    Math.floor((containerPx + SCENE_GAP_PX) / (sceneAt(basePx) + SCENE_GAP_PX)),
  );
  const free = containerPx - (scenes - 1) * SCENE_GAP_PX - scenes * (n - 1) * CONNECTOR_PX;
  const card = Math.floor(free / (scenes * n));
  return Math.max(Math.min(card, Math.round(basePx * MAX_GROWTH)), Math.min(basePx, containerPx));
}
