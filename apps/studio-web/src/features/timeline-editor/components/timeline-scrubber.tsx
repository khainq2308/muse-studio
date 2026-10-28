import type { KeyboardEvent, PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { usePlayhead, type PlayheadStore } from "@/features/timeline-editor/playhead-store";
import {
  clampTime,
  frameTime,
  snapToFrame,
  stepFrame,
  type SequenceClock,
} from "@/features/timeline-editor/sequence-clock";
import { formatTimecode } from "@/features/timeline-editor/timecode";

interface TimelineScrubberProps {
  clock: SequenceClock;
  playhead: PlayheadStore;
  pixelsPerSecond: number;
  /** Width of the sequence on the track, in pixels. */
  widthPx: number;
}

/**
 * The ruler's seek surface and the playhead line across every lane. Clicking the ruler seeks,
 * dragging along it scrubs (the playhead head sits on the ruler), and as a slider it steps one
 * frame with ←/→, one second with PageUp/PageDown, and jumps with Home/End.
 */
export function TimelineScrubber({
  clock,
  playhead,
  pixelsPerSecond,
  widthPx,
}: TimelineScrubberProps) {
  const { t } = useTranslation("timeline-editor");
  const time = clampTime(clock, usePlayhead(playhead));
  const scale = pixelsPerSecond > 0 ? pixelsPerSecond : 1;

  const seekToPointer = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const seconds = clampTime(clock, (event.clientX - rect.left) / scale);
    playhead.set(snapToFrame(clock, seconds));
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    seekToPointer(event);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) seekToPointer(event);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const current = playhead.get();
    const moves: Record<string, () => number> = {
      ArrowLeft: () => stepFrame(clock, current, -1),
      ArrowDown: () => stepFrame(clock, current, -1),
      ArrowRight: () => stepFrame(clock, current, 1),
      ArrowUp: () => stepFrame(clock, current, 1),
      PageDown: () => stepFrame(clock, current, -clock.fps),
      PageUp: () => stepFrame(clock, current, clock.fps),
      Home: () => 0,
      End: () => frameTime(clock, clock.frameCount - 1),
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    playhead.set(move());
  };

  return (
    <>
      <div
        role="slider"
        tabIndex={0}
        aria-label={t("player.scrub")}
        aria-valuemin={0}
        aria-valuemax={clock.totalSeconds}
        aria-valuenow={Math.round(time * 1000) / 1000}
        aria-valuetext={formatTimecode(time, clock.fps)}
        data-testid="timeline-scrubber"
        className="absolute top-0 left-0 z-30 h-5 cursor-ew-resize touch-none rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        style={{ width: Math.max(widthPx, 1) }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onKeyDown={onKeyDown}
      />
      <div
        aria-hidden="true"
        data-testid="timeline-playhead"
        className="pointer-events-none absolute inset-y-0 z-20 w-0.5 bg-primary"
        style={{ left: time * scale }}
      >
        <span className="absolute -top-0.5 -left-[5px] border-x-[6px] border-t-[7px] border-x-transparent border-t-primary" />
      </div>
    </>
  );
}
