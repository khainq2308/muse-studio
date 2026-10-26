import {
  AlertTriangle,
  LoaderCircle,
  Music,
  RotateCcw,
  Save,
  Subtitles,
  Wand2,
} from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmActionDialog } from "@/components/shared/confirm-action-dialog";
import { Button } from "@/components/ui/button";
import { useProjectShots } from "@/entities/shot/api";
import { navigatorOrder } from "@/entities/shot/order";
import {
  useAssembleTimeline,
  useProjectTimeline,
  type TimelineAssembleRequest,
  type TimelineSequence,
} from "@/features/timeline-editor/api";
import {
  DEFAULT_ASSEMBLY_SETTINGS,
  MAX_TRANSITION_DURATION_SECONDS,
  type AssemblySettings,
} from "@/features/timeline-editor/assembly-settings";
import {
  carryOverAudioTracks,
  clipErrorFromApi,
  draftFromClips,
  errorCount,
  isDraftDirty,
  layoutClips,
  moveClip,
  removeClip,
  toCustomClips,
  updateClip,
  validateDraft,
  type ClipPatch,
  type DraftClip,
} from "@/features/timeline-editor/clip-draft";
import { ClipInspector } from "@/features/timeline-editor/components/clip-inspector";
import { ClipViewer } from "@/features/timeline-editor/components/clip-viewer";
import { SequenceSettings } from "@/features/timeline-editor/components/sequence-settings";
import { SortableVideoTrack } from "@/features/timeline-editor/components/sortable-video-track";
import { TakeBin } from "@/features/timeline-editor/components/take-bin";
import { isExportAspectRatio } from "@/features/timeline-editor/export-options";
import {
  formatTimecode,
  pixelsPerSecondFor,
  rulerTicks,
} from "@/features/timeline-editor/timecode";
import { ApiError } from "@/lib/api/client";
import { actionErrorMessage, authErrorMessage } from "@/lib/api/errors";
import { MediaAspectContext, parseMediaAspect } from "@/lib/media/aspect";
import { useSessionStore } from "@/lib/stores/session-store";
import { cn } from "@/lib/utils";

const MIN_CROSS_DISSOLVE_DURATION_SECONDS = 0.2;
/** Room after the last clip so the final ruler label is not clipped by the scroll edge. */
const TRACK_END_PADDING_PX = 64;
const SAVE_SHORTCUT =
  typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform) ? "⌘S" : "Ctrl S";
const LANE_LABEL = "w-16 shrink-0 pt-1 font-mono text-xs tracking-wider text-muted-foreground";

function clampCrossDissolveDuration(value: number): number {
  if (!Number.isFinite(value)) return MIN_CROSS_DISSOLVE_DURATION_SECONDS;
  return Math.min(
    MAX_TRANSITION_DURATION_SECONDS,
    Math.max(MIN_CROSS_DISSOLVE_DURATION_SECONDS, value),
  );
}

/** TimelineAssembleIn.fps bounds. */
function assembleFps(fps: number): number | null {
  return Number.isInteger(fps) && fps >= 12 && fps <= 60 ? fps : null;
}

/**
 * Request that re-saves the loaded sequence with the edited clips. `assemble` replaces the whole
 * sequence, so everything GET /timeline returns is carried over (name, aspect ratio, fps, title
 * card, audio track entries, saved subtitle text). Legacy sequences saved before the manifest kept
 * `subtitle_content` return none; for those the caller confirms the subtitle loss.
 */
function clipEditRequest(
  timeline: TimelineSequence,
  clips: readonly DraftClip[],
  subtitleFormat: string,
  subtitleContent: string,
): TimelineAssembleRequest {
  const savedSubtitles = timeline.manifest.subtitle_content ?? "";
  const hasNewSubtitleText = subtitleContent.trim().length > 0;
  const effectiveSubtitles = hasNewSubtitleText ? subtitleContent : savedSubtitles;
  return {
    name: timeline.name,
    aspect_ratio: isExportAspectRatio(timeline.aspect_ratio) ? timeline.aspect_ratio : null,
    fps: assembleFps(timeline.fps),
    // Only used when building clips from shots; custom_clips define the sequence explicitly.
    allow_missing_shots: true,
    default_transition: "hard_cut",
    transition_duration_seconds: 0,
    title_card: timeline.manifest.title_card,
    subtitle_format: hasNewSubtitleText ? subtitleFormat : timeline.manifest.subtitle_format,
    subtitle_content: effectiveSubtitles,
    audio_tracks: carryOverAudioTracks(timeline.manifest.audio_tracks),
    custom_clips: toCustomClips(clips),
  };
}

