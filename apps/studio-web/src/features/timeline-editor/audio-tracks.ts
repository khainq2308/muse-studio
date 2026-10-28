import type { components } from "@/lib/api/schema";
import i18n from "@/lib/i18n";

/**
 * Music / voice-over tracks of the Edit stage, and the audio maths shared by the inspector, the
 * music lane and the in-browser preview. Rules mirror the exporter (ADR-016,
 * `build_export_plan` in apps/orchestrator/muse_orchestrator/services/timeline_service.py):
 * - a track starts at 0 s of the export (title card included), loops (`-stream_loop -1`) and is
 *   cut at the timeline end (`atrim`), with its volume and afade in/out;
 * - fades are clamped to the segment they belong to (`_afade_filters`);
 * - volumes are clamped to 0 – 2 (`_MAX_AUDIO_VOLUME`, the API's `le=2.0`);
 * - muted tracks are skipped, and an unmuted track without an asset produces no sound and is
 *   reported as `audio_track_without_asset` (`_unsupported_export_features`).
 * UI-only types; the request/response shapes come from the generated schema.
 */

type TimelineAudioTrack = components["schemas"]["TimelineAudioTrackOut"];
export type AudioTrackItem = components["schemas"]["AudioTrackItemIn"];
export type AudioTrackType = TimelineAudioTrack["track_type"];
type AssetOut = components["schemas"]["AssetOut"];

/** API `volume: le=2.0` on clips and audio tracks. */
export const MAX_AUDIO_VOLUME = 2;
/** ClipEditItemIn `fade_in_seconds` / `fade_out_seconds`: `le=10.0`. */
export const MAX_CLIP_FADE_SECONDS = 10;
/** Backend `MAX_TIMELINE_AUDIO_TRACKS`. */
export const MAX_AUDIO_TRACKS = 32;
/** AudioTrackItemIn defaults for a new track. */
export const DEFAULT_TRACK_VOLUME = 0.8;
export const DEFAULT_TRACK_FADE_IN_SECONDS = 0.5;
export const DEFAULT_TRACK_FADE_OUT_SECONDS = 1;
/** Default `MAX_UPLOAD_SIZE_BYTES` of the orchestrator (150 MB); the server stays the authority. */
export const AUDIO_UPLOAD_MAX_BYTES = 150 * 1024 * 1024;
/** Largest audio file the preview loads into memory (only after Play), same as the upload cap. */
export const AUDIO_PREVIEW_MAX_BYTES = AUDIO_UPLOAD_MAX_BYTES;

/** MIME types accepted by `POST /api/v1/assets/upload` for audio (`AUDIO_ALLOWED_CODECS`). */
const EXTENSION_MIME: Record<string, string> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  aac: "audio/aac",
};
const MIME_ALIASES: Record<string, string> = {
  "audio/mpeg": "audio/mpeg",
  "audio/mp3": "audio/mpeg",
  "audio/wav": "audio/wav",
  "audio/x-wav": "audio/x-wav",
  "audio/wave": "audio/wav",
  "audio/vnd.wave": "audio/wav",
  "audio/mp4": "audio/mp4",
  "audio/x-m4a": "audio/mp4",
  "audio/m4a": "audio/mp4",
  "audio/aac": "audio/aac",
  "audio/x-aac": "audio/aac",
  "audio/aacp": "audio/aac",
};
/** `accept` of the file input: the allowlisted extensions and their MIME types. */
export const AUDIO_UPLOAD_ACCEPT = [
  ".mp3",
  ".wav",
  ".m4a",
  ".aac",
  "audio/mpeg",
  "audio/wav",
  "audio/x-wav",
  "audio/mp4",
  "audio/aac",
].join(",");

export interface AudioTrackDraft {
  /** Stable identity for the list; never sent to the server. */
  key: string;
  trackType: AudioTrackType;
  name: string;
  assetId: string | null;
  volume: number;
  fadeInSeconds: number;
  fadeOutSeconds: number;
  muted: boolean;
}

export type AudioTrackPatch = Partial<Omit<AudioTrackDraft, "key" | "trackType">>;

let keySeed = 0;
function nextKey(): string {
  keySeed += 1;
  return `audio-new-${keySeed}`;
}

export function draftAudioTracks(saved: readonly TimelineAudioTrack[]): AudioTrackDraft[] {
  return saved.map((track, index) => ({
    key: `audio-${index}-${track.asset_id ?? "none"}`,
    trackType: track.track_type,
    name: track.name,
    assetId: track.asset_id ?? null,
    volume: track.volume,
    fadeInSeconds: track.fade_in_seconds,
    fadeOutSeconds: track.fade_out_seconds,
    muted: track.muted,
  }));
}

