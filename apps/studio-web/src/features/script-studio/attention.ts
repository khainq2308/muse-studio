import type { Connection } from "@/entities/connection/api";
import type { ProjectShot } from "@/entities/shot/api";
import type { StoryBibleEntry } from "@/features/script-studio/state";

export interface BibleAttentionItem {
  entry: StoryBibleEntry;
  /** Shots whose lint report blocks them on this character's missing reference. */
  blockedShots: number;
}

type AttentionShot = Pick<ProjectShot, "subject_codes" | "lint_report">;

/**
 * A character that requires a locked reference image but has none. The prompt compiler reports
 * a `BLOCKED_REFERENCE` blocker on `subject_ids` for every shot using such a character. This is
 * one source of `BLOCKED_REFERENCE`, not the only one: a shot's own reference lock, a reference
 * asset that no longer exists, and (on batch launch) any other lint blocker also block shots.
 * Only this one is fixed in the Story Bible.
 */
export function isBlockingMissingReference(
  entry: Pick<StoryBibleEntry, "entry_type" | "requires_reference_lock" | "reference_asset_ids">,
): boolean {
  return (
    entry.entry_type === "character" &&
    entry.requires_reference_lock &&
    entry.reference_asset_ids.length === 0
  );
}

/** The shot has a character-reference blocker and uses one of `codes`. */
export function isBlockedOnCharacterReference(
  shot: AttentionShot,
  codes: ReadonlySet<string>,
): boolean {
  return (
    shot.lint_report.some(
      (issue) =>
        issue.severity === "blocker" &&
        issue.code === "BLOCKED_REFERENCE" &&
        issue.field === "subject_ids",
    ) && shot.subject_codes.some((code) => codes.has(code))
  );
}

/** Story Bible fixes that unblock generation, most blocked shots first. */
export function entriesNeedingReference(
  entries: readonly StoryBibleEntry[],
  shots: readonly AttentionShot[],
): BibleAttentionItem[] {
  return entries
    .filter(isBlockingMissingReference)
    .map((entry) => {
      const codes = new Set([entry.code_name]);
      return {
        entry,
        blockedShots: shots.filter((shot) => isBlockedOnCharacterReference(shot, codes)).length,
      };
    })
    .sort((a, b) => b.blockedShots - a.blockedShots);
}

/**
 * Names of enabled connections whose video requests do not carry reference images
 * (`video_references_supported: false`, e.g. muse2api with the www222fff payload profile). The
 * shot is still rendered, without the references; nothing in generation changes.
 */
export function connectionsNotSendingVideoReferences(
  connections:
    readonly Pick<Connection, "name" | "enabled" | "video_references_supported">[] | undefined,
): string[] {
  return (connections ?? [])
    .filter((connection) => connection.enabled && connection.video_references_supported === false)
    .map((connection) => connection.name);
}

type CoverageShot = Pick<
  ProjectShot,
  | "subject_codes"
  | "location_code"
  | "prop_codes"
  | "reference_asset_ids"
  | "first_frame_asset_id"
  | "continuity_mode"
  | "previous_shot_id"
>;

/**
 * Where a connection sends no reference images with a video, Story Bible references reach the
 * video only through the shot's first frame (ADR-020). Counts the shots that use a referenced
 * entry (or have references of their own) and draw their own first frame (not chained from the
 * previous shot), and how many of them already have it.
 */
export function firstFrameCoverage(
  entries: readonly Pick<StoryBibleEntry, "code_name" | "reference_asset_ids">[],
  shots: readonly CoverageShot[],
): { needing: number; covered: number } {
  const referenced = new Set(
    entries.filter((entry) => entry.reference_asset_ids.length > 0).map((entry) => entry.code_name),
  );
  let needing = 0;
  let covered = 0;
  for (const shot of shots) {
    if (shot.continuity_mode === "frame_chain" && shot.previous_shot_id) continue;
    const codes = [
      ...(shot.subject_codes ?? []),
      shot.location_code ?? "",
      ...(shot.prop_codes ?? []),
    ];
    const uses =
      (shot.reference_asset_ids ?? []).length > 0 || codes.some((code) => referenced.has(code));
    if (!uses) continue;
    needing += 1;
    if (shot.first_frame_asset_id) covered += 1;
  }
  return { needing, covered };
}
