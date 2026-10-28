import {
  GAP_TOLERANCE_SECONDS,
  TRANSITION_MARGIN_SECONDS,
  layoutClips,
  transitionFor,
  type DraftClip,
} from "@/features/timeline-editor/clip-draft";

/**
 * Maps timeline time to what is on screen for the draft sequence, for the in-browser preview.
 * Placement mirrors the exporter (`build_export_plan` in
 * apps/orchestrator/muse_orchestrator/services/timeline_service.py) applied to the start times
 * the backend stores for the draft (`layoutClips`):
 * - a title card, when present, is the first segment and shifts every clip by its duration;
 * - a clip that starts more than the gap tolerance after the previous segment ends gets a black
 *   segment before it (and never a dissolve);
 * - a clip that starts before the previous one ends is a cross dissolve over that overlap, at most
 *   as long as either neighbour minus the margin (the exporter's clamp); the incoming clip fades
 *   in over the outgoing one;
 * - a clip within the tolerance of the previous end is a hard cut.
 * UI-only; not an API contract. Browser playback is approximate: the export is the reference.
 */

export type SegmentKind = "title" | "black" | "clip";

export interface Segment {
  kind: SegmentKind;
  /** Timeline seconds, end exclusive. */
  start: number;
  end: number;
  /** Index into the draft clips for a clip segment, else null. */
  clipIndex: number | null;
  /** Source seconds at the segment start (the clip's trim-in). */
  trimStart: number;
  /** Seconds this clip overlaps the previous clip while it fades in (0 for a cut). */
  dissolveIn: number;
}

export interface SequenceClock {
  /** Output frame rate, clamped like the exporter (12 – 60, whole frames per second). */
  fps: number;
  totalSeconds: number;
  /** Whole frames in the sequence; the last frame index is frameCount - 1. */
  frameCount: number;
  titleSeconds: number;
  /** Timeline order; clip segments may overlap during a dissolve. */
  segments: Segment[];
  /** The segment of each draft clip, by clip index. */
  clipSegments: Segment[];
}

/** One visible clip at a moment: its source time and opacity (layers are bottom to top). */
export interface FrameLayer {
  clipIndex: number;
  mediaTime: number;
  opacity: number;
}

export interface FrameState {
  time: number;
  kind: SegmentKind;
  layers: FrameLayer[];
}

