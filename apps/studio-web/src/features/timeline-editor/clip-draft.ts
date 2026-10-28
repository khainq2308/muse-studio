import type { components } from "@/lib/api/schema";
import {
  MAX_AUDIO_VOLUME,
  MAX_CLIP_FADE_SECONDS,
  clampFade,
} from "@/features/timeline-editor/audio-tracks";
import { ApiError } from "@/lib/api/client";
import i18n from "@/lib/i18n";
import { formatSeconds } from "@/lib/i18n/formatters";

/**
 * Local, unsaved clip edits for the timeline editor. The draft is UI state derived from the saved
 * sequence (`manifest.video_clips`); it is only sent to the server as `custom_clips` when the user
 * saves. Placement and bounds mirror the backend:
 * - `ClipEditItemIn` bounds and its `trim_start + trim_end < source_duration` validator
 *   (apps/orchestrator/muse_orchestrator/api/timeline.py);
 * - sequential placement in `TimelineValidationService.analyze_clips_and_detect_anomalies` and
 *   the gap/overlap/dissolve rules of `build_export_plan`
 *   (apps/orchestrator/muse_orchestrator/services/timeline_service.py).
 */

type TimelineClip = components["schemas"]["TimelineClipOut"];
export type ClipEditItem = components["schemas"]["ClipEditItemIn"];
export type ClipTransition = TimelineClip["transition_type"];

/** Backend `_GAP_TOLERANCE_SECONDS`: smaller start differences are treated as touching clips. */
export const GAP_TOLERANCE_SECONDS = 0.05;
/** Backend `_MIN_TRANSITION_MARGIN_SECONDS`: a dissolve must be this much shorter than its clips. */
export const TRANSITION_MARGIN_SECONDS = 0.05;
/** ClipEditItemIn bounds. */
export const MAX_TRIM_SECONDS = 600;
export const MIN_SOURCE_DURATION_SECONDS = 0.2;
export const MAX_SOURCE_DURATION_SECONDS = 600;
export const MAX_CLIP_TRANSITION_SECONDS = 5;
export const MAX_START_TIME_SECONDS = 86_400;
/** The backend floors effective duration at 0.1 s; the editor requires at least that much media. */
export const MIN_EFFECTIVE_DURATION_SECONDS = 0.1;
/** Gaps at or below the export tolerance are not rendered, so the editor asks for 0 or ≥ 0.1 s. */
export const MIN_GAP_SECONDS = 0.1;

export interface DraftClip {
  /** Stable identity for selection and drag-and-drop; never sent to the server. */
  key: string;
  /** 1-based position in the saved sequence, for labels. */
  savedPosition: number;
  shotId: string | null;
  takeId: string | null;
  assetId: string | null;
  /** The take's extracted first frame; null for older sequences or when extraction failed. */
  firstFrameAssetId: string | null;
  lastFrameAssetId: string | null;
  sourceDurationSeconds: number;
  trimStartSeconds: number;
  trimEndSeconds: number;
  transitionType: ClipTransition;
  transitionDurationSeconds: number;
  /** Black gap before this clip (seconds after the previous clip ends; for the first clip, after 0). */
  gapBeforeSeconds: number;
  /** True once the user typed a gap in this draft; such a gap moves with the clip on reorder. */
  gapSetByUser: boolean;
  /**
   * Clip audio: volume (0 – 2) and fades, applied by the exporter only when the source has an
   * audio stream. Fades are sent clamped to the trimmed clip, as the exporter clamps them.
   */
  volume: number;
  fadeInSeconds: number;
  fadeOutSeconds: number;
  /** Measured by FFprobe at assemble time; null when unknown (older sequence, unreadable source). */
  sourceHasAudio: boolean | null;
}

export interface ClipDraft {
  clips: DraftClip[];
  /** Saved clips whose start overlapped the previous clip without a matching dissolve. */
  normalizedOverlaps: number[];
}

/**
 * Poster for a clip: the take's first frame, else its last frame (older stored sequences and
 * takes whose first-frame extraction failed). With a trim-in the first frame is not the clip's
 * in-point, but it is still the closest persisted still.
 */
