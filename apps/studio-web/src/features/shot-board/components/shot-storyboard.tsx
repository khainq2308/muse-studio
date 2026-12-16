import { AlertTriangle, ArrowRight, Check, Dot, Star, Video } from "lucide-react";
import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { SetPlanThumbnail } from "@/components/shared/set-plan-thumbnail";
import type { LocationSet } from "@/entities/story-bible/set-target";
import { FramePendingOverlay } from "@/features/shot-board/components/frame-pending-overlay";
import { TakeMedia } from "@/features/shot-board/components/take-media";
import type { FramePending } from "@/features/shot-board/first-frame-activity";
import {
  groupShotsByScene,
  shotGenerationLabel,
  shotLabel,
  type ProjectShot,
} from "@/features/shot-board/state";
import { cameraMotionLabel, shotSizeLabel } from "@/features/shot-board/shot-labels";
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
  /** Set design of each location by code: its floor plan and cameras, for scene headings. */
  locationSets?: ReadonlyMap<string, LocationSet>;
  /** Shots picked for a batch action; each card gets a checkbox when this is given. */
  pickedIds?: ReadonlySet<string>;
  onTogglePick?: (shotId: string) => void;
  /** Card size; compact leaves out the beats, shot size and motion. */
  density?: "large" | "compact";
}

/** `m:ss` from seconds, for a shot's place in the film. */
function timecode(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  return `${String(Math.floor(whole / 60)).padStart(2, "0")}:${String(whole % 60).padStart(2, "0")}`;
}

type CardStatus = { tone: "danger" | "rec" | "warning" | "success" | "muted"; text: string };

const STATUS_TONE: Record<CardStatus["tone"], string> = {
  danger: "text-destructive",
  rec: "text-rec",
  warning: "text-warning",
  success: "text-success",
  muted: "text-muted-foreground",
};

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

/** How far a card may widen past its base width to fill a row. */
const CARD_MAX_GROWTH = 1.4;
const COMPACT_MAX_GROWTH = 1.25;