export interface ClockOptions {
  titleSeconds?: number;
  fps?: number;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** The exporter's `safe_fps`: `max(12, min(60, int(fps)))`, 24 when the rate is unusable. */
export function exportFps(fps: number | undefined): number {
  if (fps === undefined || !Number.isFinite(fps)) return 24;
  return Math.max(12, Math.min(60, Math.trunc(fps)));
}

export function buildSequenceClock(
  clips: readonly DraftClip[],
  options: ClockOptions = {},
): SequenceClock {
  const fps = exportFps(options.fps);
  const title = Number.isFinite(options.titleSeconds) ? Math.max(0, options.titleSeconds ?? 0) : 0;
  const titleSeconds = round3(title);
  const { layouts } = layoutClips(clips);
  const segments: Segment[] = [];
  const clipSegments: Segment[] = [];
  let end = 0;
  let last = 0;
  let hasSegment = false;

  if (titleSeconds > 0) {
    segments.push({
      kind: "title",
      start: 0,
      end: titleSeconds,
      clipIndex: null,
      trimStart: 0,
      dissolveIn: 0,
    });
    end = titleSeconds;
    last = titleSeconds;
    hasSegment = true;
  }

  clips.forEach((clip, index) => {
    const layout = layouts[index];
    const duration = Math.max(0.1, round3(layout?.effectiveSeconds ?? 0.1));
    const start = round3(titleSeconds + (layout?.startSeconds ?? 0));
    const wantsDissolve = transitionFor(clip, index) === "cross_dissolve" && hasSegment;
    const lead = round3(start - end);
    let dissolve = 0;
    if (lead > GAP_TOLERANCE_SECONDS) {
      segments.push({
        kind: "black",
        start: end,
        end: start,
        clipIndex: null,
        trimStart: 0,
        dissolveIn: 0,
      });
      end = start;
      last = lead;
    } else if (lead < -GAP_TOLERANCE_SECONDS && wantsDissolve) {
      const limit = Math.min(last, duration) - TRANSITION_MARGIN_SECONDS;
      dissolve = Math.max(0, round3(Math.min(-lead, limit)));
    }
    const segment: Segment = {
      kind: "clip",
      start: round3(end - dissolve),
      end: round3(end - dissolve + duration),
      clipIndex: index,
      trimStart: Number.isFinite(clip.trimStartSeconds) ? Math.max(0, clip.trimStartSeconds) : 0,
      dissolveIn: dissolve,
    };
    segments.push(segment);
    clipSegments.push(segment);
    end = segment.end;
    last = duration;
    hasSegment = true;
  });

  const totalSeconds = round3(end);
  return {
    fps,
    totalSeconds,
    frameCount: Math.max(1, Math.round(totalSeconds * fps)),
    titleSeconds,
    segments,
    clipSegments,
  };
}

/** The frame a time falls in (floored, like the timecode), within the sequence. */
export function frameIndexAt(clock: SequenceClock, seconds: number): number {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  return Math.min(clock.frameCount - 1, Math.floor(safe * clock.fps + 1e-6));
}

export function frameTime(clock: SequenceClock, index: number): number {
  const clamped = Math.min(clock.frameCount - 1, Math.max(0, Math.round(index)));
  return clamped / clock.fps;
}

/** Start of the frame a time falls in. */
export function snapToFrame(clock: SequenceClock, seconds: number): number {
  return frameTime(clock, frameIndexAt(clock, seconds));
}

/** Moves by whole frames, staying between the first and the last frame. */
export function stepFrame(clock: SequenceClock, seconds: number, delta: number): number {
  return frameTime(clock, frameIndexAt(clock, seconds) + delta);
}

export function clampTime(clock: SequenceClock, seconds: number): number {
  if (!Number.isFinite(seconds)) return 0;
  return Math.min(clock.totalSeconds, Math.max(0, seconds));
}

/** The time that is actually shown: the end of the timeline shows its last frame. */
function shownTime(clock: SequenceClock, seconds: number): number {
  const time = clampTime(clock, seconds);
  return time >= clock.totalSeconds ? frameTime(clock, clock.frameCount - 1) : time;
}

function contains(segment: Segment, time: number): boolean {
  return segment.start <= time + 1e-9 && time < segment.end - 1e-9;
}

export interface FrameOptions {
  /** Only this clip is shown (single-clip preview); everything else is black. */
  solo?: number | null;
}

/** What is on screen at `seconds`: title, black or one or two clip layers. */
export function frameAt(
  clock: SequenceClock,
  seconds: number,
  options: FrameOptions = {},
): FrameState {
  const time = shownTime(clock, seconds);
  const solo = options.solo ?? null;
  const visible = clock.clipSegments.filter(
    (segment) => contains(segment, time) && (solo === null || segment.clipIndex === solo),
  );
  if (visible.length > 0) {
    const layers = visible.map((segment, position): FrameLayer => {
      const fading = position > 0 && segment.dissolveIn > 0 && solo === null;
      return {
        clipIndex: segment.clipIndex!,
        mediaTime: round3(segment.trimStart + (time - segment.start)),
        opacity: fading ? Math.min(1, Math.max(0, (time - segment.start) / segment.dissolveIn)) : 1,
      };
    });
    return { time, kind: "clip", layers };
  }
  const other =
    solo === null
      ? clock.segments.find((segment) => segment.kind !== "clip" && contains(segment, time))
      : undefined;
  return { time, kind: other?.kind ?? "black", layers: [] };
}

/** Timeline range of one clip (for the single-clip preview), or null. */
export function clipRange(
  clock: SequenceClock,
  clipIndex: number,
): { start: number; end: number } | null {
  const segment = clock.clipSegments[clipIndex];
  return segment ? { start: segment.start, end: segment.end } : null;
}

/** Seconds before a clip starts within which its media is fetched ahead of time. */
export const PREFETCH_LOOKAHEAD_SECONDS = 2;
/** Clip media held at once: the current clip and the next one. */
export const MAX_HELD_CLIPS = 2;

/**
 * Clip indices whose media should be held at `seconds`: the visible clips, then the next clip once
 * it starts within the lookahead. Never more than MAX_HELD_CLIPS, and always consecutive.
 */
export function mediaWindow(
  clock: SequenceClock,
  seconds: number,
  options: FrameOptions & { lookaheadSeconds?: number } = {},
): number[] {
  const solo = options.solo ?? null;
  if (solo !== null) return clock.clipSegments[solo] ? [solo] : [];
  const lookahead = options.lookaheadSeconds ?? PREFETCH_LOOKAHEAD_SECONDS;
  const time = shownTime(clock, seconds);
  const indices = frameAt(clock, time).layers.map((layer) => layer.clipIndex);
  const next = clock.clipSegments.find(
    (segment) => segment.start > time + 1e-9 && !indices.includes(segment.clipIndex!),
  );
  if (next && next.start - time <= lookahead + 1e-9) indices.push(next.clipIndex!);
  return indices.slice(0, MAX_HELD_CLIPS);
}
