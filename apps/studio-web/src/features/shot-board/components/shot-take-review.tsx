import { Columns2, LoaderCircle, Plus, RefreshCw } from "lucide-react";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { AspectStage } from "@/components/shared/aspect-stage";
import { QueryState } from "@/components/shared/query-state";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  useCompareTakes,
  useFlagTakeContinuity,
  useSelectTake,
  useCheckTakeClip,
  useCheckTakeSeam,
  useShotTakes,
} from "@/features/shot-board/api";
import { ContinuityFlagForm } from "@/features/shot-board/components/continuity-flag-form";
import { QueueMonitorLink } from "@/features/shot-board/components/queue-monitor-link";
import { TakeCompare } from "@/features/shot-board/components/take-compare";
import { TakeMedia } from "@/features/shot-board/components/take-media";
import { TakeDetail, TakeStrip } from "@/features/shot-board/components/take-strip";
import { shotLabel, type Connection, type ProjectShot } from "@/features/shot-board/state";
import {
  buildContinuityFlagRequest,
  downstreamShotLabels,
  flagErrorFeedback,
  sortTakes,
  FRAME_PREVIEW_MAX_BYTES,
  TAKE_PREVIEW_MAX_BYTES,
  takeActionErrorMessage,
  takeLabel,
  type ContinuityFlagResult,
  type ShotTake,
  type ShotTakeSelection,
} from "@/features/shot-board/takes";
import { actionErrorMessage, authErrorMessage, isAuthError } from "@/lib/api/errors";
import i18n from "@/lib/i18n";
import { aspectRatioValue, useMediaAspect } from "@/lib/media/aspect";
import { useSessionStore } from "@/lib/stores/session-store";
import { cn } from "@/lib/utils";

interface ShotTakeReviewProps {
  projectId: string;
  shot: ProjectShot;
  /** All shots of the project, to name the downstream shots a selection re-pointed. */
  shots: readonly ProjectShot[];
  /** Generation settings connection/model, used by "Regenerate now". */
  connection: Connection | undefined;
  modelId: string;
  regenerateDisabledReason: string | null;
  /** Generate composer and its confirmation, docked at the bottom of the stage. */
  composer?: ReactNode;
  /** Starts a new take (the "+" tile); null when generating is not possible right now. */
  onNewTake?: (() => void) | null;
  /** The shot's latest task is queued, running or awaiting input (it may precede the shot state). */
  hasActiveTask?: boolean;
  /** Navigates to another shot (e.g. predecessor when blocked by frame chain). */
  onSelectShot?: (shotId: string) => void;
  /** Project frame rate, for the transport timecode. */
  fps?: number;
}

/**
 * Take review for one shot: list takes with frames, preview on demand, A/B compare, select a
 * take and flag continuity (optionally regenerating). Requests start only while it is mounted.
 */