function sameAssemblySettings(a: AssemblySettings, b: AssemblySettings): boolean {
  return (Object.keys(a) as Array<keyof AssemblySettings>).every((key) => a[key] === b[key]);
}

/** Request that builds the sequence from the shots' selected takes with the Sequence settings. */
function assembleRequest(settings: AssemblySettings): TimelineAssembleRequest {
  return {
    name: settings.sequenceName.trim() || DEFAULT_ASSEMBLY_SETTINGS.sequenceName,
    default_transition: settings.defaultTransition,
    transition_duration_seconds:
      settings.defaultTransition === "cross_dissolve"
        ? clampCrossDissolveDuration(settings.transitionDuration)
        : 0,
    allow_missing_shots: settings.allowMissingShots,
    subtitle_format: settings.subtitleFormat,
    subtitle_content: settings.subtitleContent,
    audio_tracks: settings.includeBgm
      ? [
          {
            name: settings.bgmName.trim() || "BGM Track",
            track_type: "music",
            volume: settings.bgmVolume,
            fade_in_seconds: 0.5,
            fade_out_seconds: 1.0,
            muted: false,
            asset_id: null,
          },
        ]
      : [],
  };
}

const EMPTY_CLIPS: never[] = [];

type InspectorTab = "clip" | "sequence";

interface TimelineEditorPageProps {
  projectId: string;
  /** Reports unsaved clip edits so the route can confirm before leaving the stage. */
  onDirtyChange?: (dirty: boolean) => void;
  /** Opens the Shot stage (where takes are generated and selected). */
  onOpenShots?: () => void;
}

/**
 * The Edit stage: the shots' selected takes, the selected clip large in the centre, its
 * inspector, and the sequence timeline below. Export happens in the Deliver stage from the
 * saved sequence.
 */
