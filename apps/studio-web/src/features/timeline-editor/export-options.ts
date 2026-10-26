import type { TimelineSequence } from "@/features/timeline-editor/api";

/** Aspect ratios accepted by ExportLaunchIn.aspect_ratio. */
export const EXPORT_ASPECT_RATIOS = ["16:9", "9:16", "1:1", "21:9"] as const;
export type ExportAspectRatio = (typeof EXPORT_ASPECT_RATIOS)[number];

/**
 * Resolutions offered per aspect ratio. The first entry mirrors the backend's
 * ASPECT_RESOLUTION_MAP default. The backend renders any valid `resolution` as-is without
 * checking it against `aspect_ratio`, so the UI must never send a mismatched pair.
 */
export const RESOLUTIONS_BY_ASPECT: Record<ExportAspectRatio, readonly string[]> = {
  "16:9": ["1920x1080", "1280x720"],
  "9:16": ["1080x1920", "720x1280"],
  "1:1": ["1080x1080", "720x720"],
  "21:9": ["2560x1080"],
};

export function isExportAspectRatio(value: string): value is ExportAspectRatio {
  return (EXPORT_ASPECT_RATIOS as readonly string[]).includes(value);
}

export function defaultResolutionFor(aspect: ExportAspectRatio): string {
  return RESOLUTIONS_BY_ASPECT[aspect][0];
}

/** Timeline features the MP4 exporter does not render; labels come from i18n. */
export type SkippedExportFeature = "clip_audio" | "title_card" | "subtitles" | "audio_tracks";

/**
 * Timeline features the MP4 exporter will not render, computed before launch. Mirrors
 * `_unsupported_export_features` in apps/orchestrator/muse_orchestrator/api/timeline.py; clip
 * audio is always listed because the output carries a silent AAC track.
 */
export function skippedExportFeatures(timeline: TimelineSequence): SkippedExportFeature[] {
  const manifest = timeline.manifest;
  const features: SkippedExportFeature[] = ["clip_audio"];
  if (manifest.audio_tracks.length > 0) features.push("audio_tracks");
  return features;
}

/**
 * Seconds the sequence reserves for a title card. Rendered as the intro segment
 * at the start of the exported MP4 video.
 */
export function titleCardSeconds(timeline: TimelineSequence): number {
  const value = Number(timeline.manifest.title_card?.duration_seconds ?? 0);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/** Largest rendered MP4 the Deliver preview may load into memory (only after "Load video"). */
export const EXPORT_PREVIEW_MAX_BYTES = 200 * 1024 * 1024;
/** Upper bound for the Blob-based MP4 download; larger files are refused instead of crashing. */
export const EXPORT_DOWNLOAD_MAX_BYTES = 2 * 1024 * 1024 * 1024;