export function ShotTakeReview({
  projectId,
  shot,
  shots,
  connection,
  modelId,
  regenerateDisabledReason,
  composer,
  onNewTake = null,
  hasActiveTask = false,
  onSelectShot,
  fps,
}: ShotTakeReviewProps) {
  const { t } = useTranslation("shot-board");
  const headingId = useId();
  const activeAdminToken = useSessionStore((state) => state.adminToken);
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const takesQuery = useShotTakes(projectId, shot.id);
  const selectMutation = useSelectTake(projectId);
  const seamMutation = useCheckTakeSeam(projectId);
  const clipMutation = useCheckTakeClip(projectId);
  const flagMutation = useFlagTakeContinuity(projectId);

  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [compareOpen, setCompareOpen] = useState(false);
  /** Picking two takes for A/B: the strip shows A/B checkboxes. */
  const [compareMode, setCompareMode] = useState(false);
  const [previewTakeId, setPreviewTakeId] = useState<string | null>(null);
  const [flagTakeId, setFlagTakeId] = useState<string | null>(null);
  /** Take shown in the viewer and the detail card; defaults to the selected take. */
  const [focusedTakeId, setFocusedTakeId] = useState<string | null>(null);
  const aspect = useMediaAspect();
  // Swapping A/B is a client-side view change: it must not refetch or remount the compare.
  const [swapped, setSwapped] = useState(false);
  const panelRef = useRef<HTMLElement | null>(null);
  const compareButtonRef = useRef<HTMLButtonElement | null>(null);
  const focusCompareButtonNext = useRef(false);
  const focusFlagButtonFor = useRef<string | null>(null);

  const comparePair =
    compareOpen && compareIds.length === 2 ? ([compareIds[0]!, compareIds[1]!] as const) : null;
  const compareQuery = useCompareTakes(projectId, shot.id, comparePair);

  const takes = useMemo(() => sortTakes(takesQuery.data ?? []), [takesQuery.data]);
  const displayIds = swapped ? [...compareIds].reverse() : compareIds;
  const comparison = useMemo(() => {
    const data = compareQuery.data;
    if (!data || !swapped) return data;
    return { ...data, take_a: data.take_b, take_b: data.take_a };
  }, [compareQuery.data, swapped]);

  const { reset: resetSelect } = selectMutation;
  const { reset: resetFlag } = flagMutation;
  // A new admin session must not show results or errors from the previous one.
  const startedSession = useRef(sessionVersion);
  useEffect(() => {
    if (startedSession.current === sessionVersion) return;
    startedSession.current = sessionVersion;
    resetSelect();
    resetFlag();
    // The open flag form (director notes) and the A/B pick are the user's draft, not session
    // data: they stay. Their queries re-fetch under the new session's cache key.
  }, [resetFlag, resetSelect, sessionVersion]);

  // Drop compare choices for takes that disappeared after a refresh.
  useEffect(() => {
    if (!takesQuery.data) return;
    const ids = new Set(takesQuery.data.map((take) => take.id));
    setCompareIds((current) => {
      const kept = current.filter((id) => ids.has(id));
      return kept.length === current.length ? current : kept;
    });
  }, [takesQuery.data]);

  const actionPending = selectMutation.isPending || flagMutation.isPending;
  const selectTakeId = selectMutation.variables?.takeId ?? null;
  const flagVariablesTakeId = flagMutation.variables?.takeId ?? null;
  const busyTakeId = selectMutation.isPending
    ? selectTakeId
    : flagMutation.isPending
      ? flagVariablesTakeId
      : null;
  const takeById = new Map(takes.map((take) => [take.id, take]));
  // While a continuity form is open its take stays in view, so the draft notes are never lost.
  const focusedTake =
    (flagTakeId ? takeById.get(flagTakeId) : undefined) ??
    (focusedTakeId ? takeById.get(focusedTakeId) : undefined) ??
    takes.find((take) => take.is_selected) ??
    takes[0] ??
    null;
  const playing = focusedTake !== null && previewTakeId === focusedTake.id;
  /** The playing video element, driven by the transport under the viewer. */
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const focusTake = (takeId: string) => {
    setFocusedTakeId(takeId);
    // Choosing another take returns the viewer to a still; nothing plays on its own.
    setPreviewTakeId(null);
  };
  const flagFeedback = flagMutation.error
    ? flagErrorFeedback(flagMutation.error, Boolean(flagMutation.variables?.request.regenerate_now))
    : null;

  const closeFlagForm = (takeId: string | null) => {
    focusFlagButtonFor.current = takeId;
    setFlagTakeId(null);
  };
  // Closing the flag form returns focus to the take's "Flag continuity" button.
  useEffect(() => {
    if (flagTakeId !== null || !focusFlagButtonFor.current) return;
    const takeId = focusFlagButtonFor.current;
    focusFlagButtonFor.current = null;
    const buttons = panelRef.current?.querySelectorAll<HTMLButtonElement>("[data-flag-take]");
    [...(buttons ?? [])].find((button) => button.dataset.flagTake === takeId)?.focus();
  }, [flagTakeId]);

  const closeCompare = () => {
    focusCompareButtonNext.current = true;
    setCompareOpen(false);
  };
  useEffect(() => {
    if (!compareMode) setCompareIds([]);
  }, [compareMode]);
  // With fewer than two takes there is nothing to compare: leave the mode.
  const takeCount = takesQuery.data?.length ?? 0;
  useEffect(() => {
    if (takesQuery.data && takeCount < 2) setCompareMode(false);
  }, [takeCount, takesQuery.data]);
  // Closing the compare (Close or Esc) returns focus to the "Compare A/B" button.
  useEffect(() => {
    if (compareOpen || !focusCompareButtonNext.current) return;
    focusCompareButtonNext.current = false;
    compareButtonRef.current?.focus();
  }, [compareOpen]);

  const select = (takeId: string) => {
    resetFlag();
    // The viewer follows the take being selected (also when selected from the A/B compare).
    setFocusedTakeId(takeId);
    setPreviewTakeId(null);
    selectMutation.mutate({ shotId: shot.id, takeId });
  };
  const openFlag = (takeId: string) => {
    resetFlag();
    resetSelect();
    setFlagTakeId(takeId);
  };
  const clearFlag = (take: ShotTake) => {
    resetSelect();
    setFlagTakeId(null);
    flagMutation.mutate({
      shotId: shot.id,
      takeId: take.id,
      request: buildContinuityFlagRequest({
        take,
        flagged: false,
        directorNotes: take.director_notes,
      }),
    });
  };
  const toggleCompare = (takeId: string) => {
    setSwapped(false);
    setCompareIds((current) =>
      current.includes(takeId)
        ? current.filter((id) => id !== takeId)
        : current.length >= 2
          ? current
          : [...current, takeId],
    );
  };

  useEffect(() => {
    if (compareIds.length < 2) setCompareOpen(false);
  }, [compareIds.length]);

  // A saved flag closes its form (focus returns to its button); the result shows above.
  const flagSucceeded = flagMutation.isSuccess;
  const succeededFlagTakeId = flagSucceeded ? (flagMutation.variables?.takeId ?? null) : null;
  useEffect(() => {
    if (!flagSucceeded) return;
    setFlagTakeId((current) => {
      if (current !== null) focusFlagButtonFor.current = succeededFlagTakeId ?? current;
      return null;
    });
  }, [flagSucceeded, succeededFlagTakeId]);

  const refresh = () => void takesQuery.refetch({ cancelRefetch: true });

  const hasViewerFrame = Boolean(
    focusedTake || (shot.selected_take_id && shot.last_frame_asset_id),
  );
  // Before any take exists the first frame is the picture the take will start from: show it
  // in the viewer instead of an empty well (status overlays below still cover it).
  const firstFrameInViewer = !hasViewerFrame && Boolean(shot.first_frame_asset_id);
  const previousShot = shot.previous_shot_id
    ? shots.find((candidate) => candidate.id === shot.previous_shot_id)
    : undefined;
  const isGenerating =
    hasActiveTask || shot.generation_state === "running" || shot.generation_state === "queued";

  return (
    <section
      ref={panelRef}
      aria-labelledby={headingId}
      data-testid={`shot-take-review-${shot.id}`}
      className="flex min-w-0 flex-col gap-3 lg:h-full lg:min-h-0"
    >
      <h4 id={headingId} className="sr-only">
        {t("takes.heading", { label: shotLabel(shot) })}
      </h4>

      {/* The stage fits the largest frame of the project's ratio (16:9, 9:16, 1:1, 21:9) into this
          box; below lg the box has its own height because the section is content-sized. */}
      {/* Below lg the stage is as tall as the frame needs at the page width (no empty band above
          and below a wide frame on a phone), capped at 52dvh / 26rem. */}
      <AspectStage
        ratio={aspect.ratio}
        className="h-(--viewer-h) w-full lg:h-auto lg:flex-1"
        style={
          {
            "--viewer-h": `min(52dvh, 26rem, calc((100vw - 2rem) / ${aspectRatioValue(aspect.ratio)}))`,
          } as CSSProperties
        }
      >
        <div
          data-testid="shot-viewer"
          className={cn(
            "relative flex size-full items-center justify-center overflow-hidden rounded-2xl bg-media-well shadow-viewer",
            !hasViewerFrame && !firstFrameInViewer && "hatch",
          )}
        >
          {playing && focusedTake ? (
            <TakeMedia
              assetId={focusedTake.asset_id}
              label={t("frames.mediaOf", { label: takeLabel(focusedTake) })}
              maxBytes={TAKE_PREVIEW_MAX_BYTES}
              variant="hero"
              fill
              still={false}
              onVideo={setVideo}
            />
          ) : focusedTake ? (
            <TakeMedia
              assetId={focusedTake.last_frame_asset_id}
              label={t("frames.viewerLastOf", { label: takeLabel(focusedTake) })}
              maxBytes={FRAME_PREVIEW_MAX_BYTES}
              variant="hero"
              fill
              still
              emptyText={t("frames.noLast")}
            />
          ) : firstFrameInViewer ? (
            <>
              <TakeMedia
                assetId={shot.first_frame_asset_id}
                label={t("frames.viewerFirstOf", { label: shotLabel(shot) })}
                maxBytes={FRAME_PREVIEW_MAX_BYTES}
                variant="hero"
                fill
                still
                emptyText={t("frames.noTakeYet")}
              />
              <span
                data-testid="shot-viewer-first-frame"
                className="pointer-events-none absolute bottom-3 left-3 rounded-full bg-black/60 px-2.5 py-1 text-xs font-medium text-white backdrop-blur-sm"
              >
                {t("frames.viewerFirstFrameBadge")}
              </span>
            </>
          ) : (
            <TakeMedia
              assetId={shot.selected_take_id ? shot.last_frame_asset_id : null}
              label={t("frames.viewerLastOf", { label: shotLabel(shot) })}
              maxBytes={FRAME_PREVIEW_MAX_BYTES}
              variant="hero"
              fill
              still
              emptyText={t("frames.noTakeYet")}
            />
          )}
          {!hasViewerFrame && shot.generation_state === "blocked_upstream_frame" && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-media-well/90 hatch p-6 text-center">
              <p className="text-sm font-semibold text-destructive">
                {t("frames.viewerBlockedUpstream", {
                  shot: shotLabel(shot),
                  previous: previousShot ? shotLabel(previousShot) : (shot.previous_shot_id ?? "—"),
                })}
              </p>
              <p className="max-w-sm text-xs text-muted-foreground">
                {t("frames.viewerBlockedUpstreamHint", {
                  previous: previousShot ? shotLabel(previousShot) : (shot.previous_shot_id ?? "—"),
                })}
              </p>
              {previousShot && onSelectShot && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="mt-1 rounded-full"
                  onClick={() => onSelectShot(previousShot.id)}
                >
                  {t("frames.openPredecessor", { shot: shotLabel(previousShot) })}
                </Button>
              )}
            </div>
          )}
          {!hasViewerFrame && shot.generation_state === "blocked_reference" && (
            <div className="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center px-4">
              <span className="rounded-full border border-destructive/40 bg-destructive/15 px-3 py-1 text-xs font-medium text-destructive">
                {t("frames.viewerBlockedReference", { shot: shotLabel(shot) })}
              </span>
            </div>
          )}
          {!hasViewerFrame && shot.generation_state === "failed" && (
            <div className="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center px-4">
              <span className="rounded-full border border-destructive/40 bg-destructive/15 px-3 py-1 text-xs font-medium text-destructive">
                {t("frames.viewerFailed", { shot: shotLabel(shot) })}
              </span>
            </div>
          )}
          {!hasViewerFrame && isGenerating && (
            <div className="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center px-4">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/40 bg-primary/15 px-3 py-1 text-xs font-medium text-primary">
                <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                {t("frames.viewerGenerating", { shot: shotLabel(shot) })}
              </span>
            </div>
          )}
          {focusedTake && !playing && (
            <span className="pointer-events-none absolute top-3 left-3 rounded-md bg-black/45 px-2 py-0.5 font-mono text-xs text-white/80 backdrop-blur">
              T{focusedTake.take_number}
              {focusedTake.is_selected ? ` · ${t("takes.selected")}` : ""}
            </span>
          )}
        </div>
      </AspectStage>

      {focusedTake && (
        <TakeDetail
          take={focusedTake}
          previewOpen={playing}
          video={video}
          busy={busyTakeId === focusedTake.id}
          actionsEnabled={!actionPending}
          onTogglePreview={() =>
            setPreviewTakeId((current) => (current === focusedTake.id ? null : focusedTake.id))
          }
          onSelect={() => select(focusedTake.id)}
          onFlag={() => openFlag(focusedTake.id)}
          onClearFlag={() => clearFlag(focusedTake)}
          durationSeconds={shot.duration_seconds}
          fps={fps}
          onCheckSeam={() => seamMutation.mutate({ shotId: shot.id, takeId: focusedTake.id })}
          seamChecking={seamMutation.isPending}
          seamError={
            seamMutation.error && seamMutation.variables?.takeId === focusedTake.id
              ? actionErrorMessage(seamMutation.error, activeAdminToken, t("takes.seam.action"))
              : null
          }
          onCheckClip={() =>
            connection &&
            clipMutation.mutate({
              shotId: shot.id,
              takeId: focusedTake.id,
              connectionId: connection.id,
            })
          }
          clipChecking={clipMutation.isPending}
          clipDisabledReason={
            connection?.provider_type === "muse2api" ? null : t("takes.clip.noConnection")
          }
          clipError={
            clipMutation.error && clipMutation.variables?.takeId === focusedTake.id
              ? actionErrorMessage(clipMutation.error, activeAdminToken, t("takes.clip.action"))
              : null
          }
        >
          {flagTakeId === focusedTake.id && (
            <div className="glass mx-auto max-w-2xl rounded-2xl p-4">
              <ContinuityFlagForm
                projectId={projectId}
                take={focusedTake}
                shotLabel={shotLabel(shot)}
                connection={connection}
                modelId={modelId}
                regenerateDisabledReason={regenerateDisabledReason}
                isSubmitting={flagMutation.isPending}
                error={flagFeedback}
                onRefreshTakes={refresh}
                onSubmit={(request) =>
                  flagMutation.mutate({ shotId: shot.id, takeId: focusedTake.id, request })
                }
                onCancel={() => {
                  resetFlag();
                  closeFlagForm(focusedTake.id);
                }}
              />
            </div>
          )}
        </TakeDetail>
      )}

      <QueryState
        isLoading={takesQuery.isPending}
        isError={takesQuery.isError}
        hasData={Boolean(takesQuery.data)}
        isEmpty={false}
        loadingMessage={t("loadingTakes")}
        errorMessage={
          takesQuery.isError && !isAuthError(takesQuery.error)
            ? takeActionErrorMessage(takesQuery.error, "load")
            : authErrorMessage(takesQuery.error, activeAdminToken, t("resources.takes"))
        }
        emptyTitle={t("takes.emptyTitle")}
        emptyDescription={t("takes.emptyDescription")}
        onRetry={refresh}
      >
        <TakeStrip
          locked={flagTakeId !== null}
          takes={takes}
          focusedTakeId={focusedTake?.id ?? null}
          compareMode={compareMode}
          compareIds={displayIds}
          onFocus={focusTake}
          onToggleCompare={toggleCompare}
          trailing={
            <>
              {isGenerating && (
                <li className="shrink-0">
                  <div
                    aria-label={t("frames.generatingTake", { number: takes.length + 1 })}
                    className={cn(
                      "relative overflow-hidden rounded-lg border-2 border-primary/50 bg-muted shimmer [--shimmer-color:color-mix(in_srgb,var(--warning)_30%,transparent)]",
                      aspect.portrait ? "w-12" : "w-24",
                    )}
                    style={{ aspectRatio: aspect.ratio }}
                  >
                    <span className="absolute bottom-1 left-1.5 rounded bg-black/55 px-1 font-mono text-xs text-primary">
                      T{takes.length + 1}…
                    </span>
                  </div>
                </li>
              )}
              <li className="shrink-0">
                <button
                  type="button"
                  onClick={onNewTake ?? undefined}
                  disabled={!onNewTake}
                  aria-label={t("takes.newTake")}
                  title={t("takes.newTake")}
                  className={cn(
                    "flex flex-col items-center justify-center gap-0.5 rounded-lg border-2 border-dashed border-border text-muted-foreground transition-colors hover:border-foreground/40 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-40",
                    aspect.portrait ? "w-12" : "w-24",
                  )}
                  style={{ aspectRatio: aspect.ratio }}
                >
                  <Plus className="size-4" aria-hidden="true" />
                  {/* A bare "+" did not say what it adds; portrait wells are too narrow. */}
                  {!aspect.portrait && (
                    <span aria-hidden="true" className="text-xs leading-tight">
                      {t("takes.newTakeShort")}
                    </span>
                  )}
                </button>
              </li>
              <li className="flex shrink-0 items-center gap-1 self-center pl-1">
                {takes.length > 1 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8 rounded-full"
                    ref={compareButtonRef}
                    aria-pressed={compareMode}
                    aria-expanded={compareOpen}
                    onClick={() => {
                      if (!compareMode) setCompareMode(true);
                      else if (compareIds.length === 2) setCompareOpen(true);
                      else setCompareMode(false);
                    }}
                  >
                    <Columns2 aria-hidden="true" />
                    {compareMode && compareIds.length === 2
                      ? t("takes.openCompare")
                      : t("takes.compareAB")}
                  </Button>
                )}
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="size-8 rounded-full"
                  onClick={refresh}
                  aria-busy={takesQuery.isFetching}
                  aria-label={t("takes.refreshNamed", { label: shotLabel(shot) })}
                  title={t("takes.refreshNamed", { label: shotLabel(shot) })}
                >
                  <RefreshCw
                    className={cn(takesQuery.isFetching && "animate-spin")}
                    aria-hidden="true"
                  />
                </Button>
              </li>
            </>
          }
        />
        {compareMode && (
          <p className="text-center text-xs text-muted-foreground" aria-live="polite">
            {displayIds.length === 2
              ? t("takes.pair", {
                  a: takeLabelFor(takeById, displayIds[0]!),
                  b: takeLabelFor(takeById, displayIds[1]!),
                })
              : t("takes.chooseTwo", { count: compareIds.length })}
          </p>
        )}
        {takesQuery.data && takes.length === 0 && !isGenerating && (
          <p className="text-center text-xs text-muted-foreground">{t("takes.emptyDescription")}</p>
        )}
      </QueryState>

      <div className="space-y-2 empty:hidden" aria-live="polite">
        {selectMutation.isPending && (
          <p role="status" className="text-center text-sm text-muted-foreground">
            <LoaderCircle className="mr-2 inline size-4 animate-spin" aria-hidden="true" />
            {t("takes.selecting", { take: takeLabelFor(takeById, selectTakeId) })}
          </p>
        )}
        {selectMutation.data && (
          <SelectionResult
            selection={selectMutation.data}
            takeName={takeLabelFor(takeById, selectMutation.data.selected_take_id)}
            shots={shots}
            onDismiss={resetSelect}
          />
        )}
        {selectMutation.error && (
          <p
            role="alert"
            className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
          >
            {takeActionErrorMessage(selectMutation.error, "select")}
          </p>
        )}
        {flagMutation.data && (
          <FlagResult
            projectId={projectId}
            result={flagMutation.data}
            takeName={takeLabelFor(takeById, flagMutation.data.take_id)}
            onDismiss={resetFlag}
          />
        )}
        {flagFeedback && flagTakeId === null && (
          <p
            role="alert"
            className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
          >
            {flagFeedback.message}
          </p>
        )}
      </div>

      {composer}

      <Dialog
        open={comparePair !== null}
        onOpenChange={(open) => {
          if (!open) closeCompare();
        }}
      >
        <DialogContent
          className="max-h-[90dvh] overflow-y-auto sm:max-w-5xl"
          closeLabel={t("takes.closeCompare")}
          aria-describedby={undefined}
        >
          <DialogTitle className="sr-only">{t("takes.compareAB")}</DialogTitle>
          {compareQuery.isPending && (
            <p role="status" className="text-sm text-muted-foreground">
              {t("takes.loadingComparison")}
            </p>
          )}
          {compareQuery.isError && (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
            >
              {takeActionErrorMessage(compareQuery.error, "compare")}
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void compareQuery.refetch()}
              >
                {t("retry")}
              </Button>
            </div>
          )}
          {comparison && (
            <TakeCompare
              comparison={comparison}
              selectingTakeId={selectMutation.isPending ? selectTakeId : null}
              canSelect={!actionPending}
              onSelect={select}
              onSwap={() => setSwapped((current) => !current)}
              onClose={closeCompare}
              takes={takeById}
            />
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}

function takeLabelFor(takes: Map<string, ShotTake>, takeId: string | null): string {
  if (!takeId) return i18n.t("shot-board:takes.theTake");
  const take = takes.get(takeId);
  return take ? takeLabel(take) : i18n.t("shot-board:takes.takeById", { id: takeId });
}

function SelectionResult({
  selection,
  takeName,
  shots,
  onDismiss,
}: {
  selection: ShotTakeSelection;
  takeName: string;
  shots: readonly ProjectShot[];
  onDismiss: () => void;
}) {
  const { t } = useTranslation("shot-board");
  const downstream = downstreamShotLabels(selection.propagated_downstream_shots, shots);
  return (
    <div
      role="status"
      data-testid="take-selection-result"
      className="space-y-2 rounded-md border border-success/30 bg-success/5 p-3 text-sm"
    >
      <p className="font-medium text-success">{t("selection.selected", { take: takeName })}</p>
      <p>
        {t("selection.lastFrame")}{" "}
        {selection.last_frame_asset_id ? (
          <span className="break-all font-mono text-xs">{selection.last_frame_asset_id}</span>
        ) : (
          t("selection.noLastFrame")
        )}
      </p>
      {downstream.length > 0 ? (
        <div>
          <p>{t("selection.downstream")}</p>
          <ul className="ml-5 list-disc" data-testid="take-selection-downstream">
            {downstream.map((label) => (
              <li key={label}>{label}</li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="text-muted-foreground">{t("selection.noDownstream")}</p>
      )}
      <Button type="button" size="sm" variant="ghost" onClick={onDismiss}>
        {t("dismiss")}
      </Button>
    </div>
  );
}

function FlagResult({
  projectId,
  result,
  takeName,
  onDismiss,
}: {
  projectId: string;
  result: ContinuityFlagResult;
  takeName: string;
  onDismiss: () => void;
}) {
  const { t } = useTranslation("shot-board");
  return (
    <div
      role="status"
      data-testid="take-flag-result"
      className="space-y-2 rounded-md border border-border bg-muted/30 p-3 text-sm"
    >
      <p className="font-medium">
        {result.continuity_flagged
          ? t("flagResult.saved", { take: takeName })
          : t("flagResult.cleared", { take: takeName })}
      </p>
      {result.regenerated_task_id ? (
        <p>
          {t("flagResult.regenQueued")}{" "}
          <span className="break-all font-mono text-xs" data-testid="regenerated-task-id">
            {result.regenerated_task_id}
          </span>
          .
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        {result.regenerated_task_id && (
          <QueueMonitorLink projectId={projectId} label={t("flagResult.followRegen")} />
        )}
        <Button type="button" size="sm" variant="ghost" onClick={onDismiss}>
          {t("dismiss")}
        </Button>
      </div>
    </div>
  );
}