export function clipPosterAssetId(clip: {
  first_frame_asset_id?: string | null;
  last_frame_asset_id?: string | null;
}): string | null {
  return clip.first_frame_asset_id || clip.last_frame_asset_id || null;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** Backend effective duration: `max(0.1, round(source - trim_start - trim_end, 3))`. */
export function effectiveDuration(clip: DraftClip): number {
  const raw = clip.sourceDurationSeconds - clip.trimStartSeconds - clip.trimEndSeconds;
  if (!Number.isFinite(raw)) return MIN_EFFECTIVE_DURATION_SECONDS;
  return Math.max(MIN_EFFECTIVE_DURATION_SECONDS, round3(raw));
}

/** The first clip always opens with a hard cut; the backend/exporter ignore a dissolve there. */
export function transitionFor(clip: DraftClip, index: number): ClipTransition {
  return index === 0 ? "hard_cut" : clip.transitionType;
}

function dissolveFor(clip: DraftClip, index: number): number {
  if (transitionFor(clip, index) !== "cross_dissolve") return 0;
  const value = clip.transitionDurationSeconds;
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

/**
 * Builds the draft from the saved clips. Each saved absolute start is turned back into a gap
 * relative to where sequential placement would put the clip, so trimming or reordering earlier
 * clips keeps later clips attached instead of leaving stale absolute starts behind.
 */
export function draftFromClips(saved: readonly TimelineClip[]): ClipDraft {
  const ordered = [...saved].sort((a, b) => a.order_index - b.order_index);
  const normalizedOverlaps: number[] = [];
  let total = 0;
  const clips = ordered.map((clip, index): DraftClip => {
    const draft: DraftClip = {
      key: `clip-${index}-${clip.order_index}-${clip.take_id ?? clip.shot_id ?? "none"}`,
      savedPosition: index + 1,
      shotId: clip.shot_id ?? null,
      takeId: clip.take_id ?? null,
      assetId: clip.asset_id ?? null,
      firstFrameAssetId: clip.first_frame_asset_id ?? null,
      lastFrameAssetId: clip.last_frame_asset_id ?? null,
      sourceDurationSeconds: clip.source_duration_seconds,
      trimStartSeconds: clip.trim_start_seconds,
      trimEndSeconds: clip.trim_end_seconds,
      transitionType: index === 0 ? "hard_cut" : clip.transition_type,
      transitionDurationSeconds:
        index === 0 || clip.transition_type !== "cross_dissolve"
          ? 0
          : clip.transition_duration_seconds,
      gapBeforeSeconds: 0,
      gapSetByUser: false,
      volume: clip.volume,
      fadeInSeconds: clip.fade_in_seconds,
      fadeOutSeconds: clip.fade_out_seconds,
      sourceHasAudio: typeof clip.source_has_audio === "boolean" ? clip.source_has_audio : null,
    };
    const sequentialStart =
      index === 0 ? 0 : Math.max(0, round3(total - dissolveFor(draft, index)));
    const lead = round3(clip.start_time_seconds - sequentialStart);
    if (lead > GAP_TOLERANCE_SECONDS) {
      draft.gapBeforeSeconds = lead;
    } else if (lead < -GAP_TOLERANCE_SECONDS) {
      normalizedOverlaps.push(index + 1);
    }
    const start =
      draft.gapBeforeSeconds > 0 ? round3(total + draft.gapBeforeSeconds) : sequentialStart;
    total = Math.max(total, round3(start + effectiveDuration(draft)));
    return draft;
  });
  return { clips, normalizedOverlaps };
}

export interface ClipLayout {
  startSeconds: number;
  effectiveSeconds: number;
  /** Absolute start sent to the server, or null for sequential placement. */
  explicitStartSeconds: number | null;
}

/** Positions on the track, computed exactly as the backend will when the draft is saved. */
export function layoutClips(clips: readonly DraftClip[]): {
  layouts: ClipLayout[];
  totalSeconds: number;
} {
  let total = 0;
  const layouts = clips.map((clip, index): ClipLayout => {
    const effectiveSeconds = effectiveDuration(clip);
    const gap = Number.isFinite(clip.gapBeforeSeconds) ? Math.max(0, clip.gapBeforeSeconds) : 0;
    let startSeconds: number;
    let explicitStartSeconds: number | null = null;
    if (gap > 0) {
      startSeconds = round3(total + gap);
      explicitStartSeconds = startSeconds;
    } else {
      startSeconds = index === 0 ? 0 : Math.max(0, round3(total - dissolveFor(clip, index)));
    }
    total = Math.max(total, round3(startSeconds + effectiveSeconds));
    return { startSeconds, effectiveSeconds, explicitStartSeconds };
  });
  return { layouts, totalSeconds: total };
}

export interface ClipFieldErrors {
  trimStart?: string;
  trimEnd?: string;
  trims?: string;
  transition?: string;
  gap?: string;
  source?: string;
  volume?: string;
  fadeIn?: string;
  fadeOut?: string;
}

function hasNumber(value: number): boolean {
  return typeof value === "number" && Number.isFinite(value);
}

function formatLimit(value: number): string {
  return formatSeconds(Math.max(0, value));
}

/** Live validation mirroring the backend bounds; an empty object means the clip can be saved. */
export function validateClip(
  clips: readonly DraftClip[],
  index: number,
  layouts: readonly ClipLayout[] = layoutClips(clips).layouts,
): ClipFieldErrors {
  const clip = clips[index];
  const errors: ClipFieldErrors = {};
  if (!clip) return errors;
  const source = clip.sourceDurationSeconds;
  if (
    !hasNumber(source) ||
    source < MIN_SOURCE_DURATION_SECONDS ||
    source > MAX_SOURCE_DURATION_SECONDS
  ) {
    errors.source = i18n.t("timeline-editor:clipValidation.source", {
      min: MIN_SOURCE_DURATION_SECONDS,
      max: MAX_SOURCE_DURATION_SECONDS,
    });
  }
  if (!hasNumber(clip.trimStartSeconds)) {
    errors.trimStart = i18n.t("timeline-editor:clipValidation.enterSeconds");
  } else if (clip.trimStartSeconds < 0 || clip.trimStartSeconds > MAX_TRIM_SECONDS) {
    errors.trimStart = i18n.t("timeline-editor:clipValidation.trimStartRange", {
      max: MAX_TRIM_SECONDS,
    });
  }
  if (!hasNumber(clip.trimEndSeconds)) {
    errors.trimEnd = i18n.t("timeline-editor:clipValidation.enterSeconds");
  } else if (clip.trimEndSeconds < 0 || clip.trimEndSeconds > MAX_TRIM_SECONDS) {
    errors.trimEnd = i18n.t("timeline-editor:clipValidation.trimEndRange", {
      max: MAX_TRIM_SECONDS,
    });
  }
  if (!errors.trimStart && !errors.trimEnd && hasNumber(source)) {
    const remaining = round3(source - clip.trimStartSeconds - clip.trimEndSeconds);
    if (remaining < MIN_EFFECTIVE_DURATION_SECONDS) {
      errors.trims = i18n.t("timeline-editor:clipValidation.trims", {
        min: MIN_EFFECTIVE_DURATION_SECONDS,
        source: formatLimit(source),
        maxTrim: formatLimit(source - MIN_EFFECTIVE_DURATION_SECONDS),
      });
    }
  }

  const gap = clip.gapBeforeSeconds;
  if (!hasNumber(gap)) errors.gap = i18n.t("timeline-editor:clipValidation.gapNumber");
  else if (gap < 0) errors.gap = i18n.t("timeline-editor:clipValidation.gapNegative");
  else if (gap > 0 && gap < MIN_GAP_SECONDS) {
    errors.gap = i18n.t("timeline-editor:clipValidation.gapTooShort", { min: MIN_GAP_SECONDS });
  } else if ((layouts[index]?.startSeconds ?? 0) > MAX_START_TIME_SECONDS) {
    errors.gap = i18n.t("timeline-editor:clipValidation.startTooLate", {
      max: MAX_START_TIME_SECONDS,
    });
  }

  if (!hasNumber(clip.volume)) {
    errors.volume = i18n.t("timeline-editor:clipValidation.volumeNumber");
  } else if (clip.volume < 0 || clip.volume > MAX_AUDIO_VOLUME) {
    errors.volume = i18n.t("timeline-editor:clipValidation.volumeRange", {
      max: MAX_AUDIO_VOLUME,
    });
  }
  const fadeError = (value: number): string | undefined => {
    if (!hasNumber(value)) return i18n.t("timeline-editor:clipValidation.enterSeconds");
    if (value < 0 || value > MAX_CLIP_FADE_SECONDS) {
      return i18n.t("timeline-editor:clipValidation.fadeRange", { max: MAX_CLIP_FADE_SECONDS });
    }
    return undefined;
  };
  const fadeInError = fadeError(clip.fadeInSeconds);
  if (fadeInError) errors.fadeIn = fadeInError;
  const fadeOutError = fadeError(clip.fadeOutSeconds);
  if (fadeOutError) errors.fadeOut = fadeOutError;

  if (index > 0 && clip.transitionType === "cross_dissolve") {
    const duration = clip.transitionDurationSeconds;
    const previous = clips[index - 1];
    const limit = Math.min(
      MAX_CLIP_TRANSITION_SECONDS,
      effectiveDuration(clip) - TRANSITION_MARGIN_SECONDS,
      previous ? effectiveDuration(previous) - TRANSITION_MARGIN_SECONDS : Infinity,
    );
    if (!hasNumber(duration)) {
      errors.transition = i18n.t("timeline-editor:clipValidation.dissolveNumber");
    } else if (duration <= 0) {
      errors.transition = i18n.t("timeline-editor:clipValidation.dissolvePositive");
    } else if (duration > MAX_CLIP_TRANSITION_SECONDS) {
      errors.transition = i18n.t("timeline-editor:clipValidation.dissolveMax", {
        max: MAX_CLIP_TRANSITION_SECONDS,
      });
    } else if (duration > limit) {
      errors.transition = i18n.t("timeline-editor:clipValidation.dissolveLimit", {
        limit: formatLimit(limit),
      });
    } else if (hasNumber(gap) && gap > 0) {
      errors.transition = i18n.t("timeline-editor:clipValidation.dissolveGap");
    }
  }
  return errors;
}

export function validateDraft(clips: readonly DraftClip[]): ClipFieldErrors[] {
  const { layouts } = layoutClips(clips);
  return clips.map((_clip, index) => validateClip(clips, index, layouts));
}

export function errorCount(errors: ClipFieldErrors): number {
  return Object.values(errors).filter(Boolean).length;
}

/**
 * Serializes the draft as `custom_clips`, renumbering `order_index` 1..n in draft order. Clips
 * without a gap are sent with `start_time_seconds: null` so the backend places them right after
 * the previous clip. Each clip's volume travels as set; fades are clamped to the trimmed clip
 * (the exporter's `_afade_filters` clamp), so a later trim never saves a fade longer than the clip.
 */
export function toCustomClips(clips: readonly DraftClip[]): ClipEditItem[] {
  const { layouts } = layoutClips(clips);
  return clips.map((clip, index) => {
    const transition = transitionFor(clip, index);
    return {
      shot_id: clip.shotId,
      take_id: clip.takeId,
      asset_id: clip.assetId,
      order_index: index + 1,
      start_time_seconds: layouts[index]?.explicitStartSeconds ?? null,
      source_duration_seconds: clip.sourceDurationSeconds,
      trim_start_seconds: clip.trimStartSeconds,
      trim_end_seconds: clip.trimEndSeconds,
      transition_type: transition,
      transition_duration_seconds:
        transition === "cross_dissolve" ? clip.transitionDurationSeconds : 0,
      volume: clip.volume,
      fade_in_seconds: clampFadeForSave(clip.fadeInSeconds, clip),
      fade_out_seconds: clampFadeForSave(clip.fadeOutSeconds, clip),
    };
  });
}

/** A valid fade shortened to the trimmed clip; an invalid value is sent as typed (the API refuses it). */
function clampFadeForSave(value: number, clip: DraftClip): number {
  if (!hasNumber(value) || value < 0 || value > MAX_CLIP_FADE_SECONDS) return value;
  return clampFade(value, effectiveDuration(clip));
}

export function isDraftDirty(saved: readonly DraftClip[], draft: readonly DraftClip[]): boolean {
  if (saved.length !== draft.length) return true;
  if (saved.some((clip, index) => clip.key !== draft[index]?.key)) return true;
  return JSON.stringify(toCustomClips(saved)) !== JSON.stringify(toCustomClips(draft));
}

export type ClipPatch = Partial<
  Pick<
    DraftClip,
    | "trimStartSeconds"
    | "trimEndSeconds"
    | "transitionType"
    | "transitionDurationSeconds"
    | "gapBeforeSeconds"
    | "volume"
    | "fadeInSeconds"
    | "fadeOutSeconds"
  >
>;

export function updateClip(
  clips: readonly DraftClip[],
  key: string,
  patch: ClipPatch,
): DraftClip[] {
  return clips.map((clip) => {
    if (clip.key !== key) return clip;
    const next = { ...clip, ...patch };
    if ("gapBeforeSeconds" in patch) next.gapSetByUser = true;
    if (patch.transitionType === "hard_cut") next.transitionDurationSeconds = 0;
    if (
      patch.transitionType === "cross_dissolve" &&
      patch.transitionDurationSeconds === undefined &&
      !(clip.transitionDurationSeconds > 0)
    ) {
      // A sensible starting value when switching to a dissolve; the user can change it.
      next.transitionDurationSeconds = 0.5;
    }
    return next;
  });
}

/**
 * Moves a clip. A moved clip loses a gap it inherited from the saved sequence (that offset was
 * absolute and belonged to its old neighbours) and is placed right after its new neighbour; a gap
 * the user typed in this draft moves with it.
 */
export function moveClip(clips: readonly DraftClip[], from: number, to: number): DraftClip[] {
  if (from === to || from < 0 || to < 0 || from >= clips.length || to >= clips.length) {
    return [...clips];
  }
  const next = [...clips];
  const [moved] = next.splice(from, 1);
  if (!moved) return [...clips];
  next.splice(to, 0, moved.gapSetByUser ? moved : { ...moved, gapBeforeSeconds: 0 });
  return next;
}

export function removeClip(clips: readonly DraftClip[], key: string): DraftClip[] {
  return clips.filter((clip) => clip.key !== key);
}

const CUSTOM_CLIP_DETAIL = /^custom_clips\[(\d+)\]:\s*(.*)$/s;

/**
 * Finds which draft position a 422 refers to: ownership errors are strings such as
 * `custom_clips[2]: ...`, schema errors are Pydantic items with `loc: ["body", "custom_clips", 2]`.
 */
export function clipErrorFromApi(error: unknown): { index: number; message: string } | null {
  if (!(error instanceof ApiError) || error.status !== 422) return null;
  const { detail } = error;
  if (typeof detail === "string") {
    const match = CUSTOM_CLIP_DETAIL.exec(detail.trim());
    return match ? { index: Number(match[1]), message: match[2] ?? "" } : null;
  }
  if (Array.isArray(detail)) {
    for (const item of detail) {
      if (typeof item !== "object" || item === null) continue;
      const { loc, msg } = item as { loc?: unknown; msg?: unknown };
      if (!Array.isArray(loc)) continue;
      const at = loc.indexOf("custom_clips");
      const index = at >= 0 ? loc[at + 1] : undefined;
      if (typeof index === "number") {
        return {
          index,
          message:
            typeof msg === "string" ? msg : i18n.t("timeline-editor:clipValidation.serverRejected"),
        };
      }
    }
  }
  return null;
}
