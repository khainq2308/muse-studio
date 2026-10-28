import { describe, expect, it } from "vitest";
import {
  AUDIO_UPLOAD_MAX_BYTES,
  MAX_AUDIO_VOLUME,
  addMusicTrack,
  clampFade,
  draftAudioTracks,
  exportAudioSummary,
  fadeGain,
  loopPosition,
  loopCount,
  normalizeAudioUpload,
  sameAudioTracks,
  toAudioTrackItems,
  tracksWithoutAsset,
  updateAudioTrack,
  validateAudioTrack,
  type AudioTrackDraft,
} from "@/features/timeline-editor/audio-tracks";

const SAVED = [
  {
    track_type: "music" as const,
    name: "Theme",
    asset_id: "ast_theme",
    volume: 0.6,
    fade_in_seconds: 0.5,
    fade_out_seconds: 1,
    muted: false,
  },
  {
    track_type: "voice_over" as const,
    name: "VO",
    asset_id: null,
    volume: 1,
    fade_in_seconds: 0,
    fade_out_seconds: 0,
    muted: true,
  },
];

describe("audio track draft", () => {
  it("round-trips the saved tracks unchanged and is not dirty", () => {
    const draft = draftAudioTracks(SAVED);
    expect(draft).toHaveLength(2);
    expect(toAudioTrackItems(draft)).toEqual(SAVED);
    expect(sameAudioTracks(draftAudioTracks(SAVED), draft)).toBe(true);
  });

  it("is dirty after a change, an added track or a removal", () => {
    const saved = draftAudioTracks(SAVED);
    const first = saved[0]!;
    expect(sameAudioTracks(saved, updateAudioTrack(saved, first.key, { volume: 1.5 }))).toBe(false);
    expect(sameAudioTracks(saved, updateAudioTrack(saved, first.key, { muted: true }))).toBe(false);
    expect(sameAudioTracks(saved, addMusicTrack(saved))).toBe(false);
    expect(sameAudioTracks(saved, saved.slice(1))).toBe(false);
  });

  it("adds a music track with the backend defaults, named after a picked asset", () => {
    const [track] = addMusicTrack([], { id: "ast_new", filename: "score.wav" });
    expect(toAudioTrackItems([track!])).toEqual([
      {
        track_type: "music",
        name: "score.wav",
        asset_id: "ast_new",
        volume: 0.8,
        fade_in_seconds: 0.5,
        fade_out_seconds: 1,
        muted: false,
      },
    ]);
    const [blank] = addMusicTrack([]);
    expect(blank?.assetId).toBeNull();
  });

  it("lists unmuted tracks without an asset, exactly like the backend's audio_track_without_asset", () => {
    const draft = draftAudioTracks(SAVED);
    expect(tracksWithoutAsset(draft)).toEqual([]); // the asset-less track is muted
    const unmuted = updateAudioTrack(draft, draft[1]!.key, { muted: false });
    expect(tracksWithoutAsset(unmuted).map((track) => track.name)).toEqual(["VO"]);
  });
});

describe("validateAudioTrack", () => {
  const base = (patch: Partial<AudioTrackDraft>): AudioTrackDraft => ({
    ...draftAudioTracks(SAVED)[0]!,
    ...patch,
  });

  it("accepts the API bounds", () => {
    expect(validateAudioTrack(base({ volume: 0 }))).toEqual({});
    expect(validateAudioTrack(base({ volume: MAX_AUDIO_VOLUME }))).toEqual({});
  });

  it("flags volume outside 0 – 2 and non-numeric or negative fades", () => {
    expect(validateAudioTrack(base({ volume: 2.5 })).volume).toBeTruthy();
    expect(validateAudioTrack(base({ volume: Number.NaN })).volume).toBeTruthy();
    expect(validateAudioTrack(base({ fadeInSeconds: -1 })).fadeIn).toBeTruthy();
    expect(validateAudioTrack(base({ fadeOutSeconds: Number.NaN })).fadeOut).toBeTruthy();
  });
});