/** The `audio_tracks` of an assemble request, in list order. */
export function toAudioTrackItems(tracks: readonly AudioTrackDraft[]): AudioTrackItem[] {
  return tracks.map((track) => ({
    track_type: track.trackType,
    name: track.name,
    asset_id: track.assetId,
    volume: track.volume,
    fade_in_seconds: track.fadeInSeconds,
    fade_out_seconds: track.fadeOutSeconds,
    muted: track.muted,
  }));
}

export function sameAudioTracks(
  a: readonly AudioTrackDraft[],
  b: readonly AudioTrackDraft[],
): boolean {
  return JSON.stringify(toAudioTrackItems(a)) === JSON.stringify(toAudioTrackItems(b));
}

/** Appends a music track with the API defaults, attached to `asset` when given. */
export function addMusicTrack(
  tracks: readonly AudioTrackDraft[],
  asset?: Pick<AssetOut, "id" | "filename">,
): AudioTrackDraft[] {
  return [
    ...tracks,
    {
      key: nextKey(),
      trackType: "music",
      name: asset?.filename || "BGM Track",
      assetId: asset?.id ?? null,
      volume: DEFAULT_TRACK_VOLUME,
      fadeInSeconds: DEFAULT_TRACK_FADE_IN_SECONDS,
      fadeOutSeconds: DEFAULT_TRACK_FADE_OUT_SECONDS,
      muted: false,
    },
  ];
}

export function updateAudioTrack(
  tracks: readonly AudioTrackDraft[],
  key: string,
  patch: AudioTrackPatch,
): AudioTrackDraft[] {
  return tracks.map((track) => (track.key === key ? { ...track, ...patch } : track));
}

export function removeAudioTrack(
  tracks: readonly AudioTrackDraft[],
  key: string,
): AudioTrackDraft[] {
  return tracks.filter((track) => track.key !== key);
}

/** Unmuted tracks without an asset: silent in the export, reported as `audio_track_without_asset`. */
export function tracksWithoutAsset(tracks: readonly AudioTrackDraft[]): AudioTrackDraft[] {
  return tracks.filter((track) => !track.muted && !track.assetId);
}

/** Tracks the exporter mixes (and the preview plays): unmuted, with an asset. */
export function audibleTracks(tracks: readonly AudioTrackDraft[]): AudioTrackDraft[] {
  return tracks.filter((track) => !track.muted && Boolean(track.assetId));
}

export type AudioFieldError = "number" | "volumeRange" | "fadeNegative";

export interface AudioTrackErrors {
  volume?: AudioFieldError;
  fadeIn?: AudioFieldError;
  fadeOut?: AudioFieldError;
}

function isNumber(value: number): boolean {
  return typeof value === "number" && Number.isFinite(value);
}

/** Bounds of AudioTrackItemIn; an empty object means the track can be saved. */
export function validateAudioTrack(track: AudioTrackDraft): AudioTrackErrors {
  const errors: AudioTrackErrors = {};
  if (!isNumber(track.volume)) errors.volume = "number";
  else if (track.volume < 0 || track.volume > MAX_AUDIO_VOLUME) errors.volume = "volumeRange";
  if (!isNumber(track.fadeInSeconds)) errors.fadeIn = "number";
  else if (track.fadeInSeconds < 0) errors.fadeIn = "fadeNegative";
  if (!isNumber(track.fadeOutSeconds)) errors.fadeOut = "number";
  else if (track.fadeOutSeconds < 0) errors.fadeOut = "fadeNegative";
  return errors;
}

