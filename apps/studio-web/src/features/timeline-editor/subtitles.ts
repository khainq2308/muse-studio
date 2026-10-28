/**
 * Subtitle cues for the Edit stage: parses the SRT / WebVTT text stored with a sequence so the
 * lane and the player show what the export embeds. The exporter (`build_export_plan` in
 * apps/orchestrator/muse_orchestrator/services/timeline_service.py) passes the file to FFmpeg as
 * a `mov_text` track with `-itsoffset <title card seconds>`, so cue times are relative to the
 * first clip and every cue is shifted by the title card on the sequence timeline.
 *
 * The parser is deliberately lenient (comma or dot before milliseconds, optional hours, optional
 * cue number / identifier, cue settings after the end time) and skips what it cannot read rather
 * than failing: FFmpeg remains the reference for what is actually embedded. UI-only; not an API
 * contract.
 */

export type SubtitleFormat = "srt" | "vtt";

export interface SubtitleCue {
  /** Seconds. */
  start: number;
  /** Seconds, exclusive. */
  end: number;
  /** Plain text (markup removed); lines joined with "\n". */
  text: string;
}

export interface ParsedSubtitles {
  cues: SubtitleCue[];
  /** Blocks that looked like cues but could not be read (bad timing, empty text, stray text). */
  skipped: number;
}

// [hours:]minutes:seconds(,|.)fraction — minutes and seconds two digits below 60.
const TIMESTAMP_RE = /^(?:(\d+):)?([0-5]?\d):([0-5]\d)[,.](\d{1,3})$/;
const TIMING_RE = /^(\S+)\s+-->\s+(\S+)(?:\s+.*)?$/;
const VTT_SKIPPED_BLOCKS = /^(?:NOTE|STYLE|REGION)(?:\s|$)/;
const ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&nbsp;": " ",
  "&lrm;": "",
  "&rlm;": "",
};

/** Seconds of an SRT / WebVTT timestamp, or null when it is not one. */
export function parseTimestamp(value: string): number | null {
  const match = TIMESTAMP_RE.exec(value.trim());
  if (!match) return null;
  const [, hours, minutes, seconds, fraction] = match;
  const total =
    Number(hours ?? 0) * 3600 +
    Number(minutes) * 60 +
    Number(seconds) +
    Number(fraction) / 10 ** fraction!.length;
  return Number.isFinite(total) ? total : null;
}

function plainText(lines: readonly string[]): string {
  return lines
    .map((line) =>
      line
        .replace(/<[^>]*>/g, "")
        .replace(/\{\\[^}]*\}/g, "")
        .replace(/&(?:amp|lt|gt|nbsp|lrm|rlm);/g, (entity) => ENTITIES[entity] ?? entity)
        .trim(),
    )
    .filter((line) => line.length > 0)
    .join("\n");
}

/** Cues of an SRT or WebVTT document, sorted by start time. */
export function parseSubtitles(content: string, format: SubtitleFormat | string): ParsedSubtitles {
  const normalized = content.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const blocks = normalized
    .split(/\n[ \t]*\n/)
    .map((block) => block.replace(/^\n+|\s+$/g, ""))
    .filter((block) => block.trim().length > 0);
  const isVtt = format === "vtt" || format === "webvtt";
  const cues: SubtitleCue[] = [];
  let skipped = 0;

  blocks.forEach((block, index) => {
    if (isVtt && index === 0 && /^WEBVTT(?:\s|$)/.test(block)) return;
    if (isVtt && VTT_SKIPPED_BLOCKS.test(block)) return;
    const lines = block.split("\n");
    // The timing line is first, or second after a cue number (SRT) / identifier (WebVTT).
    const timingIndex = lines.findIndex((line) => line.includes("-->"));
    if (timingIndex < 0 || timingIndex > 1) {
      skipped += 1;
      return;
    }
    const timing = TIMING_RE.exec(lines[timingIndex]!.trim());
    const start = timing ? parseTimestamp(timing[1]!) : null;
    const end = timing ? parseTimestamp(timing[2]!) : null;
    const text = plainText(lines.slice(timingIndex + 1));
    if (start === null || end === null || end <= start || !text) {
      skipped += 1;
      return;
    }
    cues.push({ start, end, text });
  });

  cues.sort((a, b) => a.start - b.start || a.end - b.end);
  return { cues, skipped };
}

/** Cues moved by `offset` seconds (the title card duration on the sequence timeline). */
export function shiftCues(cues: readonly SubtitleCue[], offset: number): SubtitleCue[] {
  if (!offset) return cues.slice();
  return cues.map((cue) => ({ ...cue, start: cue.start + offset, end: cue.end + offset }));
}

/** Cues on screen at `time` (start inclusive, end exclusive), in start order. */
export function cuesAt(cues: readonly SubtitleCue[], time: number): SubtitleCue[] {
  return cues.filter((cue) => cue.start <= time && time < cue.end);
}