/** Compact cards are three quarters as wide, so more shots fit a row. */
function compactLayout(layout: CardLayout): CardLayout {
  const widthRem = layout.widthRem * 0.75;
  return { ...layout, widthRem, widthClass: "", compactCaption: true };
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
  locationSets,
  pickedIds,
  onTogglePick,
  density = "large",
}: ShotStoryboardProps) {
  const compact = density === "compact";
  const { t } = useTranslation("shot-board");
  const aspect = useMediaAspect();
  const groups = useMemo(() => filterSceneGroups(shots, filter), [shots, filter]);
  const shotsById = useMemo(() => new Map(shots.map((shot) => [shot.id, shot])), [shots]);
  const sceneNumbers = useMemo(
    () => new Map(groupShotsByScene(shots).map((group, index) => [group.sceneId, index + 1])),
    [shots],
  );
  // Where each shot starts in the film, from every shot in order (filters do not move it).
  const startSeconds = useMemo(() => {
    const starts = new Map<string, number>();
    let at = 0;
    for (const group of groupShotsByScene(shots))
      for (const shot of group.shots) {
        starts.set(shot.id, at);
        at += Number.isFinite(shot.duration_seconds) ? shot.duration_seconds : 0;
      }
    return starts;
  }, [shots]);
  const layout = compact ? compactLayout(cardLayout(aspect)) : cardLayout(aspect);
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
    // Cards carry a body under the frame, so they grow less than bare frames would.
    () =>
      fittedCardWidth(
        containerWidth,
        basePx,
        sceneSizes,
        compact ? COMPACT_MAX_GROWTH : CARD_MAX_GROWTH,
      ),
    [compact, containerWidth, basePx, sceneSizes],
  );
  const cardWidthRem = cardPx ? cardPx / rootPx : layout.widthRem;
  const mediaHeightRem = cardWidthRem / layout.ratio;
  const itemStyle = {
    "--cv-w": `${cardWidthRem + 4.5}rem`,
    // Frame, then the card body (title, chips, two beats, status).
    "--cv-h": `${(cardWidthRem / layout.ratio + (compact ? 5.5 : 10)).toFixed(2)}rem`,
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
            <SceneHeading
              number={sceneNumber}
              name={sceneName}
              shotCount={group.shots.length}
              seconds={seconds}
              set={sceneLocation ? locationSets?.get(sceneLocation) : undefined}
              shots={group.shots}
              cameraLabels={cameraLabels}
            />
            <ol className="flex flex-wrap items-stretch gap-y-4">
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
                const running =
                  shot.generation_state === "running" || shot.generation_state === "queued";
                const start = startSeconds.get(shot.id) ?? 0;
                const camera = cameraLabels?.get(shot.id);
                const shotSet = locationSets?.get(shot.location_code.trim());
                const needsCamera = !camera && (shotSet?.cameras.length ?? 0) > 0;
                const size = shotSizeLabel(shot.shot_size);
                const motion = cameraMotionLabel(shot.camera_motion);
                const beats = [
                  { label: t("storyboard.beatStart"), text: shot.action_start.trim() },
                  { label: t("storyboard.beatEnd"), text: shot.action_end.trim() },
                ].filter((beat) => beat.text);
                if (beats.length === 0 && shot.action.trim())
                  beats.push({ label: "", text: shot.action.trim() });
                const status = cardStatus(shot, isDanger, running, statusLabel, t);
                const picked = pickedIds?.has(shot.id) ?? false;

                return (
                  <li
                    key={shot.id}
                    className="group/card cv-auto relative -m-2 flex items-center p-2"
                    style={itemStyle}
                  >
                    {onTogglePick && (
                      <input
                        type="checkbox"
                        checked={picked}
                        onChange={() => onTogglePick(shot.id)}
                        aria-label={t("storyboard.pick", { label: shotLabel(shot) })}
                        data-testid={`storyboard-pick-${shot.id}`}
                        // Over the frame's bottom-right corner; shown on hover, focus, touch, or
                        // once anything is picked.
                        className={cn(
                          "absolute z-10 size-5 cursor-pointer accent-foreground focus-ring",
                          pickedIds && pickedIds.size > 0
                            ? "opacity-100"
                            : "opacity-0 group-hover/card:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100",
                        )}
                        style={{
                          top: `calc(${mediaHeightRem + 0.5}rem - 1.75rem)`,
                          left: `calc(${cardWidthRem + 0.5}rem - 1.75rem)`,
                        }}
                      />
                    )}
                    <button
                      type="button"
                      onClick={() => onOpen(shot.id)}
                      aria-current={shot.id === selectedShotId ? "true" : undefined}
                      className={cn(
                        "group focus-ring interactive-card flex h-full flex-col overflow-hidden rounded-2xl border bg-card text-left",
                        shot.id === selectedShotId && "shot-selected",
                        !cardPx && layout.widthClass,
                        picked
                          ? "border-foreground ring-1 ring-foreground"
                          : isDanger
                            ? "border-destructive/45"
                            : "border-border",
                      )}
                      style={{
                        width: cardPx ?? (compact ? `${layout.widthRem}rem` : undefined),
                      }}
                    >
                      <span
                        className={cn(
                          "relative block w-full shrink-0 overflow-hidden bg-media-well",
                          !hasFrame && "hatch",
                        )}
                        style={{ aspectRatio: aspect.ratio }}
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
                              "absolute inset-0 flex items-center justify-center px-3 text-center text-xs font-medium",
                              isDanger
                                ? "text-destructive"
                                : running
                                  ? "text-rec"
                                  : "text-muted-foreground",
                            )}
                          >
                            {emptyReason}
                          </span>
                        )}
                        {pending && <FramePendingOverlay state={pending} />}
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/45 via-transparent via-40% to-black/55"
                        />
                        <span className="absolute top-1.5 left-2.5 font-mono text-lg font-semibold tracking-tight text-white tabular-nums">
                          <span className="sr-only">{t("storyboard.shotPrefix")}</span>
                          {String(shot.sequence_index).padStart(2, "0")}
                        </span>
                        {shot.selected_take_id && (
                          <span className="absolute top-2 right-2 inline-flex items-center gap-1 rounded-md bg-black/60 px-1.5 py-0.5 text-xs font-medium text-white">
                            <Star className="size-3 fill-current" aria-hidden="true" />
                            {t("storyboard.selectedTake")}
                          </span>
                        )}
                        <span className="absolute bottom-1.5 left-2.5 font-mono text-xs text-white/90 tabular-nums">
                          {timecode(start)}–{timecode(start + shot.duration_seconds)}
                        </span>
                        {running && (
                          <span
                            aria-hidden="true"
                            className="absolute inset-x-0 bottom-0 h-0.5 animate-pulse bg-rec"
                          />
                        )}
                      </span>
                      <span className="flex min-h-0 flex-1 flex-col gap-2.5 p-3">
                        <span
                          className={cn(
                            "leading-snug font-medium tracking-tight",
                            compact ? "line-clamp-1 text-sm" : "line-clamp-2 text-[15px]",
                          )}
                        >
                          {shot.title.trim() || shotLabel(shot)}
                        </span>
                        <span className="flex flex-wrap gap-1">
                          {camera ? (
                            <span
                              data-testid={`storyboard-camera-${shot.id}`}
                              className="inline-flex h-6 items-center gap-1 rounded-md bg-accent px-2 font-mono text-xs font-semibold text-foreground"
                            >
                              <Video className="size-3.5" aria-hidden="true" />
                              <span className="sr-only">{t("storyboard.camera")} </span>
                              {camera}
                            </span>
                          ) : needsCamera ? (
                            <span className="inline-flex h-6 items-center gap-1 rounded-md bg-warning/12 px-2 text-xs font-medium text-warning">
                              <Video className="size-3.5" aria-hidden="true" />
                              {t("storyboard.noCamera")}
                            </span>
                          ) : null}
                          {!compact && size && (
                            <span className="inline-flex h-6 items-center rounded-md bg-secondary px-2 text-xs text-muted-foreground">
                              {size}
                            </span>
                          )}
                          {!compact && motion && (
                            <span className="inline-flex h-6 items-center rounded-md bg-secondary px-2 text-xs text-muted-foreground">
                              {motion}
                            </span>
                          )}
                        </span>
                        {!compact && beats.length > 0 && (
                          <span className="flex flex-col gap-0.5 text-[13px] leading-snug">
                            {beats.map((beat) => (
                              <span key={beat.label} className="flex min-w-0 gap-2">
                                <span className="w-7 shrink-0 text-xs leading-5 text-muted-foreground">
                                  {beat.label}
                                </span>
                                <span className="line-clamp-1 min-w-0 text-foreground/85">
                                  {beat.text}
                                </span>
                              </span>
                            ))}
                          </span>
                        )}
                        <span
                          className={cn(
                            "mt-auto flex min-w-0 items-center gap-1.5 text-xs",
                            STATUS_TONE[status.tone],
                          )}
                        >
                          {status.tone === "warning" || status.tone === "danger" ? (
                            <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                          ) : status.tone === "success" ? (
                            <Check className="size-3.5 shrink-0" aria-hidden="true" />
                          ) : (
                            <span
                              aria-hidden="true"
                              className={cn(
                                "size-1.5 shrink-0 rounded-full",
                                statusDotClass(shot.generation_state),
                              )}
                            />
                          )}
                          <span className="min-w-0 truncate" title={status.text}>
                            {status.text}
                          </span>
                          <Dot className="size-3 shrink-0" aria-hidden="true" />
                          <span className="shrink-0 whitespace-nowrap text-muted-foreground">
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