describe("fades mirror the exporter's afade clamping", () => {
  it("clamps a fade to the segment it belongs to", () => {
    expect(clampFade(3, 2)).toBe(2);
    expect(clampFade(-1, 2)).toBe(0);
    expect(clampFade(Number.NaN, 2)).toBe(0);
    expect(clampFade(0.25, 2)).toBe(0.25);
  });

  it("ramps in from 0 and out to the end, at full level in between", () => {
    expect(fadeGain(0, 10, 2, 2)).toBe(0);
    expect(fadeGain(1, 10, 2, 2)).toBeCloseTo(0.5);
    expect(fadeGain(5, 10, 2, 2)).toBe(1);
    expect(fadeGain(9, 10, 2, 2)).toBeCloseTo(0.5);
    expect(fadeGain(10, 10, 2, 2)).toBe(0);
    // A fade longer than the segment is shortened to it, never longer.
    expect(fadeGain(2, 4, 99, 0)).toBeCloseTo(0.5);
    expect(fadeGain(1, 10, 0, 0)).toBe(1);
  });
});

describe("looping like -stream_loop -1 + atrim", () => {
  it("wraps the timeline time into a shorter file and counts the repeats", () => {
    expect(loopPosition(1.5, 4)).toBe(1.5);
    expect(loopPosition(5, 4)).toBe(1);
    expect(loopPosition(5, null)).toBe(5);
    expect(loopCount(10, 4)).toBe(3);
    expect(loopCount(10, 12)).toBe(1);
    expect(loopCount(10, null)).toBe(1);
  });
});

describe("normalizeAudioUpload", () => {
  const file = (name: string, type: string, size = 10) => {
    const value = new File([new Uint8Array(1)], name, { type });
    Object.defineProperty(value, "size", { value: size });
    return value;
  };

  it("maps the allowlisted extensions and browser aliases to the MIME types the server accepts", () => {
    expect(normalizeAudioUpload(file("a.mp3", "audio/mpeg"))).toMatchObject({ mime: "audio/mpeg" });
    expect(normalizeAudioUpload(file("a.MP3", ""))).toMatchObject({ mime: "audio/mpeg" });
    expect(normalizeAudioUpload(file("a.wav", "audio/vnd.wave"))).toMatchObject({
      mime: "audio/wav",
    });
    expect(normalizeAudioUpload(file("a.wav", "audio/x-wav"))).toMatchObject({
      mime: "audio/x-wav",
    });
    expect(normalizeAudioUpload(file("a.m4a", "audio/x-m4a"))).toMatchObject({
      mime: "audio/mp4",
    });
    expect(normalizeAudioUpload(file("a.aac", "audio/x-aac"))).toMatchObject({
      mime: "audio/aac",
    });
    const result = normalizeAudioUpload(file("a.m4a", "audio/x-m4a"));
    expect("file" in result && result.file.type).toBe("audio/mp4");
  });

  it("refuses other types and files above the upload limit before sending anything", () => {
    expect(normalizeAudioUpload(file("a.ogg", "audio/ogg"))).toEqual({ error: "type" });
    expect(normalizeAudioUpload(file("a.mp4", "video/mp4"))).toEqual({ error: "type" });
    expect(normalizeAudioUpload(file("a.wav", "audio/wav", AUDIO_UPLOAD_MAX_BYTES + 1))).toEqual({
      error: "size",
    });
    expect(normalizeAudioUpload(file("a.wav", "audio/wav", 0))).toEqual({ error: "empty" });
  });
});

describe("exportAudioSummary", () => {
  const tracks = draftAudioTracks(SAVED);

  it("counts unmuted tracks with an asset and says whether clip audio is mixed", () => {
    expect(exportAudioSummary(tracks, [false, false])).toEqual({
      musicTracks: 1,
      clipAudio: "none",
      mixed: true,
    });
    expect(exportAudioSummary([], [true, false])).toEqual({
      musicTracks: 0,
      clipAudio: "some",
      mixed: true,
    });
    expect(exportAudioSummary([], [null, false])).toEqual({
      musicTracks: 0,
      clipAudio: "unknown",
      mixed: true,
    });
    expect(exportAudioSummary(tracks.slice(1), [false])).toEqual({
      musicTracks: 0,
      clipAudio: "none",
      mixed: false,
    });
  });
});

describe("audioSummaryText", () => {
  it("joins the mixed parts and falls back to the silent sentence", async () => {
    const { audioSummaryText } = await import("@/features/timeline-editor/audio-tracks");
    expect(audioSummaryText({ musicTracks: 2, clipAudio: "unknown", mixed: true })).toBe(
      "âm thanh đã trộn: 2 track nhạc + tiếng của clip nếu nguồn có âm thanh (chưa đo được cho mọi clip)",
    );
    expect(audioSummaryText({ musicTracks: 0, clipAudio: "none", mixed: false })).toMatch(
      /track âm thanh câm/,
    );
  });
});
