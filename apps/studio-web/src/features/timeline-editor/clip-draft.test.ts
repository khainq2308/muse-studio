import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api/client";
import type { TimelineSequence } from "@/features/timeline-editor/api";
import {
  clipErrorFromApi,
  clipPosterAssetId,
  draftFromClips,
  isDraftDirty,
  layoutClips,
  moveClip,
  removeClip,
  toCustomClips,
  updateClip,
  validateClip,
  validateDraft,
} from "@/features/timeline-editor/clip-draft";

type Clip = TimelineSequence["manifest"]["video_clips"][number];

function clip(index: number, start: number, duration: number, overrides: Partial<Clip> = {}): Clip {
  return {
    order_index: index + 1,
    shot_id: `shot-${index + 1}`,
    take_id: `take-${index + 1}`,
    asset_id: `asset-${index + 1}`,
    start_time_seconds: start,
    source_duration_seconds: duration,
    trim_start_seconds: 0,
    trim_end_seconds: 0,
    effective_duration_seconds: duration,
    transition_type: "hard_cut",
    transition_duration_seconds: 0,
    volume: 1,
    fade_in_seconds: 0,
    fade_out_seconds: 0,
    ...overrides,
  };
}

const THREE = [clip(0, 0, 4), clip(1, 4, 5), clip(2, 9, 4)];

describe("clip poster", () => {
  it("prefers the first frame and falls back to the last frame, then to nothing", () => {
    expect(clipPosterAssetId({ first_frame_asset_id: "f", last_frame_asset_id: "l" })).toBe("f");
    expect(clipPosterAssetId({ first_frame_asset_id: null, last_frame_asset_id: "l" })).toBe("l");
    expect(clipPosterAssetId({ last_frame_asset_id: "l" })).toBe("l");
    expect(clipPosterAssetId({ first_frame_asset_id: null, last_frame_asset_id: null })).toBeNull();
  });

  it("keeps both persisted frames on the draft clip", () => {
    const { clips } = draftFromClips([
      clip(0, 0, 4, { first_frame_asset_id: "f", last_frame_asset_id: "l" }),
      clip(1, 4, 4),
    ]);
    expect(clips[0]).toMatchObject({ firstFrameAssetId: "f", lastFrameAssetId: "l" });
    expect(clips[1]).toMatchObject({ firstFrameAssetId: null, lastFrameAssetId: null });
  });
});

describe("draftFromClips", () => {
  it("orders by order_index and treats back-to-back clips as sequential placement", () => {
    const { clips, normalizedOverlaps } = draftFromClips([THREE[2]!, THREE[0]!, THREE[1]!]);
    expect(clips.map((c) => c.shotId)).toEqual(["shot-1", "shot-2", "shot-3"]);
    expect(clips.map((c) => c.gapBeforeSeconds)).toEqual([0, 0, 0]);
    expect(normalizedOverlaps).toEqual([]);
    expect(toCustomClips(clips).map((c) => c.start_time_seconds)).toEqual([null, null, null]);
  });

  it("recovers an explicit gap and a sequential cross dissolve from absolute starts", () => {
    const { clips } = draftFromClips([
      clip(0, 0, 4),
      // Starts 2 s after clip 1 ends: a black gap.
      clip(1, 6, 5),
      // Starts 1 s before clip 2 ends with a 1 s dissolve: sequential placement.
      clip(2, 10, 4, { transition_type: "cross_dissolve", transition_duration_seconds: 1 }),
    ]);
    expect(clips.map((c) => c.gapBeforeSeconds)).toEqual([0, 2, 0]);
    expect(layoutClips(clips).layouts.map((l) => l.startSeconds)).toEqual([0, 6, 10]);
    expect(toCustomClips(clips).map((c) => c.start_time_seconds)).toEqual([null, 6, null]);
  });

  it("flags a saved overlap that the exporter would refuse", () => {
    const { clips, normalizedOverlaps } = draftFromClips([clip(0, 0, 4), clip(1, 3, 5)]);
    expect(normalizedOverlaps).toEqual([2]);
    expect(layoutClips(clips).layouts[1]!.startSeconds).toBe(4);
  });
});

