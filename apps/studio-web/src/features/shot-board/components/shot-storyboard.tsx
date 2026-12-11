import { ArrowRight, Camera, Dot } from "lucide-react";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { FramePendingOverlay } from "@/features/shot-board/components/frame-pending-overlay";
import { TakeMedia } from "@/features/shot-board/components/take-media";
import type { FramePending } from "@/features/shot-board/first-frame-activity";
import {
  groupShotsByScene,
  shotGenerationLabel,
  shotLabel,
  type ProjectShot,
} from "@/features/shot-board/state";
import { FRAME_PREVIEW_MAX_BYTES } from "@/features/shot-board/takes";
import {
  filterSceneGroups,
  fittedCardWidth,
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
  /** Shots whose first frame is being rendered or waits in a batch. */
  pendingFrames?: ReadonlyMap<string, FramePending>;
  /** Display names of Story Bible locations by code, for scene headings. */
  locationNames?: ReadonlyMap<string, string>;
  /** Label of the set camera each shot is taken from (C1, C2, …), by shot id. */
  cameraLabels?: ReadonlyMap<string, string>;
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

interface CardLayout {
  /** Tailwind width class for the card. */
  widthClass: string;
  /** Card width in rem, for the off-screen intrinsic size. */
  widthRem: number;
  /** One-line caption: wide frames are too short for a two-line overlay. */
  compactCaption: boolean;
  /** Frame ratio as W/H. */
  ratio: number;
}

/** Card width follows the project aspect so every ratio keeps a usable frame height. */
function cardLayout(aspect: { ratio: string; portrait: boolean }): CardLayout {
  const [w, h] = aspect.ratio.split("/").map((part) => Number(part.trim()));
  const ratio = w > 0 && h > 0 ? w / h : 16 / 9;
  if (aspect.portrait) return { widthClass: "w-40", widthRem: 10, compactCaption: false, ratio };
  if (ratio < 1.3) return { widthClass: "w-56", widthRem: 14, compactCaption: false, ratio };
  if (ratio > 2) return { widthClass: "w-96", widthRem: 24, compactCaption: true, ratio };
  // 15rem: two-shot scenes sit side by side from a 1280 px window.
  return { widthClass: "w-60", widthRem: 15, compactCaption: false, ratio };
}

function useElementWidth(element: HTMLElement | null): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0));
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return width;
}

/**
 * Every shot as a storyboard, scene by scene: the selected take's last frame large, and an arrow
 * where a shot's first frame is chained from the shot before it.
 */
