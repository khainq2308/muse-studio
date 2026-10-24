import { ArrowRight, Dot } from "lucide-react";
import { useTranslation } from "react-i18next";
import { TakeMedia } from "@/features/shot-board/components/take-media";
import {
  groupShotsByScene,
  shotGenerationLabel,
  shotLabel,
  type ProjectShot,
} from "@/features/shot-board/state";
import { FRAME_PREVIEW_MAX_BYTES } from "@/features/shot-board/takes";
import {
  filterSceneGroups,
  formatSeconds,
  isShotBlocked,
  type ShotFilter,
} from "@/features/shot-board/workspace";
import { useMediaAspect } from "@/lib/media/aspect";
import { cn } from "@/lib/utils";

interface ShotStoryboardProps {
  shots: readonly ProjectShot[];
  /** The shot open in the focus layout, marked as current. */
  selectedShotId?: string;
  filter: ShotFilter;
  onOpen: (shotId: string) => void;
}

function statusDotClass(state: ProjectShot["generation_state"]): string {
  switch (state) {
    case "succeeded":
      return "bg-success";
    case "running":
    case "queued":
      return "bg-primary animate-pulse";
    case "blocked_upstream_frame":
    case "blocked_reference":
    case "failed":
      return "bg-destructive";
    default:
      return "bg-white/45";
  }
}

/**
 * Every shot as a storyboard, scene by scene: the selected take's last frame large, and an arrow
 * where a shot's first frame is chained from the shot before it.
 */
export function ShotStoryboard({ shots, selectedShotId, filter, onOpen }: ShotStoryboardProps) {
  const { t } = useTranslation("shot-board");
  const aspect = useMediaAspect();
  const groups = filterSceneGroups(shots, filter);
  const shotsById = new Map(shots.map((shot) => [shot.id, shot]));
  const sceneNumbers = new Map(
    groupShotsByScene(shots).map((group, index) => [group.sceneId, index + 1]),
  );

  if (groups.length === 0) {
    return (
      <p className="rounded-2xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
        {t("storyboard.noMatch")}
      </p>
    );
  }

  return (
    <div className="space-y-8" data-testid="shot-storyboard">
      {groups.map((group) => {
        const sceneNumber = sceneNumbers.get(group.sceneId) ?? 1;
        const sceneLocation = group.shots
          .find((shot) => shot.location_code.trim().length > 0)
          ?.location_code.trim();
        const seconds = group.shots.reduce(
          (sum, shot) => sum + (Number.isFinite(shot.duration_seconds) ? shot.duration_seconds : 0),
          0,
        );
        return (
          <section
            key={group.sceneId}
            aria-label={t("rail.sceneNumber", { number: sceneNumber })}
          >
            <h3 className="mb-3 flex flex-wrap items-baseline gap-3">
              <span className="text-base font-semibold break-all">
                {t("rail.sceneNumber", { number: sceneNumber })}
                {sceneLocation ? ` · ${sceneLocation}` : ""}
              </span>
              <span className="font-mono text-xs text-muted-foreground">
                {t("shotCount", { count: group.shots.length })} · {formatSeconds(seconds)}
              </span>
            </h3>
            <ol className="flex flex-wrap items-center gap-y-4">
              {group.shots.map((shot, index) => {
                const next = group.shots[index + 1];
                const chained =
                  next?.previous_shot_id === shot.id && next.continuity_mode === "frame_chain";
                const hasFrame = Boolean(shot.selected_take_id && shot.last_frame_asset_id);
                const isDanger = isShotBlocked(shot) || shot.generation_state === "failed";
                const previousShot = shot.previous_shot_id
                  ? shotsById.get(shot.previous_shot_id)
                  : undefined;
                const emptyReason =
                  shot.generation_state === "blocked_upstream_frame"
                    ? previousShot
                      ? t("storyboard.emptyBlockedFrame", { shot: shotLabel(previousShot) })
                      : t("storyboard.emptyBlockedFrameGeneric")
                    : shot.generation_state === "blocked_reference"
                      ? t("storyboard.emptyBlockedRef")
                      : shot.generation_state === "failed"
                        ? t("storyboard.emptyFailed")
                        : shot.generation_state === "running" || shot.generation_state === "queued"
                          ? t("storyboard.emptyRunning")
                          : t("storyboard.emptyNotStarted");

                return (
                  <li key={shot.id} className="flex items-center">
                    <button
                      type="button"
                      onClick={() => onOpen(shot.id)}
                      aria-current={shot.id === selectedShotId ? "true" : undefined}
                      className={cn(
                        "group relative block overflow-hidden rounded-2xl border bg-media-well text-left transition-transform hover:-translate-y-1 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                        aspect.portrait ? "w-40" : "w-72",
                        hasFrame
                          ? "border-white/10"
                          : isDanger
                            ? "border-destructive/45 bg-[repeating-linear-gradient(135deg,rgba(255,255,255,0.025)_0_12px,transparent_12px_24px)]"
                            : "border-dashed border-border bg-[repeating-linear-gradient(135deg,rgba(255,255,255,0.025)_0_12px,transparent_12px_24px)]",
                      )}
                      style={{ aspectRatio: aspect.ratio }}
                    >
                      {hasFrame ? (
                        <TakeMedia
                          assetId={shot.last_frame_asset_id}
                          label={t("storyboard.frame", { label: shotLabel(shot) })}
                          maxBytes={FRAME_PREVIEW_MAX_BYTES}
                          variant="cover"
                        />
                      ) : (
                        <span
                          aria-hidden="true"
                          className={cn(
                            "absolute inset-0 flex items-center justify-center px-3 pb-6 text-center text-xs font-medium",
                            isDanger
                              ? "text-destructive"
                              : shot.generation_state === "running" ||
                                  shot.generation_state === "queued"
                                ? "text-primary"
                                : "text-muted-foreground",
                          )}
                        >
                          {emptyReason}
                        </span>
                      )}
                      <span className="absolute top-2 left-2 rounded-md bg-black/55 px-1.5 font-mono text-xs font-semibold text-white">
                        <span className="sr-only">{t("storyboard.shotPrefix")}</span>
                        {String(shot.sequence_index).padStart(2, "0")}
                      </span>
                      <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/50 to-transparent p-2.5 pt-8 text-white">
                        <span className="line-clamp-2 block text-xs font-medium">
                          {shot.title.trim() || shotLabel(shot)}
                        </span>
                        <span className="mt-1 flex items-center font-mono text-xs text-white/70">
                          <span
                            aria-hidden="true"
                            className={cn(
                              "mr-1.5 size-1.5 shrink-0 rounded-full",
                              statusDotClass(shot.generation_state),
                            )}
                          />
                          {shotGenerationLabel(shot.generation_state)}
                          <Dot className="size-3" aria-hidden="true" />
                          {formatSeconds(shot.duration_seconds)}
                        </span>
                      </span>
                    </button>
                    {next && (
                      <span
                        className={cn(
                          "mx-2 flex w-6 justify-center",
                          chained ? "text-selection" : "text-muted-foreground/60",
                        )}
                        title={chained ? t("storyboard.chainedTitle") : undefined}
                      >
                        {chained ? (
                          <>
                            <ArrowRight className="size-4" aria-hidden="true" />
                            <span className="sr-only">{t("storyboard.chained")}</span>
                          </>
                        ) : (
                          <span aria-hidden="true" className="font-mono text-sm">
                            ·
                          </span>
                        )}
                      </span>
                    )}
                  </li>
                );
              })}
            </ol>
          </section>
        );
      })}
    </div>
  );
}