describe("layout and serialization", () => {
  it("shifts later clips when an earlier clip is trimmed and renumbers order_index", () => {
    const saved = draftFromClips(THREE).clips;
    const edited = updateClip(saved, saved[0]!.key, { trimStartSeconds: 1, trimEndSeconds: 0.5 });
    const { layouts, totalSeconds } = layoutClips(edited);
    expect(layouts.map((l) => l.startSeconds)).toEqual([0, 2.5, 7.5]);
    expect(totalSeconds).toBe(11.5);
    const body = toCustomClips(edited);
    expect(body.map((c) => c.order_index)).toEqual([1, 2, 3]);
    expect(body[0]).toMatchObject({ trim_start_seconds: 1, trim_end_seconds: 0.5 });
    expect(isDraftDirty(saved, edited)).toBe(true);
    expect(isDraftDirty(saved, saved)).toBe(false);
  });

  it("always serializes the first clip as a hard cut with no dissolve", () => {
    const saved = draftFromClips(THREE).clips;
    const withDissolve = updateClip(saved, saved[1]!.key, {
      transitionType: "cross_dissolve",
      transitionDurationSeconds: 1,
    });
    const moved = moveClip(withDissolve, 1, 0);
    expect(toCustomClips(moved)[0]).toMatchObject({
      transition_type: "hard_cut",
      transition_duration_seconds: 0,
    });
    expect(validateDraft(moved)[0]).toEqual({});
  });

  it("drops an inherited gap when a clip moves but keeps a gap the user typed", () => {
    const saved = draftFromClips([clip(0, 0, 4), clip(1, 6, 5), clip(2, 11, 4)]).clips;
    expect(saved[1]!.gapBeforeSeconds).toBe(2);
    expect(moveClip(saved, 1, 2)[2]!.gapBeforeSeconds).toBe(0);

    const typed = updateClip(saved, saved[2]!.key, { gapBeforeSeconds: 1.5 });
    const moved = moveClip(typed, 2, 0);
    expect(moved[0]!.gapBeforeSeconds).toBe(1.5);
    expect(toCustomClips(moved)[0]!.start_time_seconds).toBe(1.5);
  });

  it("removes a clip by key", () => {
    const saved = draftFromClips(THREE).clips;
    expect(removeClip(saved, saved[1]!.key).map((c) => c.shotId)).toEqual(["shot-1", "shot-3"]);
  });
});

describe("validateClip", () => {
  const saved = draftFromClips(THREE).clips;

  it("blocks trims that consume the source duration", () => {
    const edited = updateClip(saved, saved[0]!.key, { trimStartSeconds: 2, trimEndSeconds: 2 });
    expect(validateClip(edited, 0).trims).toMatch(/chừa lại ít nhất 0.1 s của nguồn 4 s/);
  });

  it("rejects empty, negative and out-of-range trims", () => {
    const edited = updateClip(saved, saved[0]!.key, {
      trimStartSeconds: Number.NaN,
      trimEndSeconds: -1,
    });
    const errors = validateClip(edited, 0);
    expect(errors.trimStart).toMatch(/Nhập số giây/);
    expect(errors.trimEnd).toMatch(/khoảng 0 đến 600/);
  });

  it("bounds the dissolve by 5 s and by both neighbouring clips", () => {
    const tooLong = updateClip(saved, saved[1]!.key, {
      transitionType: "cross_dissolve",
      transitionDurationSeconds: 4,
    });
    expect(validateClip(tooLong, 1).transition).toMatch(/ngắn hơn clip này và clip trước/);
    const overFive = updateClip(saved, saved[1]!.key, {
      transitionType: "cross_dissolve",
      transitionDurationSeconds: 6,
    });
    expect(validateClip(overFive, 1).transition).toMatch(/tối đa 5 s/);
    const ok = updateClip(saved, saved[1]!.key, {
      transitionType: "cross_dissolve",
      transitionDurationSeconds: 1,
    });
    expect(validateClip(ok, 1)).toEqual({});
  });

  it("rejects a dissolve across a gap and tiny gaps", () => {
    const dissolve = updateClip(saved, saved[1]!.key, {
      transitionType: "cross_dissolve",
      transitionDurationSeconds: 1,
    });
    const withGap = updateClip(dissolve, saved[1]!.key, { gapBeforeSeconds: 1 });
    expect(validateClip(withGap, 1).transition).toMatch(/nối liền clip trước/);
    const tiny = updateClip(saved, saved[2]!.key, { gapBeforeSeconds: 0.05 });
    expect(validateClip(tiny, 2).gap).toMatch(/ít nhất 0.1 s/);
  });
});

