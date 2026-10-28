import { describe, expect, it } from "vitest";
import type { DraftClip } from "@/features/timeline-editor/clip-draft";
import {
  buildSequenceClock,
  clampTime,
  clipRange,
  exportFps,
  frameAt,
  frameIndexAt,
  mediaWindow,
  snapToFrame,
  stepFrame,
} from "@/features/timeline-editor/sequence-clock";
import { formatTimecode } from "@/features/timeline-editor/timecode";

function draft(index: number, source: number, overrides: Partial<DraftClip> = {}): DraftClip {
  return {
    key: `clip-${index}`,
    savedPosition: index + 1,
    shotId: `shot-${index + 1}`,
    takeId: `take-${index + 1}`,
    assetId: `asset-${index + 1}`,
    firstFrameAssetId: null,
    lastFrameAssetId: null,
    sourceDurationSeconds: source,
    trimStartSeconds: 0,
    trimEndSeconds: 0,
    transitionType: "hard_cut",
    transitionDurationSeconds: 0,
    gapBeforeSeconds: 0,
    gapSetByUser: false,
    volume: 1,
    fadeInSeconds: 0,
    fadeOutSeconds: 0,
    sourceHasAudio: false,
    ...overrides,
  };
}

const span = (clock: ReturnType<typeof buildSequenceClock>) =>
  clock.segments.map((s) => [s.kind, s.clipIndex, s.start, s.end]);

describe("buildSequenceClock", () => {
  it("lays hard cuts back to back with each clip's trimmed duration", () => {
    const clock = buildSequenceClock(
      [draft(0, 4, { trimStartSeconds: 0.5, trimEndSeconds: 1 }), draft(1, 5)],
      { fps: 24 },
    );
    expect(span(clock)).toEqual([
      ["clip", 0, 0, 2.5],
      ["clip", 1, 2.5, 7.5],
    ]);
    expect(clock.totalSeconds).toBe(7.5);
    expect(clock.frameCount).toBe(180);
  });

  it("fills a gap with black and starts the clip after it", () => {
    const clock = buildSequenceClock([
      draft(0, 4, { gapBeforeSeconds: 1 }),
      draft(1, 3, { gapBeforeSeconds: 2 }),
    ]);
    expect(span(clock)).toEqual([
      ["black", null, 0, 1],
      ["clip", 0, 1, 5],
      ["black", null, 5, 7],
      ["clip", 1, 7, 10],
    ]);
    expect(frameAt(clock, 0.5)).toEqual({ time: 0.5, kind: "black", layers: [] });
    expect(frameAt(clock, 6).kind).toBe("black");
  });

  it("overlaps a cross dissolve and fades the incoming clip in over the outgoing one", () => {
    const clock = buildSequenceClock([
      draft(0, 4),
      draft(1, 5, { transitionType: "cross_dissolve", transitionDurationSeconds: 1 }),
    ]);
    expect(span(clock)).toEqual([
      ["clip", 0, 0, 4],
      ["clip", 1, 3, 8],
    ]);
    expect(clock.totalSeconds).toBe(8);

    expect(frameAt(clock, 2.9).layers).toEqual([{ clipIndex: 0, mediaTime: 2.9, opacity: 1 }]);
    const middle = frameAt(clock, 3.5);
    expect(middle.layers).toEqual([
      { clipIndex: 0, mediaTime: 3.5, opacity: 1 },
      { clipIndex: 1, mediaTime: 0.5, opacity: 0.5 },
    ]);
    expect(frameAt(clock, 4).layers).toEqual([{ clipIndex: 1, mediaTime: 1, opacity: 1 }]);
  });

  it("clamps a dissolve to the exporter's limit and never dissolves across a gap", () => {
    const clamped = buildSequenceClock([
      draft(0, 1),
      draft(1, 5, { transitionType: "cross_dissolve", transitionDurationSeconds: 2 }),
    ]);
    // Limit: min(1, 5) - 0.05 = 0.95 s of overlap, so the clip starts at 0.05 s.
    expect(clamped.clipSegments[1]).toMatchObject({ start: 0.05, dissolveIn: 0.95 });

    const gapped = buildSequenceClock([
      draft(0, 3),
      draft(1, 3, {
        transitionType: "cross_dissolve",
        transitionDurationSeconds: 1,
        gapBeforeSeconds: 1,
      }),
    ]);
    expect(span(gapped)).toEqual([
      ["clip", 0, 0, 3],
      ["black", null, 3, 4],
      ["clip", 1, 4, 7],
    ]);
    expect(gapped.clipSegments[1]!.dissolveIn).toBe(0);
  });

  it("opens with the title card and offsets every clip by its duration", () => {
    const clock = buildSequenceClock([draft(0, 4), draft(1, 2, { gapBeforeSeconds: 1 })], {
      titleSeconds: 2.5,
    });
    expect(span(clock)).toEqual([
      ["title", null, 0, 2.5],
      ["clip", 0, 2.5, 6.5],
      ["black", null, 6.5, 7.5],
      ["clip", 1, 7.5, 9.5],
    ]);
    expect(frameAt(clock, 1).kind).toBe("title");
    expect(frameAt(clock, 2.5).layers).toEqual([{ clipIndex: 0, mediaTime: 0, opacity: 1 }]);
    expect(clipRange(clock, 1)).toEqual({ start: 7.5, end: 9.5 });
  });

  it("starts media at the clip's trim-in", () => {
    const clock = buildSequenceClock([draft(0, 6, { trimStartSeconds: 1.5 })]);
    expect(frameAt(clock, 0).layers[0]!.mediaTime).toBe(1.5);
    expect(frameAt(clock, 2).layers[0]!.mediaTime).toBe(3.5);
  });
});