export function audioErrorCount(tracks: readonly AudioTrackDraft[]): number {
  return tracks.filter((track) => Object.keys(validateAudioTrack(track)).length > 0).length;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** `_afade_filters`: a fade is at least 0 and at most the segment duration. */
export function clampFade(value: number, duration: number): number {
  if (!isNumber(value) || !isNumber(duration)) return 0;
  return round3(Math.min(Math.max(0, value), Math.max(0, duration)));
}

/** Level multiplier at `time` seconds into a segment of `duration` with afade in/out. */
export function fadeGain(time: number, duration: number, fadeIn: number, fadeOut: number): number {
  if (!isNumber(time) || !isNumber(duration) || duration <= 0) return 0;
  const t = Math.min(Math.max(0, time), duration);
  const fin = clampFade(fadeIn, duration);
  const fout = clampFade(fadeOut, duration);
  let gain = 1;
  if (fin > 0 && t < fin) gain = Math.min(gain, t / fin);
  if (fout > 0 && t > duration - fout) gain = Math.min(gain, (duration - t) / fout);
  return Math.max(0, Math.min(1, gain));
}

/** `volume` clamped like the exporter (0 – 2). */
export function clampVolume(value: number): number {
  return isNumber(value) ? Math.min(MAX_AUDIO_VOLUME, Math.max(0, value)) : 0;
}

/**
 * The element volume for a preview gain: `HTMLMediaElement.volume` stops at 1, so a boost above
 * 100 % plays at full level in the browser (the export applies it).
 */
export function elementVolume(gain: number): number {
  return isNumber(gain) ? Math.min(1, Math.max(0, gain)) : 0;
}

/** Where a looping file is at timeline `time`; the time itself while the length is unknown. */
export function loopPosition(time: number, fileSeconds: number | null | undefined): number {
  if (!fileSeconds || !isNumber(fileSeconds) || fileSeconds <= 0) return Math.max(0, time);
  return round3(Math.max(0, time) % fileSeconds);
}

/** How many times the file plays over the timeline (1 when it is long enough or unknown). */
export function loopCount(timelineSeconds: number, fileSeconds: number | null | undefined): number {
  if (!fileSeconds || !isNumber(fileSeconds) || fileSeconds <= 0) return 1;
  return Math.max(1, Math.ceil(timelineSeconds / fileSeconds - 1e-6));
}

/** Height of one lane row (h-8) plus the gap between rows, in px. */
export const MUSIC_ROW_PX = 32;
export const MUSIC_ROW_GAP_PX = 4;

/** Pixel height of the MUSIC lane for `trackCount` rows (an empty lane keeps one row). */
export function musicLaneHeight(trackCount: number): number {
  const rows = Math.max(1, trackCount);
  return rows * MUSIC_ROW_PX + (rows - 1) * MUSIC_ROW_GAP_PX;
}

export type AudioUploadError = "type" | "size" | "empty";

/**
 * Checks a picked file against the upload allowlist and size limit, and re-labels it with the
 * MIME type the server expects (browsers report `.m4a` as `audio/x-m4a`, `.wav` as
 * `audio/vnd.wave`, …). The server still verifies magic bytes and probes the stream.
 */
export function normalizeAudioUpload(
  file: File,
): { file: File; mime: string } | { error: AudioUploadError } {
  const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
  const type = file.type.toLowerCase();
  const genericType = type === "" || type === "application/octet-stream";
  const mime = MIME_ALIASES[type] ?? (genericType ? EXTENSION_MIME[extension] : undefined);
  if (!mime) return { error: "type" };
  if (file.size <= 0) return { error: "empty" };
  if (file.size > AUDIO_UPLOAD_MAX_BYTES) return { error: "size" };
  // A File built from a Blob references its bytes; nothing is copied.
  const relabelled = file.type === mime ? file : new File([file], file.name, { type: mime });
  return { file: relabelled, mime };
}

export interface ExportAudioSummary {
  /** Unmuted tracks with an asset, mixed by `amix`. */
  musicTracks: number;
  /** "some": a clip source has audio; "unknown": not measured for some clip; "none". */
  clipAudio: "some" | "unknown" | "none";
  /** False when the export carries only silence. */
  mixed: boolean;
}

/** What the exported audio will contain, from the tracks and each clip's `source_has_audio`. */
export function exportAudioSummary(
  tracks: readonly AudioTrackDraft[],
  clipSourceHasAudio: readonly (boolean | null | undefined)[],
): ExportAudioSummary {
  const musicTracks = audibleTracks(tracks).length;
  const clipAudio = clipSourceHasAudio.some((value) => value === true)
    ? "some"
    : clipSourceHasAudio.some((value) => value === null || value === undefined)
      ? "unknown"
      : "none";
  return { musicTracks, clipAudio, mixed: musicTracks > 0 || clipAudio !== "none" };
}

/** One sentence for an `ExportAudioSummary` (`audioSummary.*` strings of timeline-editor). */
export function audioSummaryText(summary: ExportAudioSummary): string {
  if (!summary.mixed) return i18n.t("timeline-editor:audioSummary.silent");
  const parts: string[] = [];
  if (summary.musicTracks > 0) {
    parts.push(i18n.t("timeline-editor:audioSummary.music", { count: summary.musicTracks }));
  }
  if (summary.clipAudio === "some") parts.push(i18n.t("timeline-editor:audioSummary.clipSome"));
  if (summary.clipAudio === "unknown") {
    parts.push(i18n.t("timeline-editor:audioSummary.clipUnknown"));
  }
  return i18n.t("timeline-editor:audioSummary.mixed", { parts: parts.join(" + ") });
}