export function TimelineEditorPage({
  projectId,
  onDirtyChange,
  onOpenShots,
}: TimelineEditorPageProps) {
  const { t } = useTranslation("timeline-editor");
  const idPrefix = useId();
  const activeAdminToken = useSessionStore((state) => state.adminToken);
  const timelineQuery = useProjectTimeline(projectId);
  const shotsQuery = useProjectShots(projectId);
  const assembleMutation = useAssembleTimeline(projectId);
  const saveClipsMutation = useAssembleTimeline(projectId);

  const [settings, setSettings] = useState<AssemblySettings>(DEFAULT_ASSEMBLY_SETTINGS);
  // What the sequence settings looked like when they were last used (assembled) or, for the
  // subtitle fields, saved with the clips. Typed-but-unused settings count as unsaved work.
  const [settingsBaseline, setSettingsBaseline] =
    useState<AssemblySettings>(DEFAULT_ASSEMBLY_SETTINGS);
  const [tabChoice, setTabChoice] = useState<InspectorTab | null>(null);
  // Selection and draft are scoped to the sequence they were made in, so a re-assembled or saved
  // sequence with a new id starts again from its own clips instead of a stale draft.
  const [clipSelection, setClipSelection] = useState<{
    sequenceId: string | null;
    key: string | null;
  }>({ sequenceId: null, key: null });
  const [clipDraft, setClipDraft] = useState<{
    sequenceId: string | null;
    clips: DraftClip[] | null;
  }>({ sequenceId: null, clips: null });
  const [confirmingSubtitleLoss, setConfirmingSubtitleLoss] = useState(false);

  const timeline = timelineQuery.data;
  const timelineAspectRatio = timeline?.aspect_ratio;
  const mediaAspect = useMemo(() => parseMediaAspect(timelineAspectRatio), [timelineAspectRatio]);
  const isNoTimelineYet =
    timelineQuery.isError &&
    timelineQuery.error instanceof ApiError &&
    timelineQuery.error.status === 404;

  const sequenceId = timeline?.sequence_id ?? null;
  const clips = timeline?.manifest.video_clips ?? EMPTY_CLIPS;
  const audioTracks = timeline?.manifest.audio_tracks ?? [];
  const warnings = timeline?.warnings ?? [];

  const savedDraft = useMemo(() => draftFromClips(clips), [clips]);
  const draftClips =
    clipDraft.sequenceId === sequenceId && clipDraft.clips ? clipDraft.clips : savedDraft.clips;
  const isDirty = isDraftDirty(savedDraft.clips, draftClips);
  const { layouts, totalSeconds: draftTotalSeconds } = layoutClips(draftClips);
  const clipErrors = validateDraft(draftClips);
  const invalidClipCount = clipErrors.filter((errors) => errorCount(errors) > 0).length;
  const serverClipError = clipErrorFromApi(saveClipsMutation.error);
  const serverErrorClip = serverClipError ? (draftClips[serverClipError.index] ?? null) : null;
  const invalidKeys = new Set(
    draftClips.filter((_clip, index) => errorCount(clipErrors[index] ?? {}) > 0).map((c) => c.key),
  );
  if (serverErrorClip) invalidKeys.add(serverErrorClip.key);
  const canSaveClips =
    Boolean(timeline) &&
    isDirty &&
    draftClips.length > 0 &&
    invalidClipCount === 0 &&
    !saveClipsMutation.isPending;
  const isBusy = assembleMutation.isPending || saveClipsMutation.isPending;

  // Subtitle text and assembly settings are page state too: leaving or reloading with them
  // unused asks first. They do not lock Assemble or enable Save, which stay tied to the clips.
  const settingsDirty = !sameAssemblySettings(settings, settingsBaseline);
  const hasUnsavedWork = isDirty || settingsDirty;
  useEffect(() => {
    onDirtyChange?.(hasUnsavedWork);
  }, [hasUnsavedWork, onDirtyChange]);

  const selectedKey =
    clipSelection.sequenceId === sequenceId &&
    draftClips.some((clip) => clip.key === clipSelection.key)
      ? clipSelection.key
      : (draftClips[0]?.key ?? null);
  const selectedIndex = draftClips.findIndex((clip) => clip.key === selectedKey);
  const activeClip = selectedIndex >= 0 ? draftClips[selectedIndex]! : null;

  const orderedShots = useMemo(
    () => (shotsQuery.data ? navigatorOrder(shotsQuery.data) : undefined),
    [shotsQuery.data],
  );
  const shotsById = useMemo(
    () => new Map((shotsQuery.data ?? []).map((shot) => [shot.id, shot])),
    [shotsQuery.data],
  );
  // A clip's frame is persisted on the clip manifest, with fallback to the shot's selected take.
  const frameFor = (clip: DraftClip): string | null => {
    const persisted = clip.firstFrameAssetId || clip.lastFrameAssetId;
    if (persisted) return persisted;
    const shot = clip.shotId ? shotsById.get(clip.shotId) : undefined;
    return shot && clip.takeId && shot.selected_take_id === clip.takeId
      ? shot.last_frame_asset_id
      : null;
  };

  const commitDraft = (next: DraftClip[]) => {
    saveClipsMutation.reset();
    setConfirmingSubtitleLoss(false);
    setClipDraft({ sequenceId, clips: next });
  };
  const selectClip = (key: string | null) => {
    setClipSelection({ sequenceId, key });
    setTabChoice("clip");
  };
  const patchClip = (key: string, patch: ClipPatch) =>
    commitDraft(updateClip(draftClips, key, patch));
  const moveDraftClip = (from: number, to: number) => {
    const moved = draftClips[from];
    commitDraft(moveClip(draftClips, from, to));
    if (moved) selectClip(moved.key);
  };
  const removeDraftClip = (key: string) => {
    const index = draftClips.findIndex((clip) => clip.key === key);
    const next = removeClip(draftClips, key);
    commitDraft(next);
    selectClip(next[Math.min(Math.max(index, 0), next.length - 1)]?.key ?? null);
  };
  const discardDraft = () => {
    saveClipsMutation.reset();
    setConfirmingSubtitleLoss(false);
    setClipDraft({ sequenceId: null, clips: null });
  };
  const submitClipEdits = () => {
    if (!timeline) return;
    setConfirmingSubtitleLoss(false);
    const submitted = settings;
    saveClipsMutation.mutate(
      clipEditRequest(timeline, draftClips, settings.subtitleFormat, settings.subtitleContent),
      {
        onSuccess: () => {
          setClipDraft({ sequenceId: null, clips: null });
          // The subtitles travelled with the clip edits.
          setSettingsBaseline((current) => ({
            ...current,
            subtitleFormat: submitted.subtitleFormat,
            subtitleContent: submitted.subtitleContent,
          }));
        },
      },
    );
  };
  const requestSaveClipEdits = () => {
    if (!timeline || !canSaveClips) return;
    const savedSubtitles = timeline.manifest.subtitle_content ?? "";
    if (
      timeline.manifest.has_subtitles &&
      !settings.subtitleContent.trim() &&
      !savedSubtitles.trim()
    ) {
      setConfirmingSubtitleLoss(true);
      return;
    }
    submitClipEdits();
  };
  const assemble = () => {
    const submitted = settings;
    assembleMutation.mutate(assembleRequest(submitted), {
      onSuccess: () => setSettingsBaseline(submitted),
    });
  };

  // Cmd/Ctrl+S saves the clip draft through the same path as the Save button.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== "s") {
        return;
      }
      if (!isDirty) return;
      event.preventDefault();
      if (canSaveClips && !confirmingSubtitleLoss) requestSaveClipEdits();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const pixelsPerSecond = pixelsPerSecondFor(layouts.map((layout) => layout.effectiveSeconds));
  // The saved total also counts a title card; once the clips change, the draft defines the end.
  const sequenceEndSeconds = Math.max(
    draftTotalSeconds,
    isDirty ? 0 : (timeline?.total_duration_seconds ?? 0),
  );
  const ticks = rulerTicks(sequenceEndSeconds, pixelsPerSecond);
  const contentWidthPx = Math.ceil(sequenceEndSeconds * pixelsPerSecond);
  const trackWidthPx = contentWidthPx + TRACK_END_PADDING_PX;

  // The Sequence tab is where a project without a timeline starts.
  const tab: InspectorTab = tabChoice ?? (timeline ? "clip" : "sequence");
  const tabId = (value: InspectorTab) => `${idPrefix}-tab-${value}`;
  const panelId = (value: InspectorTab) => `${idPrefix}-panel-${value}`;
  const assembleError = assembleMutation.isError
    ? actionErrorMessage(assembleMutation.error, activeAdminToken, t("actions.assemble"))
    : null;
  const totalLabel = timeline
    ? t(isDirty ? "track.draftTotal" : "track.total", {
        time: formatTimecode(isDirty ? draftTotalSeconds : timeline.total_duration_seconds),
        count: isDirty ? draftClips.length : clips.length,
      })
    : null;

  return (
    <MediaAspectContext.Provider value={mediaAspect}>
      <div data-testid="timeline-editor-page" data-project-id={projectId}>
        <h1 className="sr-only">{t("editTitle")}</h1>
        {/* The stage fills the screen; when the timeline panel grows (warnings, confirmations) the
            page grows with it instead of squeezing the bin, viewer and inspector. */}
        <div className="grid gap-3 lg:min-h-[calc(100dvh-var(--app-chrome-h))] lg:grid-rows-[minmax(26rem,1fr)_auto]">
          <div className="grid min-h-0 gap-3 lg:grid-cols-[15rem_minmax(0,1fr)_21rem]">
            <TakeBin
              shots={orderedShots}
              errorMessage={
                shotsQuery.isError
                  ? authErrorMessage(shotsQuery.error, activeAdminToken, t("resources.shots"))
                  : null
              }
              onRetry={() => void shotsQuery.refetch()}
              clips={draftClips}
              selectedKey={selectedKey}
              onSelectClip={selectClip}
              onOpenShots={onOpenShots}
            />

            {timelineQuery.isPending ? (
              <p
                role="status"
                className="flex items-center justify-center gap-2 text-sm text-muted-foreground"
              >
                <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                {t("loadingTimeline")}
              </p>
            ) : timelineQuery.isError && !isNoTimelineYet ? (
              <p role="alert" className="self-center text-center text-sm text-destructive">
                {authErrorMessage(timelineQuery.error, activeAdminToken, t("resources.timeline"))}
              </p>
            ) : !timeline ? (
              <div className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-border p-8 text-center">
                <h2 className="text-lg font-semibold">{t("empty.title")}</h2>
                <p className="max-w-sm text-sm text-muted-foreground">{t("empty.description")}</p>
                <Button type="button" size="lg" disabled={isBusy} onClick={assemble}>
                  {assembleMutation.isPending ? (
                    <LoaderCircle className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Wand2 aria-hidden="true" />
                  )}
                  {assembleMutation.isPending ? t("sequence.assembling") : t("empty.assemble")}
                </Button>
                {assembleError && (
                  <p role="alert" className="text-xs text-destructive">
                    {assembleError}
                  </p>
                )}
              </div>
            ) : (
              <ClipViewer
                key={activeClip?.key ?? "none"}
                clip={activeClip}
                index={selectedIndex}
                startSeconds={layouts[selectedIndex]?.startSeconds ?? 0}
                fps={timeline.fps}
                frameAssetId={activeClip ? frameFor(activeClip) : null}
              />
            )}

            <aside className="glass flex min-h-0 flex-col rounded-2xl">
              <div
                role="tablist"
                aria-label={t("tabs.label")}
                className="m-3 flex gap-1 rounded-xl border border-border bg-secondary/50 p-1"
              >
                {(["clip", "sequence"] as const).map((value) => (
                  <button
                    key={value}
                    type="button"
                    role="tab"
                    id={tabId(value)}
                    aria-selected={tab === value}
                    aria-controls={panelId(value)}
                    onClick={() => setTabChoice(value)}
                    className={cn(
                      "flex-1 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                      tab === value
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {t(`tabs.${value}`)}
                  </button>
                ))}
              </div>
              {/* Both panels stay mounted so typed subtitle cues survive switching tabs. */}
              <section
                role="tabpanel"
                id={panelId("clip")}
                aria-labelledby={tabId("clip")}
                hidden={tab !== "clip"}
                className="min-h-0 flex-1 overflow-y-auto px-4 pb-4"
              >
                {activeClip ? (
                  <ClipInspector
                    clip={activeClip}
                    index={selectedIndex}
                    count={draftClips.length}
                    layout={layouts[selectedIndex]}
                    errors={clipErrors[selectedIndex] ?? {}}
                    serverError={
                      serverErrorClip?.key === activeClip.key
                        ? (serverClipError?.message ?? null)
                        : null
                    }
                    fps={timeline?.fps}
                    disabled={saveClipsMutation.isPending}
                    onPatch={(patch) => patchClip(activeClip.key, patch)}
                    onMove={(to) => moveDraftClip(selectedIndex, to)}
                    onRemove={() => removeDraftClip(activeClip.key)}
                  />
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {!timeline
                      ? t("inspector.noTimeline")
                      : clips.length === 0
                        ? t("inspector.noClips")
                        : t("inspector.allRemoved")}
                  </p>
                )}
              </section>
              <section
                role="tabpanel"
                id={panelId("sequence")}
                aria-labelledby={tabId("sequence")}
                hidden={tab !== "sequence"}
                className="min-h-0 flex-1 overflow-y-auto px-4 pb-4"
              >
                <SequenceSettings
                  value={settings}
                  onChange={(patch) => setSettings((current) => ({ ...current, ...patch }))}
                  hasTimeline={Boolean(timeline)}
                  isAssembling={assembleMutation.isPending}
                  assembleDisabled={isBusy || isDirty}
                  onAssemble={assemble}
                  errorMessage={timeline ? assembleError : null}
                />
                {timeline && isDirty && (
                  <p className="mt-2 text-xs text-warning">{t("sequence.reassembleBlocked")}</p>
                )}
              </section>
            </aside>
          </div>

          <section aria-label={t("track.region")} className="glass min-w-0 rounded-2xl p-4">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <h2 className="text-sm font-semibold">{timeline ? timeline.name : "Sequence"}</h2>
              {timeline && (
                <span className="font-mono text-xs text-muted-foreground">
                  {timeline.resolution} · {timeline.fps} fps · {timeline.aspect_ratio}
                </span>
              )}
              {totalLabel && (
                <span className="font-mono text-xs font-medium text-foreground">{totalLabel}</span>
              )}

              {timeline && clips.length > 0 && (
                <section
                  aria-label={t("edits.region")}
                  className="ml-auto flex flex-wrap items-center gap-2"
                >
                  <h3 className="sr-only">{t("edits.region")}</h3>
                  <span
                    data-testid="clip-edit-status"
                    className={cn(
                      "rounded-full px-3 py-1 text-xs font-medium",
                      isDirty ? "bg-warning/15 text-warning" : "bg-secondary text-muted-foreground",
                    )}
                  >
                    {isDirty ? t("edits.dirty") : t("edits.clean")}
                  </span>
                  {invalidClipCount > 0 && (
                    <span className="text-xs font-medium text-destructive">
                      {t("edits.invalid", { count: invalidClipCount })}
                    </span>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!isDirty || saveClipsMutation.isPending}
                    onClick={discardDraft}
                  >
                    <RotateCcw aria-hidden="true" />
                    {t("edits.discard")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={!canSaveClips || confirmingSubtitleLoss}
                    onClick={requestSaveClipEdits}
                  >
                    {saveClipsMutation.isPending ? (
                      <LoaderCircle className="animate-spin" aria-hidden="true" />
                    ) : (
                      <Save aria-hidden="true" />
                    )}
                    {saveClipsMutation.isPending ? t("edits.saving") : t("edits.save")}
                    <kbd
                      aria-hidden="true"
                      className="rounded border border-current/40 px-1 font-mono text-xs leading-4 opacity-60"
                    >
                      {SAVE_SHORTCUT}
                    </kbd>
                  </Button>

                  <div className="w-full space-y-2">
                    {isDirty && (
                      <p className="text-xs text-muted-foreground">
                        {t("edits.explain", { count: audioTracks.length })}
                        {timeline.manifest.has_subtitles &&
                          !(timeline.manifest.subtitle_content ?? "").trim() &&
                          t("edits.explainSubtitles")}
                      </p>
                    )}
                    {draftClips.length === 0 && (
                      <p className="text-xs font-medium text-destructive">{t("edits.needsClip")}</p>
                    )}
                    {savedDraft.normalizedOverlaps.length > 0 && (
                      <p className="text-xs text-warning">
                        {t("edits.overlap", {
                          clips: savedDraft.normalizedOverlaps.map((n) => `#${n}`).join(", "),
                        })}
                      </p>
                    )}
                    {confirmingSubtitleLoss && (
                      <ConfirmActionDialog
                        title={t("edits.subtitleLossTitle")}
                        confirmLabel={t("edits.subtitleLossConfirm")}
                        destructive
                        isSubmitting={saveClipsMutation.isPending}
                        onConfirm={submitClipEdits}
                        onCancel={() => setConfirmingSubtitleLoss(false)}
                      >
                        <p>
                          {t("edits.subtitleLossBody", {
                            format: timeline.manifest.subtitle_format.toUpperCase(),
                          })}
                        </p>
                      </ConfirmActionDialog>
                    )}
                    {saveClipsMutation.isError && (
                      <div role="alert" className="space-y-1.5 text-xs text-destructive">
                        <p>
                          {actionErrorMessage(
                            saveClipsMutation.error,
                            activeAdminToken,
                            t("actions.save"),
                          )}
                        </p>
                        {serverErrorClip && serverClipError && (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => selectClip(serverErrorClip.key)}
                          >
                            {t("edits.selectClip", { n: serverClipError.index + 1 })}
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                </section>
              )}
            </div>

            {warnings.length > 0 && (
              <div className="mt-3 rounded-xl bg-warning/10 p-3 text-xs">
                <p className="flex items-center gap-1.5 font-semibold text-warning">
                  <AlertTriangle className="size-3.5" aria-hidden="true" />
                  {t("track.warnings", { count: warnings.length })}
                </p>
                <ul className="mt-1 space-y-0.5 text-foreground">
                  {warnings.map((w, idx) => (
                    <li key={`${w.code}-${idx}`}>
                      <span className="font-mono font-semibold">[{w.code}]</span> {w.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {timeline && clips.length === 0 && (
              <p className="mt-3 rounded-xl border border-dashed border-border p-4 text-xs text-muted-foreground">
                {t("track.noClips")}
              </p>
            )}

            {timeline && clips.length > 0 && (
              <div className="mt-3 flex gap-3">
                <div className="space-y-2" aria-hidden="true">
                  <div className={cn(LANE_LABEL, "h-5")} />
                  <div className={cn(LANE_LABEL, "h-20")}>{t("timeline.lanes.video")}</div>
                  <div className={cn(LANE_LABEL, "h-8")}>{t("timeline.lanes.music")}</div>
                  <div className={cn(LANE_LABEL, "h-8")}>{t("timeline.lanes.subtitles")}</div>
                </div>
                <div
                  role="group"
                  aria-label={t("track.tracks")}
                  tabIndex={0}
                  className="min-w-0 flex-1 overflow-x-auto rounded-lg pb-1 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <div className="relative space-y-2" style={{ width: trackWidthPx }}>
                    {activeClip && layouts[selectedIndex] && (
                      <div
                        aria-hidden="true"
                        data-testid="timeline-playhead"
                        className="pointer-events-none absolute inset-y-0 z-20 w-0.5 bg-primary"
                        style={{ left: layouts[selectedIndex].startSeconds * pixelsPerSecond }}
                      >
                        <span className="absolute -top-0.5 -left-[5px] border-x-[6px] border-t-[7px] border-x-transparent border-t-primary" />
                      </div>
                    )}
                    <ol
                      aria-label={t("track.ruler")}
                      className="relative h-5 border-b border-border font-mono text-xs text-muted-foreground"
                    >
                      {ticks.map((tick) => (
                        <li
                          key={tick}
                          data-testid="timeline-ruler-tick"
                          className="absolute bottom-1 border-l border-border pl-1 leading-snug whitespace-nowrap"
                          style={{ left: tick * pixelsPerSecond }}
                        >
                          {formatTimecode(tick)}
                        </li>
                      ))}
                    </ol>

                    {draftClips.length === 0 ? (
                      <p className="flex h-20 items-center rounded-xl border border-dashed border-border px-3 text-xs text-muted-foreground">
                        {t("track.allRemoved")}
                      </p>
                    ) : (
                      <SortableVideoTrack
                        clips={draftClips}
                        layouts={layouts}
                        pixelsPerSecond={pixelsPerSecond}
                        selectedKey={selectedKey}
                        invalidKeys={invalidKeys}
                        disabled={saveClipsMutation.isPending}
                        onSelect={selectClip}
                        onMove={moveDraftClip}
                        frameFor={frameFor}
                      />
                    )}

                    <div
                      data-testid="timeline-music-lane"
                      className="flex h-8 items-center gap-2 truncate rounded-lg border border-dashed border-border px-3 text-xs text-muted-foreground"
                      style={{ width: contentWidthPx }}
                    >
                      <Music className="size-3.5 shrink-0" aria-hidden="true" />
                      {audioTracks.length > 0
                        ? `${audioTracks.map((track) => track.name).join(", ")} · ${t("timeline.musicNote")}`
                        : t("timeline.noMusic")}
                    </div>

                    {timeline.manifest.has_subtitles ? (
                      <div
                        data-testid="timeline-subtitle-lane"
                        className="flex h-8 items-center truncate rounded-lg border border-dashed border-border px-3 text-xs text-muted-foreground"
                        style={{ width: contentWidthPx }}
                      >
                        <Subtitles className="mr-1.5 size-3.5 shrink-0" aria-hidden="true" />
                        {t("track.subtitles", {
                          format: timeline.manifest.subtitle_format.toUpperCase(),
                        })}
                      </div>
                    ) : (
                      <div
                        data-testid="timeline-no-subtitles-lane"
                        className="flex h-8 items-center truncate rounded-lg border border-dashed border-border px-3 text-xs text-muted-foreground"
                        style={{ width: contentWidthPx }}
                      >
                        <Subtitles className="mr-1.5 size-3.5 shrink-0" aria-hidden="true" />
                        {t("timeline.noSubtitles")}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {timeline && (
              <p
                data-testid="timeline-audio-summary"
                className="mt-3 text-xs text-muted-foreground"
              >
                {t("track.audio")}
                {audioTracks.length > 0 &&
                  ` ${t("track.audioTracks", {
                    tracks: audioTracks
                      .map((track) =>
                        t("track.audioTrack", {
                          name: track.name,
                          type: track.track_type,
                          fadeIn: track.fade_in_seconds,
                          fadeOut: track.fade_out_seconds,
                          level: track.muted
                            ? t("track.muted")
                            : t("track.volume", { percent: Math.round(track.volume * 100) }),
                        }),
                      )
                      .join("; "),
                  })}`}
              </p>
            )}
          </section>
        </div>
      </div>
    </MediaAspectContext.Provider>
  );
}

export default TimelineEditorPage;