describe("frames and the end of the timeline", () => {
  const clock = buildSequenceClock([draft(0, 2), draft(1, 1)], { fps: 24 });

  it("clamps the frame rate like the exporter", () => {
    expect(exportFps(60)).toBe(60);
    expect(exportFps(120)).toBe(60);
    expect(exportFps(8)).toBe(12);
    expect(exportFps(29.97)).toBe(29);
    expect(exportFps(undefined)).toBe(24);
  });

  it("rounds times down to whole frames and steps frame by frame", () => {
    expect(frameIndexAt(clock, 1)).toBe(24);
    expect(frameIndexAt(clock, 1.04)).toBe(24);
    expect(frameIndexAt(clock, 1 + 1 / 24)).toBe(25);
    expect(snapToFrame(clock, 1.06)).toBeCloseTo(25 / 24, 9);
    expect(stepFrame(clock, 1, 1)).toBeCloseTo(25 / 24, 9);
    expect(stepFrame(clock, 1, -1)).toBeCloseTo(23 / 24, 9);
    expect(formatTimecode(stepFrame(clock, 1, 1), clock.fps)).toBe("00:00:01:01");
  });

  it("stays between the first and the last frame", () => {
    expect(clock.frameCount).toBe(72);
    expect(stepFrame(clock, 0, -1)).toBe(0);
    expect(stepFrame(clock, 3, 1)).toBeCloseTo(71 / 24, 9);
    expect(clampTime(clock, 99)).toBe(3);
    expect(clampTime(clock, -1)).toBe(0);
  });

  it("shows the last frame of the last clip at and after the end", () => {
    const end = frameAt(clock, 3);
    expect(end.kind).toBe("clip");
    expect(end.layers).toEqual([{ clipIndex: 1, mediaTime: 0.958, opacity: 1 }]);
    expect(frameAt(clock, 10).layers[0]!.clipIndex).toBe(1);
  });

  it("is an empty black sequence without clips", () => {
    const empty = buildSequenceClock([]);
    expect(empty.totalSeconds).toBe(0);
    expect(empty.frameCount).toBe(1);
    expect(frameAt(empty, 0)).toEqual({ time: 0, kind: "black", layers: [] });
  });
});

describe("single-clip preview", () => {
  it("shows only the soloed clip, without the dissolve partner", () => {
    const clock = buildSequenceClock([
      draft(0, 4),
      draft(1, 5, { transitionType: "cross_dissolve", transitionDurationSeconds: 1 }),
    ]);
    expect(frameAt(clock, 3.5, { solo: 1 }).layers).toEqual([
      { clipIndex: 1, mediaTime: 0.5, opacity: 1 },
    ]);
    expect(frameAt(clock, 1, { solo: 1 })).toEqual({ time: 1, kind: "black", layers: [] });
    expect(mediaWindow(clock, 1, { solo: 1 })).toEqual([1]);
  });
});

describe("mediaWindow", () => {
  const clock = buildSequenceClock([
    draft(0, 4),
    draft(1, 4),
    draft(2, 4, { transitionType: "cross_dissolve", transitionDurationSeconds: 1 }),
    draft(3, 4, { gapBeforeSeconds: 3 }),
  ]);

  it("holds the current clip and prefetches the next only near the boundary", () => {
    expect(mediaWindow(clock, 0)).toEqual([0]);
    expect(mediaWindow(clock, 1.99)).toEqual([0]);
    expect(mediaWindow(clock, 2)).toEqual([0, 1]);
  });

  it("holds both clips of a dissolve and nothing more", () => {
    // Clip 2 starts at 7 (dissolving over clip 1 until 8).
    expect(mediaWindow(clock, 5)).toEqual([1, 2]);
    expect(mediaWindow(clock, 7.5)).toEqual([1, 2]);
    expect(mediaWindow(clock, 8.5)).toEqual([2]);
  });

  it("prefetches across a black gap and never holds more than two clips", () => {
    // Clip 2 ends at 11; clip 3 starts after a 3 s gap at 14.
    expect(mediaWindow(clock, 11.5)).toEqual([]);
    expect(mediaWindow(clock, 12)).toEqual([3]);
    for (let t = 0; t <= clock.totalSeconds; t += 0.05) {
      const held = mediaWindow(clock, t);
      expect(held.length).toBeLessThanOrEqual(2);
      if (held.length === 2) expect(held[1]! - held[0]!).toBe(1);
    }
  });
});
