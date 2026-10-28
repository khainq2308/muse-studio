import { describe, expect, it } from "vitest";
import type { TimelineSequence } from "@/features/timeline-editor/api";
import { skippedExportFeatures } from "@/features/timeline-editor/export-options";

type Track = TimelineSequence["manifest"]["audio_tracks"][number];

function timeline(tracks: Track[], subtitles = false, titleSeconds = 0): TimelineSequence {
  return {
    sequence_id: "seq_1",
    name: "Cut",
    aspect_ratio: "16:9",
    fps: 24,
    resolution: "1920x1080",
    total_duration_seconds: 4,
    warnings: [],
    manifest: {
      sequence_id: "seq_1",
      project_id: "p1",
      aspect_ratio: "16:9",
      fps: 24,
      resolution: "1920x1080",
      total_duration_seconds: 4,
      title_card: titleSeconds ? { title: "T", duration_seconds: titleSeconds } : {},
      subtitle_format: "srt",
      has_subtitles: subtitles,
      subtitle_content: subtitles ? "1\n00:00:00,000 --> 00:00:01,000\nHi" : "",
      video_clips: [],
      audio_tracks: tracks,
    },
  };
}

const track = (patch: Partial<Track>): Track => ({
  track_type: "music",
  name: "Theme",
  asset_id: "ast_1",
  volume: 0.8,
  fade_in_seconds: 0.5,
  fade_out_seconds: 1,
  muted: false,
  ...patch,
});

describe("skippedExportFeatures mirrors the backend's unsupported_features", () => {
  it("reports nothing when every track has a file (title card, subtitles and audio are rendered)", () => {
    expect(skippedExportFeatures(timeline([], true, 2))).toEqual([]);
    expect(skippedExportFeatures(timeline([track({})]))).toEqual([]);
  });

  it("reports audio_track_without_asset only for an unmuted track without a file", () => {
    expect(skippedExportFeatures(timeline([track({ asset_id: null })]))).toEqual([
      "audio_track_without_asset",
    ]);
    expect(skippedExportFeatures(timeline([track({ asset_id: null, muted: true })]))).toEqual([]);
  });
});
