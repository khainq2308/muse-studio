import { ImageIcon, Play } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { TakeMedia } from "@/components/shared/take-media";
import { Button } from "@/components/ui/button";
import type { DraftClip } from "@/features/timeline-editor/clip-draft";
import { formatTimecode } from "@/features/timeline-editor/timecode";
import { useMediaAspect } from "@/lib/media/aspect";
import { cn } from "@/lib/utils";

const FRAME_MAX_BYTES = 20 * 1024 * 1024;
const VIDEO_MAX_BYTES = 200 * 1024 * 1024;

interface ClipViewerProps {
  clip: DraftClip | null;
  index: number;
  startSeconds: number;
  fps: number | undefined;
  /** The clip's shot frame, known only while the clip's take is the shot's selected take. */
  frameAssetId: string | null;
}

/**
 * The selected clip, large. The still is its take's last frame; Play loads the clip's whole
 * source video on request (there is no trimmed preview before export).
 */
export function ClipViewer({ clip, index, startSeconds, fps, frameAssetId }: ClipViewerProps) {
  const { t } = useTranslation("timeline-editor");
  const aspect = useMediaAspect();
  // Tied to the asset so selecting another clip never starts its download on its own.
  const [playingAssetId, setPlayingAssetId] = useState<string | null>(null);
  const playing = clip?.assetId != null && playingAssetId === clip.assetId;

  return (
    <section
      aria-label={t("viewer.region")}
      className="flex min-h-0 flex-col items-center justify-center gap-3"
      data-testid="clip-viewer"
    >
      <div
        className={cn(
          "relative flex max-w-full items-center justify-center",
          aspect.portrait ? "h-[min(52vh,520px)] lg:h-full lg:max-h-[calc(100%-3rem)]" : "w-full",
        )}
        style={aspect.portrait ? undefined : { aspectRatio: aspect.ratio }}
      >
        {!clip ? (
          <div
            className="flex h-full items-center justify-center rounded-xl border border-white/10 bg-media-well p-6 text-center text-xs text-white/60"
            style={{ aspectRatio: aspect.ratio }}
          >
            {t("viewer.noClip")}
          </div>
        ) : playing && clip.assetId ? (
          <TakeMedia
            assetId={clip.assetId}
            label={t("trackClip.sourceVideo", { n: index + 1 })}
            maxBytes={VIDEO_MAX_BYTES}
            variant="hero"
            still={false}
          />
        ) : (
          <TakeMedia
            assetId={frameAssetId}
            label={t("trackClip.frame", { n: index + 1 })}
            maxBytes={FRAME_MAX_BYTES}
            variant="hero"
            still
            emptyText={t("viewer.noFrame")}
          />
        )}
        {clip && (
          <span className="pointer-events-none absolute top-3 left-3 rounded-md bg-black/55 px-2 py-1 font-mono text-xs text-white backdrop-blur">
            {t("viewer.clip", { n: index + 1, start: formatTimecode(startSeconds, fps) })}
          </span>
        )}
      </div>
      {clip?.assetId && (
        <div className="flex flex-wrap items-center justify-center gap-3">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="rounded-full"
            onClick={() => setPlayingAssetId(playing ? null : clip.assetId)}
          >
            {playing ? <ImageIcon aria-hidden="true" /> : <Play aria-hidden="true" />}
            {playing ? t("viewer.showFrame") : t("viewer.play")}
          </Button>
          <span className="text-xs text-muted-foreground">{t("viewer.sourceNote")}</span>
        </div>
      )}
    </section>
  );
}