describe("clipErrorFromApi", () => {
  it("maps an ownership 422 string to the clip position", () => {
    const error = new ApiError({
      status: 422,
      detail: "custom_clips[1]: take_id không thuộc shot_id đã chọn.",
    });
    expect(clipErrorFromApi(error)).toEqual({
      index: 1,
      message: "take_id không thuộc shot_id đã chọn.",
    });
  });

  it("maps a Pydantic validation item to the clip position", () => {
    const error = new ApiError({
      status: 422,
      detail: [{ loc: ["body", "custom_clips", 2], msg: "Value error, trims too long" }],
    });
    expect(clipErrorFromApi(error)).toEqual({ index: 2, message: "Value error, trims too long" });
  });

  it("ignores unrelated errors", () => {
    expect(clipErrorFromApi(new ApiError({ status: 422, detail: "Project has no shots" }))).toBe(
      null,
    );
    expect(clipErrorFromApi(new ApiError({ status: 500, detail: "custom_clips[0]: x" }))).toBe(
      null,
    );
  });
});

describe("clip audio round-trip", () => {
  it("sends each clip's saved volume and fades back unchanged, through edits and reorders", () => {
    const saved = [
      clip(0, 0, 4, { volume: 0.4, fade_in_seconds: 0.5, fade_out_seconds: 1.25 }),
      clip(1, 4, 5, { volume: 1.6, fade_in_seconds: 0, fade_out_seconds: 2 }),
      clip(2, 9, 4),
    ];
    const { clips } = draftFromClips(saved);
    const audio = (items: ReturnType<typeof toCustomClips>) =>
      items.map((c) => [c.shot_id, c.volume, c.fade_in_seconds, c.fade_out_seconds]);

    expect(audio(toCustomClips(clips))).toEqual([
      ["shot-1", 0.4, 0.5, 1.25],
      ["shot-2", 1.6, 0, 2],
      ["shot-3", 1, 0, 0],
    ]);

    const edited = moveClip(updateClip(clips, clips[0]!.key, { trimStartSeconds: 1 }), 0, 2);
    expect(audio(toCustomClips(edited))).toEqual([
      ["shot-2", 1.6, 0, 2],
      ["shot-3", 1, 0, 0],
      ["shot-1", 0.4, 0.5, 1.25],
    ]);
    // Loading the saved clips again is not an edit.
    expect(isDraftDirty(clips, draftFromClips(saved).clips)).toBe(false);
  });
});

describe("clip audio (volume and fades)", () => {
  it("keeps the measured source_has_audio on the draft (null when unknown)", () => {
    const { clips } = draftFromClips([
      clip(0, 0, 4, { source_has_audio: true }),
      clip(1, 4, 4, { source_has_audio: false }),
      clip(2, 8, 4),
    ]);
    expect(clips.map((c) => c.sourceHasAudio)).toEqual([true, false, null]);
  });

  it("edits volume and fades and sends them, fades clamped to the trimmed clip like the exporter", () => {
    const { clips } = draftFromClips([clip(0, 0, 4)]);
    const key = clips[0]!.key;
    const edited = updateClip(clips, key, { volume: 1.5, fadeInSeconds: 1, fadeOutSeconds: 3 });
    expect(isDraftDirty(clips, edited)).toBe(true);
    expect(toCustomClips(edited)[0]).toMatchObject({
      volume: 1.5,
      fade_in_seconds: 1,
      fade_out_seconds: 3,
    });
    // Trimming to 2 s shortens a 3 s fade-out to the clip length, as afade would.
    const trimmed = updateClip(edited, key, { trimEndSeconds: 2 });
    expect(toCustomClips(trimmed)[0]).toMatchObject({ fade_in_seconds: 1, fade_out_seconds: 2 });
    expect(validateClip(trimmed, 0)).toEqual({});
  });

  it("flags values the API refuses", () => {
    const { clips } = draftFromClips([clip(0, 0, 20)]);
    const key = clips[0]!.key;
    expect(validateClip(updateClip(clips, key, { volume: 2.5 }), 0).volume).toBeTruthy();
    expect(validateClip(updateClip(clips, key, { volume: Number.NaN }), 0).volume).toBeTruthy();
    expect(validateClip(updateClip(clips, key, { fadeInSeconds: -1 }), 0).fadeIn).toBeTruthy();
    expect(validateClip(updateClip(clips, key, { fadeOutSeconds: 11 }), 0).fadeOut).toBeTruthy();
    expect(
      validateClip(updateClip(clips, key, { fadeOutSeconds: Number.NaN }), 0).fadeOut,
    ).toBeTruthy();
    expect(validateClip(updateClip(clips, key, { volume: 0, fadeInSeconds: 10 }), 0)).toEqual({});
  });
});
