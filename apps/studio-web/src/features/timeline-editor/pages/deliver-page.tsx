import { ArrowRight, CheckCircle2, Download, LoaderCircle, Play, RefreshCw, X } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { FrameAmbient } from "@/components/shared/ambient-backdrop";
import { AspectStage } from "@/components/shared/aspect-stage";
import { ConfirmActionDialog } from "@/components/shared/confirm-action-dialog";
import { TakeMedia } from "@/components/shared/take-media";
import { Button } from "@/components/ui/button";
import { useProjectShots } from "@/entities/shot/api";
import { posterFrame } from "@/entities/shot/poster";
import {
  useCancelExport,
  useDownloadExportedAsset,
  useLaunchTimelineExport,
  useProjectTimeline,
  useProjectTimelineExports,
  useTimelineExportStatus,
} from "@/features/timeline-editor/api";
import {
  audioSummaryText,
  draftAudioTracks,
  exportAudioSummary,
} from "@/features/timeline-editor/audio-tracks";
import { clipPosterAssetId } from "@/features/timeline-editor/clip-draft";
import {
  EXPORT_ASPECT_RATIOS,
  EXPORT_DOWNLOAD_MAX_BYTES,
  EXPORT_PREVIEW_MAX_BYTES,
  RESOLUTIONS_BY_ASPECT,
  defaultResolutionFor,
  isExportAspectRatio,
  skippedExportFeatures,
  titleCardSeconds,
} from "@/features/timeline-editor/export-options";
import {
  defaultExportSession,
  exportFpsOptions,
  useExportSessionStore,
  type ExportSession,
} from "@/features/timeline-editor/export-session-store";
import { formatTimecode } from "@/features/timeline-editor/timecode";
import { ApiError } from "@/lib/api/client";
import { actionErrorMessage, authErrorMessage } from "@/lib/api/errors";
import { formatNumber, formatSeconds } from "@/lib/i18n/formatters";
import { MediaAspectContext, parseMediaAspect } from "@/lib/media/aspect";
import { useSessionStore } from "@/lib/stores/session-store";
import { cn } from "@/lib/utils";

const EMPTY_CLIPS: never[] = [];
const FRAME_MAX_BYTES = 20 * 1024 * 1024;
const MB = 1024 * 1024;

function megabytes(bytes: number): string {
  return formatNumber(bytes / MB, { maximumFractionDigits: 1 });
}

function stateBadgeClass(state: string): string {
  return state === "succeeded"
    ? "bg-success/15 text-success"
    : state === "failed"
      ? "bg-destructive/15 text-destructive"
      : state === "canceled"
        ? "bg-muted text-muted-foreground"
        : "bg-info/15 text-info";
}

