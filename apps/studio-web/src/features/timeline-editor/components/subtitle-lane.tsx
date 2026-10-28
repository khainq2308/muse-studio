import { Subtitles } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { SubtitleCue } from "@/features/timeline-editor/subtitles";
import { formatTimecode } from "@/features/timeline-editor/timecode";

interface SubtitleLaneProps {
  /** Cues on the sequence timeline (shifted by the title card) that start before its end. */
  cues: readonly SubtitleCue[];
  /** Sequence end; a cue running past it is drawn up to it. */
  endSeconds: number;
  pixelsPerSecond: number;
  widthPx: number;
  /** Moves the playhead to a cue (click / Enter). */
  onSeek: (seconds: number) => void;
  /** The cue under the pointer or keyboard focus, for the readout under the tracks. */
  onActiveCueChange: (cue: SubtitleCue | null) => void;
}

const MIN_CUE_WIDTH_PX = 6;

/**
 * The SUBTITLES lane: one block per cue at the time it appears in the exported MP4 (the exporter
 * embeds the SRT / WebVTT as `mov_text` offset by the title card). Each cue is a button: its
 * accessible name and tooltip carry the text, and it moves the playhead to the cue.
 */
export function SubtitleLane({
  cues,
  endSeconds,
  pixelsPerSecond,
  widthPx,
  onSeek,
  onActiveCueChange,
}: SubtitleLaneProps) {
  const { t } = useTranslation("timeline-editor");
  return (
    <ol
      data-testid="timeline-subtitle-lane"
      aria-label={t("timeline.subtitleLane", { count: cues.length })}
      className="relative h-8 rounded-lg border border-dashed border-border"
      style={{ width: widthPx }}
    >
      {cues.map((cue, index) => {
        const end = Math.min(cue.end, Math.max(endSeconds, cue.start));
        const label = t("timeline.subtitleCueAria", {
          start: formatTimecode(cue.start),
          end: formatTimecode(cue.end),
          text: cue.text.replace(/\n/g, " "),
        });
        return (
          <li
            key={`${cue.start}-${index}`}
            className="absolute inset-y-0.5"
            style={{
              left: cue.start * pixelsPerSecond,
              width: Math.max(MIN_CUE_WIDTH_PX, (end - cue.start) * pixelsPerSecond),
            }}
          >
            <button
              type="button"
              data-testid="timeline-subtitle-cue"
              data-start={String(cue.start)}
              data-end={String(cue.end)}
              aria-label={label}
              title={cue.text}
              onClick={() => onSeek(cue.start)}
              onMouseEnter={() => onActiveCueChange(cue)}
              onMouseLeave={() => onActiveCueChange(null)}
              onFocus={() => onActiveCueChange(cue)}
              onBlur={() => onActiveCueChange(null)}
              className="flex size-full min-w-0 items-center gap-1 overflow-hidden rounded-md border border-foreground/25 bg-secondary px-1.5 text-left text-xs text-foreground hover:border-foreground/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <Subtitles className="size-3 shrink-0 opacity-70" aria-hidden="true" />
              <span className="truncate">{cue.text.replace(/\n/g, " ")}</span>
            </button>
          </li>
        );
      })}
    </ol>
  );
}
