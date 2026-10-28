import { AlertTriangle, Music, Repeat, VolumeX } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useAudioDurationStore } from "@/features/timeline-editor/audio-duration-store";
import {
  loopCount,
  musicLaneHeight,
  type AudioTrackDraft,
} from "@/features/timeline-editor/audio-tracks";
import { cn } from "@/lib/utils";

interface MusicLaneProps {
  tracks: readonly AudioTrackDraft[];
  /** Sequence length, title card included: every track spans it (export rule). */
  totalSeconds: number;
  pixelsPerSecond: number;
  widthPx: number;
}

/**
 * The MUSIC lane: one block per track from 00:00 (the title card included) to the end of the
 * sequence, like the exporter lays it out. Where the file is shorter than the sequence and its
 * length is known in this session, the loop points are marked. Muted and file-less tracks are
 * shown as such.
 */
export function MusicLane({ tracks, totalSeconds, pixelsPerSecond, widthPx }: MusicLaneProps) {
  const { t } = useTranslation("timeline-editor");
  const durations = useAudioDurationStore((state) => state.byAssetId);

  return (
    <div
      data-testid="timeline-music-lane"
      className="space-y-1"
      style={{ width: widthPx, height: musicLaneHeight(tracks.length) }}
    >
      {tracks.length === 0 ? (
        <div className="flex h-8 items-center gap-2 truncate rounded-lg border border-dashed border-border px-3 text-xs text-muted-foreground">
          <Music className="size-3.5 shrink-0" aria-hidden="true" />
          {t("timeline.noMusic")}
        </div>
      ) : (
        tracks.map((track) => {
          const fileSeconds = track.assetId ? durations[track.assetId] : undefined;
          const loops = loopCount(totalSeconds, fileSeconds);
          const noAsset = !track.assetId;
          const loopMarks =
            fileSeconds && loops > 1
              ? Array.from({ length: loops - 1 }, (_value, index) => (index + 1) * fileSeconds)
              : [];
          return (
            <div
              key={track.key}
              data-testid="timeline-music-track"
              data-muted={track.muted ? "true" : "false"}
              title={t("timeline.musicSpan", { name: track.name })}
              className={cn(
                "relative flex h-8 items-center gap-2 overflow-hidden rounded-lg border px-3 text-xs",
                noAsset
                  ? "border-dashed border-warning/60 text-warning"
                  : "border-primary/40 bg-primary/15 text-foreground",
                track.muted && "border-dashed bg-transparent text-muted-foreground opacity-60",
              )}
            >
              {loopMarks.map((seconds) => (
                <span
                  key={seconds}
                  data-testid="timeline-music-loop"
                  aria-hidden="true"
                  className="absolute inset-y-1 border-l border-dashed border-current opacity-50"
                  style={{ left: seconds * pixelsPerSecond }}
                />
              ))}
              {track.muted ? (
                <VolumeX className="size-3.5 shrink-0" aria-hidden="true" />
              ) : noAsset ? (
                <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
              ) : (
                <Music className="size-3.5 shrink-0" aria-hidden="true" />
              )}
              <span className={cn("truncate", track.muted && "line-through")}>{track.name}</span>
              {track.muted && <span className="shrink-0">· {t("timeline.musicMuted")}</span>}
              {noAsset && !track.muted && (
                <span className="shrink-0">· {t("timeline.musicNoAsset")}</span>
              )}
              {loops > 1 && (
                <span className="flex shrink-0 items-center gap-1">
                  <Repeat className="size-3" aria-hidden="true" />
                  {t("timeline.musicLoops", { count: loops })}
                </span>
              )}
            </div>
          );
        })
      )}
    </div>
  );
}
