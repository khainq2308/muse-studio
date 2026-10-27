import { ArrowUpRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { TakeMedia } from "@/components/shared/take-media";
import { Button } from "@/components/ui/button";
import type { ProjectShot } from "@/entities/shot/api";
import type { DraftClip } from "@/features/timeline-editor/clip-draft";
import { useMediaAspect } from "@/lib/media/aspect";
import { cn } from "@/lib/utils";

const FRAME_MAX_BYTES = 20 * 1024 * 1024;

interface TakeBinProps {
  /** Shots in navigator order. */
  shots: readonly ProjectShot[] | undefined;
  clips: readonly DraftClip[];
  selectedKey: string | null;
  onSelectClip: (key: string) => void;
  onOpenShots?: () => void;
  /** Set when the shot list failed to load; shown instead of an endless loading state. */
  errorMessage?: string | null;
  onRetry?: () => void;
}

/**
 * Every shot's selected take, in story order. Shots already on the timeline select their first
 * clip; shots without a selected take stay as numbered placeholders, since assembling skips them.
 */
export function TakeBin({
  shots,
  clips,
  selectedKey,
  onSelectClip,
  onOpenShots,
  errorMessage,
  onRetry,
}: TakeBinProps) {
  const { t } = useTranslation("timeline-editor");
  const { t: tCommon } = useTranslation();
  const aspect = useMediaAspect();
  const selectedShotId = clips.find((clip) => clip.key === selectedKey)?.shotId ?? null;
  const withTake = shots?.filter((shot) => shot.selected_take_id).length ?? 0;
  const missing = (shots?.length ?? 0) - withTake;

  return (
    <aside
      aria-label={t("bin.title")}
      className="glass flex min-h-0 flex-col rounded-2xl"
      data-testid="take-bin"
    >
      <div className="flex items-baseline justify-between gap-2 px-4 pt-4 pb-3">
        <h2 className="text-sm font-semibold">{t("bin.title")}</h2>
        {shots && (
          <span className="font-mono text-xs text-muted-foreground">
            {t("bin.count", { selected: withTake, total: shots.length })}
          </span>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4">
        {errorMessage ? (
          <div role="alert" className="space-y-2 text-xs text-destructive">
            <p>{errorMessage}</p>
            {onRetry && (
              <Button type="button" size="sm" variant="outline" onClick={onRetry}>
                {tCommon("actions.retry")}
              </Button>
            )}
          </div>
        ) : !shots ? (
          <p role="status" className="text-xs text-muted-foreground">
            {t("bin.loading")}
          </p>
        ) : (
          <ul className={cn("grid gap-2", aspect.portrait ? "grid-cols-3" : "grid-cols-2")}>
            {shots.map((shot) => {
              const clip = clips.find((candidate) => candidate.shotId === shot.id);
              const label = t("bin.shot", { n: shot.sequence_index });
              const state = clip
                ? t("bin.inTimeline")
                : shot.selected_take_id
                  ? null
                  : t("bin.noTake");
              const tile = (
                <>
                  <span
                    className={cn(
                      "relative block overflow-hidden rounded-lg border",
                      shot.selected_take_id
                        ? "border-white/10 bg-media-well"
                        : "border-dashed border-border bg-transparent",
                      selectedShotId === shot.id && "border-primary ring-1 ring-primary",
                    )}
                    style={{ aspectRatio: aspect.ratio }}
                  >
                    {shot.selected_take_id && shot.last_frame_asset_id ? (
                      <TakeMedia
                        assetId={shot.last_frame_asset_id}
                        label={t("bin.frameLabel", { label })}
                        maxBytes={FRAME_MAX_BYTES}
                        variant="cover"
                      />
                    ) : (
                      // No take yet: the generated first frame, dimmed, so the bin still reads
                      // as the story instead of a grid of empty boxes.
                      shot.first_frame_asset_id && (
                        <span className="absolute inset-0 opacity-40 grayscale-[35%]">
                          <TakeMedia
                            assetId={shot.first_frame_asset_id}
                            label={t("bin.firstFrameLabel", { label })}
                            maxBytes={FRAME_MAX_BYTES}
                            variant="cover"
                          />
                        </span>
                      )
                    )}
                    <span className="absolute top-1 left-1 rounded bg-black/55 px-1 font-mono text-xs text-white">
                      {shot.sequence_index}
                    </span>
                  </span>
                  <span className="mt-1 block truncate text-xs text-muted-foreground">
                    {state ?? label}
                  </span>
                </>
              );
              return (
                <li key={shot.id}>
                  {clip ? (
                    <button
                      type="button"
                      onClick={() => onSelectClip(clip.key)}
                      aria-label={`${label} · ${t("bin.inTimeline")}`}
                      aria-pressed={selectedShotId === shot.id}
                      className="block w-full rounded-lg text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    >
                      {tile}
                    </button>
                  ) : (
                    <div title={state ?? label}>{tile}</div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <div className="space-y-2 px-4 pt-3 pb-4 text-xs text-muted-foreground">
        {shots && <p>{missing > 0 ? t("bin.missing", { count: missing }) : t("bin.allReady")}</p>}
        {onOpenShots && (
          <button
            type="button"
            onClick={onOpenShots}
            className="inline-flex items-center gap-1 font-medium text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            {t("bin.openShots")}
            <ArrowUpRight className="size-3.5" aria-hidden="true" />
          </button>
        )}
      </div>
    </aside>
  );
}
