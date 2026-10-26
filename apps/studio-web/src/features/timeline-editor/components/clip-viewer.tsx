import { ImageIcon, Play } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AspectStage } from "@/components/shared/aspect-stage";
import { TakeMedia } from "@/components/shared/take-media";
import { Button } from "@/components/ui/button";
import type { DraftClip } from "@/features/timeline-editor/clip-draft";
import { formatTimecode } from "@/features/timeline-editor/timecode";
import { useMediaAspect } from "@/lib/media/aspect";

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
      {/* The stage fits the largest frame of the project's ratio into this box (1:1, 9:16, 21:9
          included); below lg the box has its own height because the section is content-sized. */}
      <AspectStage ratio={aspect.ratio} className="h-[min(52dvh,26rem)] w-full lg:h-auto lg:flex-1">
        {!clip ? (
          <div className="flex size-full items-center justify-center rounded-xl border border-white/10 bg-media-well p-6 text-center text-xs text-white/60">
            {t("viewer.noClip")}
          </div>
        ) : playing && clip.assetId ? (
          <TakeMedia
            assetId={clip.assetId}
            label={t("trackClip.sourceVideo", { n: index + 1 })}
            maxBytes={VIDEO_MAX_BYTES}
            variant="hero"
            fill
            still={false}
          />
        ) : (
          <TakeMedia
            assetId={frameAssetId}
            label={t("trackClip.frame", { n: index + 1 })}
            maxBytes={FRAME_MAX_BYTES}
            variant="hero"
            fill
            still
            emptyText={t("viewer.noFrame")}
          />
        )}
        {clip && (
          <span className="pointer-events-none absolute top-3 left-3 rounded-md bg-black/55 px-2 py-1 font-mono text-xs text-white backdrop-blur">
            {t("viewer.clip", { n: index + 1, start: formatTimecode(startSeconds, fps) })}
          </span>
        )}
      </AspectStage>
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
