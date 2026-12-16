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
/** Cards grow up to this factor of their base width to fill the rows. */
const MAX_GROWTH = 2;
/** Fills within this much of the best count as equal; the larger card then wins. */
const FILL_TOLERANCE = 0.01;

/**
 * Average empty share of the rows when scenes of these sizes wrap at this card width, as the
 * storyboard's flex rows lay them out. The last row is left out (it is naturally partial) unless
 * it is the only one. A scene wider than the row wraps its own cards.
 */
function emptyShare(containerPx: number, cardPx: number, sceneSizes: readonly number[]): number {
  const rows: number[] = [];
  let row = 0;
  for (const size of sceneSizes) {
    const n = Math.max(1, size);
    const width = n * cardPx + (n - 1) * CONNECTOR_PX;
    if (width > containerPx) {
      if (row > 0) rows.push(row);
      const perRow = Math.max(
        1,
        Math.floor((containerPx + CONNECTOR_PX) / (cardPx + CONNECTOR_PX)),
      );
      rows.push(perRow * cardPx + (perRow - 1) * CONNECTOR_PX);
      row = 0;
    } else if (row === 0) {
      row = width;
    } else if (row + SCENE_GAP_PX + width <= containerPx) {
      row += SCENE_GAP_PX + width;
    } else {
      rows.push(row);
      row = width;
    }
  }
  if (row > 0) rows.push(row);
  const counted = rows.length > 1 ? rows.slice(0, -1) : rows;
  return (
    counted.reduce((sum, used) => sum + (containerPx - used) / containerPx, 0) / counted.length
  );
}

/**
 * Card width that fills the storyboard rows best for the scenes actually shown: every width from
 * the base up to MAX_GROWTH times it is laid out like the flex rows, and the one leaving the
 * least empty space wins (the larger on a tie). Scripts mix scene lengths (two- and three-shot
 * scenes), so one assumed scene length leaves rows a quarter empty. Never wider than the row
 * (less a connector), so cards never overflow it. Null until the width is known.
 */
export function fittedCardWidth(
  containerPx: number,
  basePx: number,
  sceneSizes: readonly number[],
  maxGrowth: number = MAX_GROWTH,
): number | null {
  if (containerPx <= 0 || basePx <= 0) return null;
  const sizes = sceneSizes.length > 0 ? sceneSizes : [1];
  const widest = Math.max(
    1,
    Math.min(
      Math.round(basePx * maxGrowth),
      sizes.some((size) => size > 1) ? containerPx - CONNECTOR_PX : containerPx,
    ),
  );
  const narrowest = Math.min(basePx, widest);
  let best = narrowest;
  let bestEmpty = Infinity;
  for (let card = narrowest; card <= widest; card += 1) {
    const empty = emptyShare(containerPx, card, sizes);
    if (
      empty < bestEmpty - FILL_TOLERANCE ||
      (empty <= bestEmpty + FILL_TOLERANCE && card > best)
    ) {
      best = card;
      bestEmpty = Math.min(empty, bestEmpty);
    }
  }
  return best;
}