export function ShotStoryboard({
  shots,
  selectedShotId,
  filter,
  onOpen,
  pendingFrames,
  locationNames,
  cameraLabels,
}: ShotStoryboardProps) {
  const { t } = useTranslation("shot-board");
  const aspect = useMediaAspect();
  const groups = useMemo(() => filterSceneGroups(shots, filter), [shots, filter]);
  const shotsById = useMemo(() => new Map(shots.map((shot) => [shot.id, shot])), [shots]);
  const sceneNumbers = useMemo(
    () => new Map(groupShotsByScene(shots).map((group, index) => [group.sceneId, index + 1])),
    [shots],
  );
  const layout = cardLayout(aspect);
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const containerWidth = useElementWidth(container);
  // Shots per scene in display order: the card width is fitted to how these scenes wrap.
  const sceneSizes = useMemo(() => groups.map((group) => group.shots.length), [groups]);
  const rootPx =
    typeof document === "undefined"
      ? 16
      : parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const basePx = layout.widthRem * rootPx;
  const cardPx = useMemo(
    () => fittedCardWidth(containerWidth, basePx, sceneSizes),
    [containerWidth, basePx, sceneSizes],
  );
  const cardWidthRem = cardPx ? cardPx / rootPx : layout.widthRem;
  const itemStyle = {
    "--cv-w": `${cardWidthRem + 4.5}rem`,
    "--cv-h": `${(cardWidthRem / layout.ratio + 1).toFixed(2)}rem`,
  } as CSSProperties;

  if (groups.length === 0) {
    return (
      <p className="rounded-2xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
        {t("storyboard.noMatch")}
      </p>
    );
  }

  return (
    // Scenes flow side by side and wrap, so short scenes (two shots each in a MuseFlow v2
    // script) fill the row instead of leaving most of it empty.
    <div
      ref={setContainer}
      className="flex flex-wrap items-start gap-x-10 gap-y-8"
      data-testid="shot-storyboard"
    >
      {groups.map((group) => {
        const sceneNumber = sceneNumbers.get(group.sceneId) ?? 1;
        const sceneLocation = group.shots
          .find((shot) => shot.location_code.trim().length > 0)
          ?.location_code.trim();
        const sceneName = sceneLocation
          ? (locationNames?.get(sceneLocation) ?? sceneLocation)
          : undefined;
        const seconds = group.shots.reduce(
          (sum, shot) => sum + (Number.isFinite(shot.duration_seconds) ? shot.duration_seconds : 0),
          0,
        );
        return (
          <section
            key={group.sceneId}
            aria-label={t("rail.sceneNumber", { number: sceneNumber })}
            className="max-w-full min-w-0"
          >
            {/* w-0 min-w-full: the heading takes the width of the cards, never widens them. */}
            <h3 className="mb-3 flex w-0 min-w-full items-baseline gap-3">
              <span className="min-w-0 truncate text-base font-semibold" title={sceneName}>
                {t("rail.sceneNumber", { number: sceneNumber })}
                {sceneName ? ` · ${sceneName}` : ""}
              </span>
              <span className="shrink-0 font-mono text-xs text-muted-foreground">
                {t("shotCount", { count: group.shots.length })} · {formatSeconds(seconds)}
              </span>
            </h3>
            <ol className="flex flex-wrap items-center gap-y-4">
              {group.shots.map((shot, index) => {
                const next = group.shots[index + 1];
                const chained =
                  next?.previous_shot_id === shot.id && next.continuity_mode === "frame_chain";
                const takeFrame = shot.selected_take_id ? shot.last_frame_asset_id : null;
                // Before any take, the generated first frame stands in as the storyboard image.
                const poster = takeFrame ?? shot.first_frame_asset_id;
                const hasFrame = Boolean(poster);
                const pending = pendingFrames?.get(shot.id);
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

                const statusLabel =
                  !takeFrame && shot.first_frame_asset_id && shot.generation_state === "not_started"
                    ? t("storyboard.hasFirstFrame")
                    : shotGenerationLabel(shot.generation_state);

                return (
                  <li
                    key={shot.id}
                    className="cv-auto -m-2 flex items-center p-2"
                    style={itemStyle}
                  >
                    <button
                      type="button"
                      onClick={() => onOpen(shot.id)}
                      aria-current={shot.id === selectedShotId ? "true" : undefined}
                      className={cn(
                        "group focus-ring interactive-card relative block overflow-hidden rounded-2xl border bg-media-well text-left",
                        shot.id === selectedShotId && "shot-selected",
                        !cardPx && layout.widthClass,
                        hasFrame
                          ? "border-white/10"
                          : isDanger
                            ? "border-destructive/45 hatch"
                            : "border-dashed border-border hatch",
                      )}
                      style={{ aspectRatio: aspect.ratio, width: cardPx ?? undefined }}
                    >
                      {hasFrame ? (
                        <TakeMedia
                          assetId={poster}
                          label={
                            takeFrame
                              ? t("storyboard.frame", { label: shotLabel(shot) })
                              : t("storyboard.firstFrame", { label: shotLabel(shot) })
                          }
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
                      {pending && <FramePendingOverlay state={pending} />}
                      <span className="absolute top-2 left-2 rounded-md bg-black/55 px-1.5 font-mono text-xs font-semibold text-white">
                        <span className="sr-only">{t("storyboard.shotPrefix")}</span>
                        {String(shot.sequence_index).padStart(2, "0")}
                      </span>
                      {cameraLabels?.get(shot.id) && (
                        <span
                          data-testid={`storyboard-camera-${shot.id}`}
                          className="absolute top-2 right-2 inline-flex items-center gap-1 rounded-md bg-black/55 px-1.5 font-mono text-xs font-semibold text-white"
                        >
                          <Camera className="size-3" aria-hidden="true" />
                          <span className="sr-only">{t("storyboard.camera")} </span>
                          {cameraLabels.get(shot.id)}
                        </span>
                      )}
                      <span
                        className={cn(
                          "absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/50 to-transparent p-2.5 text-white",
                          layout.compactCaption ? "pt-6" : "pt-8",
                        )}
                      >
                        <span
                          className={cn(
                            "block text-xs font-medium",
                            layout.compactCaption ? "truncate" : "line-clamp-2",
                          )}
                        >
                          {shot.title.trim() || shotLabel(shot)}
                        </span>
                        <span className="mt-1 flex min-w-0 items-center text-xs text-white/75 tabular-nums">
                          <span
                            aria-hidden="true"
                            className={cn(
                              "mr-1.5 size-1.5 shrink-0 rounded-full",
                              statusDotClass(shot.generation_state),
                            )}
                          />
                          <span className="min-w-0 truncate" title={statusLabel}>
                            {statusLabel}
                          </span>
                          <Dot className="size-3 shrink-0" aria-hidden="true" />
                          <span className="shrink-0 whitespace-nowrap">
                            {formatSeconds(shot.duration_seconds)}
                          </span>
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