type Translate = ReturnType<typeof useTranslation<"shot-board">>["t"];

/** The one line under a card: what most needs attention, else how the shot stands. */
function cardStatus(
  shot: ProjectShot,
  isDanger: boolean,
  running: boolean,
  statusLabel: string,
  t: Translate,
): CardStatus {
  if (isDanger) return { tone: "danger", text: statusLabel };
  if (running) return { tone: "rec", text: statusLabel };
  const issues = shot.lint_report.filter((issue) => issue.severity !== "info");
  if (issues.length > 0) {
    const more = issues.length > 1 ? ` ${t("storyboard.more", { count: issues.length - 1 })}` : "";
    return { tone: "warning", text: `${issues[0].message}${more}` };
  }
  const qc = shot.first_frame_qc;
  if (qc && qc.state === "done" && qc.current && !qc.outdated && qc.verdict) {
    return qc.verdict === "pass"
      ? { tone: "success", text: t("storyboard.qcPass") }
      : { tone: "warning", text: t("storyboard.qcReview") };
  }
  return { tone: "muted", text: statusLabel };
}

/**
 * A scene's heading: its set plan with the cameras, the place, and what still stands between the
 * scene and generating it (shots without a camera, camera views not approved, prompt warnings).
 */
function SceneHeading({
  number,
  name,
  shotCount,
  seconds,
  set,
  shots,
  cameraLabels,
}: {
  number: number;
  name?: string;
  shotCount: number;
  seconds: number;
  set?: LocationSet;
  shots: readonly ProjectShot[];
  cameraLabels?: ReadonlyMap<string, string>;
}) {
  const { t } = useTranslation("shot-board");
  const hasCameras = (set?.cameras.length ?? 0) > 0;
  const withoutCamera = hasCameras ? shots.filter((shot) => !cameraLabels?.has(shot.id)).length : 0;
  const usedLabels = new Set(shots.map((shot) => cameraLabels?.get(shot.id)).filter(Boolean));
  const unapproved = (set?.cameras ?? [])
    .filter((camera) => usedLabels.has(camera.label) && !camera.viewApproved)
    .map((camera) => camera.label);
  const warnings = shots.reduce(
    (sum, shot) => sum + shot.lint_report.filter((issue) => issue.severity !== "info").length,
    0,
  );
  const checks = [
    withoutCamera > 0 && t("storyboard.sceneNoCamera", { count: withoutCamera }),
    unapproved.length > 0 && t("storyboard.sceneUnapproved", { cameras: unapproved.join(", ") }),
    warnings > 0 && t("storyboard.sceneWarnings", { count: warnings }),
  ].filter((check): check is string => Boolean(check));

  return (
    <div className="mb-3 flex w-0 min-w-full items-center gap-3">
      {set?.floorPlanAssetId && (
        <SetPlanThumbnail
          planAssetId={set.floorPlanAssetId}
          cameras={set.cameras}
          label={t("storyboard.planOf", { name: name ?? "" })}
          className="w-24 shrink-0"
        />
      )}
      <div className="min-w-0 flex-1">
        <h3 className="flex min-w-0 items-baseline gap-2">
          <span className="shrink-0 text-sm text-muted-foreground">
            {t("rail.sceneNumber", { number })}
          </span>
          {name && (
            <span className="min-w-0 truncate text-xl font-light tracking-tight" title={name}>
              {name}
            </span>
          )}
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
            {t("shotCount", { count: shotCount })} · {formatSeconds(seconds)}
          </span>
        </h3>
        {(checks.length > 0 || hasCameras) && (
          <ul className="mt-1.5 flex flex-wrap gap-1.5" aria-label={t("storyboard.readiness")}>
            {checks.length > 0 ? (
              checks.map((check) => (
                <li
                  key={check}
                  className="inline-flex h-6 items-center gap-1 rounded-md bg-warning/12 px-2 text-xs font-medium text-warning"
                >
                  <AlertTriangle className="size-3.5" aria-hidden="true" />
                  {check}
                </li>
              ))
            ) : (
              <li className="inline-flex h-6 items-center gap-1 rounded-md bg-success/12 px-2 text-xs font-medium text-success">
                <Check className="size-3.5" aria-hidden="true" />
                {t("storyboard.sceneReady")}
              </li>
            )}
          </ul>
        )}
      </div>
    </div>
  );
}