function isCancelable(state: string | undefined): boolean {
  return state === "queued" || state === "running";
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

const CHOICE =
  "rounded-xl border px-3 py-2 text-left transition-colors focus-within:ring-2 focus-within:ring-ring has-[:checked]:border-primary has-[:checked]:bg-primary/10";

interface DeliverPageProps {
  projectId: string;
  /** Opens the Edit stage, where a timeline is assembled and edited. */
  onOpenEdit?: () => void;
}

/**
 * The Deliver stage: render the saved sequence to an MP4. It always exports what is saved;
 * unsaved clip edits stay in the Edit stage, which asks before they are discarded.
 */
export function DeliverPage({ projectId, onOpenEdit }: DeliverPageProps) {
  const { t } = useTranslation("timeline-editor");
  const activeAdminToken = useSessionStore((state) => state.adminToken);
  const timelineQuery = useProjectTimeline(projectId);
  const shotsQuery = useProjectShots(projectId);
  const launchExportMutation = useLaunchTimelineExport(projectId);
  const downloadAssetMutation = useDownloadExportedAsset(projectId);
  const cancelExportMutation = useCancelExport(projectId);
  const [confirmingCancelId, setConfirmingCancelId] = useState<string | null>(null);
  const idPrefix = useId();
  const timeline = timelineQuery.data;
  const storedSession = useExportSessionStore((state) => state.byProject[projectId]);
  const setSession = useExportSessionStore((state) => state.set);
  const session = storedSession ?? defaultExportSession(timeline);
  const updateSession = (patch: Partial<ExportSession>) =>
    setSession(projectId, { ...session, ...patch });
  const exportStatusQuery = useTimelineExportStatus(projectId, session.activeExportId);
  const exportsQuery = useProjectTimelineExports(projectId);
  const pollingStopped = exportStatusQuery.pollingStopped || exportsQuery.pollingStopped;
  const refreshExports = () => {
    if (session.activeExportId) void exportStatusQuery.refresh();
    void exportsQuery.refresh();
  };
  // The shown export was rendered from an earlier saved version of the sequence.
  const exportOutdated = Boolean(
    timeline && session.exportSequenceId && session.exportSequenceId !== timeline.sequence_id,
  );
  const isNoTimelineYet =
    timelineQuery.isError &&
    timelineQuery.error instanceof ApiError &&
    timelineQuery.error.status === 404;
  const clips = timeline?.manifest.video_clips ?? EMPTY_CLIPS;
  const skippedFeatures = timeline ? skippedExportFeatures(timeline) : [];
  // What the export mixes: unmuted tracks with a file, plus clip sources that have audio.
  const audioSummary = timeline
    ? audioSummaryText(
        exportAudioSummary(
          draftAudioTracks(timeline.manifest.audio_tracks),
          clips.map((clip) => clip.source_has_audio),
        ),
      )
    : "";
  const exportStatus = exportStatusQuery.data;
  const cancelableExport = isCancelable(exportStatus?.state);
  // A cancel outcome only matters for the export it was issued for (the one launched here or a
  // queued/running job in the history, which is how an export is cancelled after a reload).
  const cancelTargetId = cancelExportMutation.variables?.exportId ?? null;
  const cancelTooLateError =
    cancelExportMutation.error instanceof ApiError &&
    (cancelExportMutation.error.status === 409 ||
      cancelExportMutation.error.category === "export_already_finished");
  const cancelFinishedTooLateFor = (exportId: string | undefined) =>
    exportId !== undefined && cancelTargetId === exportId && cancelTooLateError;
  const cancelFailedFor = (exportId: string | undefined) =>
    exportId !== undefined &&
    cancelTargetId === exportId &&
    cancelExportMutation.isError &&
    !cancelTooLateError;
  const cancelPendingFor = (exportId: string) =>
    cancelExportMutation.isPending && cancelTargetId === exportId;
  const cancelFinishedTooLate = cancelFinishedTooLateFor(exportStatus?.export_id);
  const cancelFailed = cancelFailedFor(exportStatus?.export_id);
  const cancelExport = (exportId: string) => {
    setConfirmingCancelId(null);
    cancelExportMutation.mutate(exportId);
  };
  const cancelActiveExport = () => {
    if (exportStatus) cancelExport(exportStatus.export_id);
  };
  const historyItems = useMemo(
    () => (exportsQuery.data ?? []).filter((job) => job.export_id !== session.activeExportId),
    [exportsQuery.data, session.activeExportId],
  );
  // The confirmation stays open only while its export can still be cancelled.
  const confirmingCancel =
    confirmingCancelId !== null &&
    ((cancelableExport && exportStatus?.export_id === confirmingCancelId) ||
      historyItems.some((job) => job.export_id === confirmingCancelId && isCancelable(job.state)));
  const fpsOptions = exportFpsOptions(timeline);
  const timelineAspect =
    timeline && isExportAspectRatio(timeline.aspect_ratio) ? timeline.aspect_ratio : null;
  const letterboxed = timelineAspect !== null && session.aspectRatio !== timelineAspect;
  const titleSeconds = timeline ? titleCardSeconds(timeline) : 0;

  // Poster: the first clip's frame, persisted on the clip manifest or falling back to its shot.
  const posterAssetId = useMemo(() => {
    const first = [...clips].sort((a, b) => a.order_index - b.order_index)[0];
    if (!first) return null;
    const persisted = clipPosterAssetId(first);
    if (persisted) return persisted;
    const shot = shotsQuery.data?.find((candidate) => candidate.id === first.shot_id);
    return shot && first.take_id && shot.selected_take_id === first.take_id
      ? shot.last_frame_asset_id
      : null;
  }, [clips, shotsQuery.data]);
  // No timeline yet: the project's poster frame (the first take frame, else the first drawn first
  // frame, as on the overview), faded, so the stage previews the film instead of an empty box.
  const storyPosterAssetId = useMemo(
    () => (posterAssetId ? null : posterFrame(shotsQuery.data ?? [])),
    [posterAssetId, shotsQuery.data],
  );

  // Only preview the rendered video after a successful export of the currently saved sequence.
  const renderedPreviewAssetId =
    timeline &&
    !exportOutdated &&
    exportStatus?.state === "succeeded" &&
    exportStatus.sequence_id === timeline.sequence_id
      ? exportStatus.output_asset_id
      : null;
  const showingRenderedPreview = Boolean(renderedPreviewAssetId);
  const hasStageImage = Boolean(renderedPreviewAssetId ?? posterAssetId ?? storyPosterAssetId);
  const stageCaption = t(
    showingRenderedPreview
      ? "deliver.renderedPreview"
      : storyPosterAssetId
        ? "deliver.storyPoster"
        : "deliver.firstClipFrame",
  );
  // The heading describes what is exported: the rendered file once it exists, otherwise the
  // options chosen below (not the saved sequence's own settings).
  const headingFormat =
    showingRenderedPreview && exportStatus
      ? { resolution: exportStatus.resolution, fps: exportStatus.fps }
      : { resolution: session.resolution, fps: session.fps };

  // A new object every render would re-render every media consumer below the provider.
  const mediaAspect = useMemo(
    () => parseMediaAspect(showingRenderedPreview ? session.aspectRatio : timeline?.aspect_ratio),
    [showingRenderedPreview, session.aspectRatio, timeline?.aspect_ratio],
  );

  const launchExport = () => {
    if (!timeline) return;
    launchExportMutation.mutate(
      {
        sequence_id: timeline.sequence_id,
        resolution: session.resolution,
        aspect_ratio: session.aspectRatio,
        fps: session.fps,
      },
      {
        onSuccess: (launched) =>
          updateSession({
            activeExportId: launched.export_id,
            exportSequenceId: timeline.sequence_id,
          }),
      },
    );
  };

  return (
    <MediaAspectContext.Provider value={mediaAspect}>
      <div
        data-testid="deliver-page"
        data-project-id={projectId}
        className="relative isolate grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_34rem] lg:px-6 lg:pt-4"
      >
        <FrameAmbient assetId={posterAssetId ?? storyPosterAssetId} />
        <figure className="flex flex-col items-center gap-3 lg:items-end">
          <AspectStage
            ratio={mediaAspect.ratio}
            className={cn(
              "h-[min(64dvh,640px)] w-full lg:justify-end",
              storyPosterAssetId && "opacity-50",
            )}
          >
            <TakeMedia
              assetId={renderedPreviewAssetId ?? posterAssetId ?? storyPosterAssetId}
              label={t(
                showingRenderedPreview ? "deliver.renderedPreview" : "deliver.firstClipFrame",
              )}
              maxBytes={showingRenderedPreview ? EXPORT_PREVIEW_MAX_BYTES : FRAME_MAX_BYTES}
              variant="hero"
              fill
              still={!showingRenderedPreview}
              emptyText={t("deliver.noPreview")}
              onDemand={
                showingRenderedPreview
                  ? {
                      posterAssetId,
                      loadLabel: t("deliver.loadVideo"),
                      hint: t("deliver.loadVideoHint", {
                        mb: megabytes(EXPORT_PREVIEW_MAX_BYTES),
                      }),
                      tooLargeMessage: t("deliver.videoTooLarge", {
                        mb: megabytes(EXPORT_PREVIEW_MAX_BYTES),
                      }),
                    }
                  : undefined
              }
            />
            {timeline && (
              <span className="pointer-events-none absolute bottom-3 left-3 rounded-md bg-black/55 px-2 py-1 font-mono text-xs text-white backdrop-blur">
                {timeline.name} · {formatTimecode(timeline.total_duration_seconds)}
              </span>
            )}
            {/* The caption labels the frame on the frame itself, like the timeline chip. */}
            {hasStageImage && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-3 left-3 rounded-md bg-black/55 px-2 py-1 text-xs text-white backdrop-blur"
              >
                {stageCaption}
              </span>
            )}
          </AspectStage>
          {hasStageImage && <figcaption className="sr-only">{stageCaption}</figcaption>}
        </figure>

        <section
          aria-labelledby="deliver-heading"
          className="glass space-y-6 rounded-3xl p-6 sm:p-7"
        >
          <header className="space-y-2">
            {/* Without a timeline the heading itself says "Deliver"; do not say it twice. */}
            {timeline && (
              <p className="font-mono text-xs tracking-widest text-muted-foreground uppercase">
                {t("deliver.eyebrow")}
              </p>
            )}
            <h1 id="deliver-heading" className="text-3xl font-semibold tracking-tight">
              {timeline ? timeline.name : t("deliverTitle")}
            </h1>
            {timeline && (
              <p className="text-sm text-muted-foreground" data-testid="deliver-meta">
                {t(showingRenderedPreview ? "deliver.metaRendered" : "deliver.meta", {
                  clips: clips.length,
                  format: `${headingFormat.resolution} · ${headingFormat.fps} fps`,
                  duration: formatSeconds(timeline.total_duration_seconds),
                })}
              </p>
            )}
            {timeline &&
              (timeline.resolution !== headingFormat.resolution ||
                timeline.fps !== headingFormat.fps) && (
                <p
                  className="text-xs text-muted-foreground"
                  data-testid="deliver-sequence-settings"
                >
                  {t("deliver.sequenceSettings", {
                    format: `${timeline.resolution} · ${timeline.fps} fps`,
                  })}
                </p>
              )}
            {titleSeconds > 0 && timeline && (
              <p className="text-xs text-muted-foreground" data-testid="export-duration-note">
                {t("deliverMore.titleNote", {
                  seconds: formatNumber(timeline.total_duration_seconds, {
                    maximumFractionDigits: 2,
                  }),
                  title: formatNumber(titleSeconds, { maximumFractionDigits: 2 }),
                })}
              </p>
            )}
          </header>

          {timelineQuery.isPending ? (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
              {t("loadingTimeline")}
            </p>
          ) : timelineQuery.isError && !isNoTimelineYet ? (
            <p role="alert" className="text-sm text-destructive">
              {authErrorMessage(timelineQuery.error, activeAdminToken, t("resources.timeline"))}
            </p>
          ) : !timeline || clips.length === 0 ? (
            <div className="space-y-3 rounded-2xl border border-dashed border-border p-5">
              <p className="text-sm font-medium">
                {!timeline ? t("deliver.noTimeline") : t("deliver.noClips")}
              </p>
              <p className="text-sm text-muted-foreground">{t("deliver.noTimelineHint")}</p>
              {onOpenEdit && (
                <Button type="button" onClick={onOpenEdit}>
                  {t("deliver.goEdit")}
                  <ArrowRight aria-hidden="true" />
                </Button>
              )}
            </div>
          ) : (
            <>
              <fieldset className="space-y-2">
                <legend id={`${idPrefix}-aspect`} className="mb-2 text-xs text-muted-foreground">
                  {t("deliver.aspect")}
                </legend>
                <div
                  role="radiogroup"
                  aria-labelledby={`${idPrefix}-aspect`}
                  className="flex flex-wrap gap-1 rounded-xl border border-border bg-secondary/50 p-1"
                >
                  {EXPORT_ASPECT_RATIOS.map((aspect) => (
                    <label
                      key={aspect}
                      className={cn(
                        "cursor-pointer rounded-lg px-3 py-1.5 font-mono text-sm transition-colors focus-within:ring-2 focus-within:ring-ring",
                        session.aspectRatio === aspect
                          ? "bg-primary text-primary-foreground"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <input
                        type="radio"
                        name={`${projectId}-aspect`}
                        value={aspect}
                        checked={session.aspectRatio === aspect}
                        onChange={() =>
                          updateSession({
                            aspectRatio: aspect,
                            resolution: defaultResolutionFor(aspect),
                          })
                        }
                        className="sr-only"
                      />
                      {aspect}
                    </label>
                  ))}
                </div>
                {letterboxed && timelineAspect && (
                  <p
                    role="status"
                    data-testid="export-letterbox-notice"
                    className="text-xs text-warning"
                  >
                    {t("deliver.letterboxNotice", {
                      export: session.aspectRatio,
                      timeline: timelineAspect,
                    })}
                  </p>
                )}
              </fieldset>

              <fieldset className="space-y-2">
                <legend
                  id={`${idPrefix}-resolution`}
                  className="mb-2 text-xs text-muted-foreground"
                >
                  {t("deliver.resolution")}
                </legend>
                <div
                  role="radiogroup"
                  aria-labelledby={`${idPrefix}-resolution`}
                  className="grid grid-cols-2 gap-2"
                >
                  {RESOLUTIONS_BY_ASPECT[session.aspectRatio].map((resolution, index) => (
                    <label key={resolution} className={cn(CHOICE, "cursor-pointer border-border")}>
                      <input
                        type="radio"
                        name={`${projectId}-resolution`}
                        value={resolution}
                        checked={session.resolution === resolution}
                        onChange={() => updateSession({ resolution })}
                        className="sr-only"
                      />
                      <span className="block font-mono text-sm font-semibold">{resolution}</span>
                      <span className="block text-xs text-muted-foreground">
                        {session.aspectRatio} ·{" "}
                        {index === 0 ? t("deliver.presetFull") : t("deliver.presetLight")}
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>

              <fieldset className="space-y-2">
                <legend id={`${idPrefix}-fps`} className="mb-2 text-xs text-muted-foreground">
                  {t("deliver.fps")}
                </legend>
                <div
                  role="radiogroup"
                  aria-labelledby={`${idPrefix}-fps`}
                  className="inline-flex gap-1 rounded-xl border border-border bg-secondary/50 p-1"
                >
                  {fpsOptions.map((fps) => (
                    <label
                      key={fps}
                      className={cn(
                        "cursor-pointer rounded-lg px-3 py-1.5 text-sm transition-colors focus-within:ring-2 focus-within:ring-ring",
                        session.fps === fps
                          ? "bg-primary text-primary-foreground"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <input
                        type="radio"
                        name={`${projectId}-fps`}
                        value={fps}
                        checked={session.fps === fps}
                        onChange={() => updateSession({ fps })}
                        className="sr-only"
                      />
                      {fps} fps
                    </label>
                  ))}
                </div>
              </fieldset>

              <dl className="grid gap-2 text-sm">
                <div data-testid="export-contents" className="grid grid-cols-[6rem_1fr] gap-3">
                  <dt className="pt-0.5 font-mono text-xs font-semibold text-success">
                    {t("deliver.willInclude")}
                  </dt>
                  <dd className="text-muted-foreground">
                    <ul className="space-y-1">
                      <li>{t("deliverMore.contentsClips", { count: clips.length })}</li>
                      <li>
                        {t("deliverMore.contentsFormat", {
                          resolution: session.resolution,
                          fps: session.fps,
                        })}
                      </li>
                      <li data-testid="export-contents-audio">{audioSummary}</li>
                    </ul>
                  </dd>
                </div>
                {skippedFeatures.length > 0 && (
                  <div
                    data-testid="export-skipped-features"
                    className="grid grid-cols-[6rem_1fr] gap-3"
                  >
                    <dt className="pt-0.5 font-mono text-xs font-semibold text-warning">
                      {t("deliver.willNotInclude")}
                    </dt>
                    <dd className="text-muted-foreground">
                      <ul className="space-y-1">
                        {skippedFeatures.map((feature) => (
                          <li key={feature}>{t(`features.${feature}`)}</li>
                        ))}
                      </ul>
                    </dd>
                  </div>
                )}
              </dl>

              <div className="flex flex-wrap items-center gap-3">
                <Button
                  type="button"
                  size="lg"
                  disabled={launchExportMutation.isPending}
                  onClick={launchExport}
                >
                  {launchExportMutation.isPending ? (
                    <LoaderCircle className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Play aria-hidden="true" />
                  )}
                  {launchExportMutation.isPending ? t("deliver.queueing") : t("deliver.export")}
                </Button>
                <span className="text-xs text-muted-foreground">{t("deliver.verifyNote")}</span>
              </div>
              {launchExportMutation.isError && (
                <p role="alert" className="text-xs text-destructive">
                  {actionErrorMessage(
                    launchExportMutation.error,
                    activeAdminToken,
                    t("actions.launchExport"),
                  )}
                </p>
              )}
            </>
          )}

          {session.activeExportId && exportStatusQuery.isPending && (
            <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
              <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
              {t("deliverMore.statusLoading")}
            </p>
          )}

          {session.activeExportId && exportStatusQuery.isError && (
            <div role="alert" className="space-y-2 text-xs text-destructive">
              <p>
                {authErrorMessage(
                  exportStatusQuery.error,
                  activeAdminToken,
                  t("resources.exportStatus"),
                )}
                {exportStatus ? t("deliverMore.statusStale") : ""}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={exportStatusQuery.isFetching}
                onClick={() => void exportStatusQuery.refetch()}
              >
                {t("deliverMore.statusRetry")}
              </Button>
            </div>
          )}

          {pollingStopped && (
            <div
              role="status"
              data-testid="export-polling-stopped"
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning"
            >
              <span>{t("deliver.pollingStopped")}</span>
              <Button type="button" variant="outline" size="sm" onClick={refreshExports}>
                <RefreshCw aria-hidden="true" />
                {t("deliver.pollingRefresh")}
              </Button>
            </div>
          )}

          {exportStatus && (
            <section
              aria-labelledby={`${idPrefix}-status`}
              data-testid="export-job-status"
              data-state={exportStatus.state}
              className="space-y-3 rounded-2xl border border-border bg-secondary/30 p-4"
            >
              <div className="flex items-center justify-between gap-2">
                <h2 id={`${idPrefix}-status`} className="text-sm font-semibold">
                  {t("deliverMore.status")}
                </h2>
                <span
                  className={cn(
                    "rounded-full px-2.5 py-0.5 font-mono text-xs font-semibold",
                    stateBadgeClass(exportStatus.state),
                  )}
                >
                  {t(`deliverMore.states.${exportStatus.state}`, {
                    defaultValue: exportStatus.state,
                  })}
                </span>
              </div>
              <dl className="grid grid-cols-2 gap-2 text-xs">
                <div>
                  <dt className="text-muted-foreground">{t("deliverMore.exportId")}</dt>
                  <dd className="truncate font-mono">{exportStatus.export_id}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">{t("deliverMore.codecs")}</dt>
                  <dd className="font-mono">
                    {exportStatus.video_codec} / {exportStatus.audio_codec}
                  </dd>
                </div>
              </dl>
              {exportOutdated && (
                <p data-testid="export-outdated" className="text-xs font-medium text-warning">
                  {t("deliverMore.previousVersion")}
                </p>
              )}
              {exportStatus.message && <p className="text-xs">{exportStatus.message}</p>}
              {exportStatus.unsupported_features.length > 0 && (
                <p className="text-xs text-warning">
                  {t("deliverMore.skipped")}{" "}
                  <span className="font-mono">{exportStatus.unsupported_features.join(", ")}</span>
                </p>
              )}
              {exportStatus.ffprobe_verification && (
                <p className="flex items-center gap-1 text-xs font-semibold text-success">
                  <CheckCircle2 className="size-3.5" aria-hidden="true" />
                  {t("deliverMore.verified")}
                </p>
              )}
              {exportStatus.state === "canceled" && (
                <p data-testid="export-canceled-note" className="text-xs text-muted-foreground">
                  {t("exportCancel.canceledNote")}
                </p>
              )}
              {cancelFinishedTooLate && (
                <p
                  role="status"
                  data-testid="export-cancel-too-late"
                  className="text-xs text-muted-foreground"
                >
                  {t("exportCancel.alreadyFinished")}
                </p>
              )}
              {cancelableExport && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={cancelExportMutation.isPending}
                  onClick={() => setConfirmingCancelId(exportStatus.export_id)}
                >
                  {cancelExportMutation.isPending ? (
                    <LoaderCircle className="animate-spin" aria-hidden="true" />
                  ) : (
                    <X aria-hidden="true" />
                  )}
                  {cancelExportMutation.isPending
                    ? t("exportCancel.canceling")
                    : t("exportCancel.button")}
                </Button>
              )}
              {cancelFailed && (
                <div role="alert" className="space-y-2 text-xs text-destructive">
                  <p>
                    {actionErrorMessage(
                      cancelExportMutation.error,
                      activeAdminToken,
                      t("exportCancel.action"),
                    )}
                  </p>
                  {cancelableExport && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={cancelExportMutation.isPending}
                      onClick={cancelActiveExport}
                    >
                      {t("exportCancel.retry")}
                    </Button>
                  )}
                </div>
              )}
              {exportStatus.state === "succeeded" && exportStatus.output_asset_id && (
                <Button
                  type="button"
                  variant="outline"
                  className="w-full"
                  disabled={downloadAssetMutation.isPending}
                  onClick={() =>
                    downloadAssetMutation.mutate({
                      assetId: exportStatus.output_asset_id!,
                      filename: `${projectId}-export-${exportStatus.export_id}.mp4`,
                    })
                  }
                >
                  <Download aria-hidden="true" />
                  {t("deliverMore.download", { asset: exportStatus.output_asset_id })}
                </Button>
              )}
            </section>
          )}

          {confirmingCancel && confirmingCancelId && (
            <ConfirmActionDialog
              destructive
              title={t("exportCancel.confirmTitle")}
              confirmLabel={t("exportCancel.confirmLabel")}
              isSubmitting={cancelExportMutation.isPending}
              onConfirm={() => cancelExport(confirmingCancelId)}
              onCancel={() => setConfirmingCancelId(null)}
            >
              <p>{t("exportCancel.confirmBody")}</p>
            </ConfirmActionDialog>
          )}

          {downloadAssetMutation.progress && (
            <div
              role="status"
              data-testid="export-download-progress"
              className="flex items-center justify-between gap-2 text-xs text-muted-foreground"
            >
              <span>
                {downloadAssetMutation.progress.total !== null
                  ? t("deliver.downloadingProgress", {
                      loaded: megabytes(downloadAssetMutation.progress.loaded),
                      total: megabytes(downloadAssetMutation.progress.total),
                    })
                  : t("deliver.downloadingUnknown", {
                      loaded: megabytes(downloadAssetMutation.progress.loaded),
                    })}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={downloadAssetMutation.cancel}
              >
                <X aria-hidden="true" />
                {t("deliver.downloadCancel")}
              </Button>
            </div>
          )}
          {downloadAssetMutation.isError && (
            <p
              role={isAbortError(downloadAssetMutation.error) ? "status" : "alert"}
              className={cn(
                "text-xs",
                isAbortError(downloadAssetMutation.error)
                  ? "text-muted-foreground"
                  : "text-destructive",
              )}
            >
              {isAbortError(downloadAssetMutation.error)
                ? t("deliver.downloadCanceled")
                : downloadAssetMutation.error instanceof ApiError &&
                    downloadAssetMutation.error.category === "too_large"
                  ? t("deliver.downloadTooLarge", { mb: megabytes(EXPORT_DOWNLOAD_MAX_BYTES) })
                  : actionErrorMessage(
                      downloadAssetMutation.error,
                      activeAdminToken,
                      t("actions.download"),
                    )}
            </p>
          )}

          <section
            aria-labelledby={`${idPrefix}-history`}
            data-testid="export-history"
            className="space-y-3 border-t border-border pt-4"
          >
            <div className="flex items-center justify-between gap-2">
              <h2
                id={`${idPrefix}-history`}
                className="font-mono text-xs tracking-wider text-muted-foreground uppercase"
              >
                {t("deliver.historyTitle")}
              </h2>
              {historyItems.length > 0 && (
                <span className="font-mono text-xs text-muted-foreground">
                  {historyItems.length}
                </span>
              )}
            </div>

            {exportsQuery.isPending ? (
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                {t("deliver.historyLoading")}
              </p>
            ) : exportsQuery.isError ? (
              <div
                role="alert"
                className="flex items-center justify-between gap-2 text-xs text-destructive"
              >
                <span>
                  {authErrorMessage(
                    exportsQuery.error,
                    activeAdminToken,
                    t("resources.exportStatus"),
                  )}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={exportsQuery.isFetching}
                  onClick={() => void exportsQuery.refetch()}
                >
                  {t("deliverMore.statusRetry")}
                </Button>
              </div>
            ) : historyItems.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {session.activeExportId
                  ? t("deliver.historyEmptyOther")
                  : t("deliver.historyEmpty")}
              </p>
            ) : (
              <ul className="space-y-2">
                {historyItems.map((job) => {
                  const isOlderSeq = Boolean(timeline && job.sequence_id !== timeline.sequence_id);
                  return (
                    <li
                      key={job.export_id}
                      data-testid="export-history-item"
                      data-export-id={job.export_id}
                      data-state={job.state}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-secondary/20 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-medium">{job.export_id}</span>
                          <span
                            className={cn(
                              "rounded-full px-2 py-0.5 font-mono text-xs font-semibold",
                              stateBadgeClass(job.state),
                            )}
                          >
                            {t(`deliverMore.states.${job.state}`, { defaultValue: job.state })}
                          </span>
                          {isOlderSeq && (
                            <span className="font-mono text-xs text-warning">
                              {t("deliver.historyPreviousSeq")}
                            </span>
                          )}
                        </div>
                        <p className="font-mono text-muted-foreground">
                          {job.resolution} · {job.aspect_ratio} · {job.fps} fps
                        </p>
                        {job.message && <p className="text-muted-foreground">{job.message}</p>}
                        {cancelFinishedTooLateFor(job.export_id) && (
                          <p
                            role="status"
                            data-testid="export-cancel-too-late"
                            className="text-muted-foreground"
                          >
                            {t("exportCancel.alreadyFinished")}
                          </p>
                        )}
                        {cancelFailedFor(job.export_id) && (
                          <p role="alert" className="text-destructive">
                            {actionErrorMessage(
                              cancelExportMutation.error,
                              activeAdminToken,
                              t("exportCancel.action"),
                            )}
                          </p>
                        )}
                      </div>
                      {isCancelable(job.state) && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          aria-label={t("exportCancel.historyButton", { id: job.export_id })}
                          disabled={cancelExportMutation.isPending}
                          onClick={() => setConfirmingCancelId(job.export_id)}
                        >
                          {cancelPendingFor(job.export_id) ? (
                            <LoaderCircle className="animate-spin" aria-hidden="true" />
                          ) : (
                            <X aria-hidden="true" />
                          )}
                          {cancelPendingFor(job.export_id)
                            ? t("exportCancel.canceling")
                            : t("exportCancel.button")}
                        </Button>
                      )}
                      {job.state === "succeeded" && job.output_asset_id && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={downloadAssetMutation.isPending}
                          onClick={() =>
                            downloadAssetMutation.mutate({
                              assetId: job.output_asset_id!,
                              filename: `${projectId}-export-${job.export_id}.mp4`,
                            })
                          }
                        >
                          <Download aria-hidden="true" />
                          {t("deliverMore.download", { asset: job.output_asset_id })}
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </section>
      </div>
    </MediaAspectContext.Provider>
  );
}

export default DeliverPage;
