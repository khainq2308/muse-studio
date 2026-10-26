import { describe, expect, it } from "vitest";
import {
  cuesAt,
  parseSubtitles,
  parseTimestamp,
  shiftCues,
} from "@/features/timeline-editor/subtitles";

describe("parseTimestamp", () => {
  it.each([
    ["00:00:01,500", 1.5],
    ["00:01:02.250", 62.25],
    ["01:00:00,000", 3600],
    ["02:03.5", 123.5],
    ["10:00:00.1", 36000.1],
  ])("reads %s", (value, seconds) => {
    expect(parseTimestamp(value)).toBeCloseTo(seconds, 6);
  });

  it.each(["", "1.5", "00:61:00,000", "00:00:75,000", "aa:bb:cc,ddd", "00:00:01,5000"])(
    "rejects %s",
    (value) => {
      expect(parseTimestamp(value)).toBeNull();
    },
  );
});

describe("parseSubtitles (SRT)", () => {
  it("reads numbered cues, multi-line text and CRLF line endings", () => {
    const srt =
      "\uFEFF1\r\n00:00:01,000 --> 00:00:03,500\r\nHello there\r\nGeneral Kenobi\r\n\r\n" +
      "2\r\n00:00:04,000 --> 00:00:05,000\r\n<i>Second</i> line\r\n";
    expect(parseSubtitles(srt, "srt")).toEqual({
      cues: [
        { start: 1, end: 3.5, text: "Hello there\nGeneral Kenobi" },
        { start: 4, end: 5, text: "Second line" },
      ],
      skipped: 0,
    });
  });

  it("skips malformed blocks and counts them without dropping the valid ones", () => {
    const srt = [
      "1\n00:00:01,000 --> 00:00:02,000\nGood",
      "2\nnot a timing line\nBad",
      "3\n00:00:05,000 --> 00:00:04,000\nEnds before it starts",
      "4\n00:00:06,000 --> 00:00:07,000",
      "just some stray text",
      "5\n00:00:08,000 --> 00:00:09,000\nAlso good",
    ].join("\n\n");
    const parsed = parseSubtitles(srt, "srt");
    expect(parsed.cues.map((cue) => cue.text)).toEqual(["Good", "Also good"]);
    expect(parsed.skipped).toBe(4);
  });

  it("sorts cues by start time and ignores trailing whitespace", () => {
    const srt = "2\n00:00:05,000 --> 00:00:06,000\nB\n\n1\n00:00:01,000 --> 00:00:02,000\nA\n\n\n";
    expect(parseSubtitles(srt, "srt").cues.map((cue) => cue.text)).toEqual(["A", "B"]);
  });

  it("returns nothing for empty content", () => {
    expect(parseSubtitles("   \n", "srt")).toEqual({ cues: [], skipped: 0 });
  });
});

describe("parseSubtitles (WebVTT)", () => {
  it("skips the header, NOTE/STYLE blocks and cue settings; keeps identifiers out of the text", () => {
    const vtt = [
      "WEBVTT - Opening scene",
      "NOTE written by hand\nsecond note line",
      "STYLE\n::cue { color: lime }",
      "intro\n00:01.000 --> 00:03.000 align:start line:90%\nWelcome\n<b>aboard</b>",
      "00:00:04.000 --> 00:00:06.000\nNo identifier",
    ].join("\n\n");
    expect(parseSubtitles(vtt, "vtt")).toEqual({
      cues: [
        { start: 1, end: 3, text: "Welcome\naboard" },
        { start: 4, end: 6, text: "No identifier" },
      ],
      skipped: 0,
    });
  });

  it("treats a header-less file leniently and still skips malformed cues", () => {
    const vtt = "00:00:01.000 --> 00:00:02.000\nOne\n\n00:00:xx.000 --> 00:00:03.000\nBroken";
    const parsed = parseSubtitles(vtt, "vtt");
    expect(parsed.cues).toEqual([{ start: 1, end: 2, text: "One" }]);
    expect(parsed.skipped).toBe(1);
  });
});

describe("cue timing helpers", () => {
  const cues = [
    { start: 1, end: 3, text: "A" },
    { start: 2.5, end: 4, text: "B" },
  ];

  it("shifts cues by the title card, as the exporter's -itsoffset does", () => {
    expect(shiftCues(cues, 2)).toEqual([
      { start: 3, end: 5, text: "A" },
      { start: 4.5, end: 6, text: "B" },
    ]);
    expect(shiftCues(cues, 0)).toEqual(cues);
  });

  it("finds the cues on screen at a time (start inclusive, end exclusive)", () => {
    expect(cuesAt(cues, 0.5)).toEqual([]);
    expect(cuesAt(cues, 1).map((cue) => cue.text)).toEqual(["A"]);
    expect(cuesAt(cues, 2.75).map((cue) => cue.text)).toEqual(["A", "B"]);
    expect(cuesAt(cues, 3).map((cue) => cue.text)).toEqual(["B"]);
    expect(cuesAt(cues, 4)).toEqual([]);
  });
});
