import {
  AlertTriangle,
  ArrowUpRight,
  LoaderCircle,
  RotateCcw,
  Save,
  Subtitles,
  Type,
  Wand2,
} from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { FrameAmbient } from "@/components/shared/ambient-backdrop";
import { ConfirmActionDialog } from "@/components/shared/confirm-action-dialog";
import { Button } from "@/components/ui/button";
import { useProjectShots } from "@/entities/shot/api";
import { navigatorOrder } from "@/entities/shot/order";
import {
  useAssembleTimeline,
  useProjectAudioAssets,
  useProjectTimeline,
  useUploadAudioAsset,
  type TimelineAssembleRequest,
  type TimelineSequence,
} from "@/features/timeline-editor/api";
import {
  measureLocalAudioDuration,
  useAudioDurationStore,
} from "@/features/timeline-editor/audio-duration-store";
import {
  audioErrorCount,
  audioSummaryText,
  draftAudioTracks,
  exportAudioSummary,
  musicLaneHeight,
  normalizeAudioUpload,
  sameAudioTracks,
  toAudioTrackItems,
  updateAudioTrack,
  type AudioTrackDraft,
  type AudioTrackItem,
} from "@/features/timeline-editor/audio-tracks";
import {
  DEFAULT_ASSEMBLY_SETTINGS,
  MAX_TRANSITION_DURATION_SECONDS,
  effectiveTitleCard,
  sameAssemblySettings,
  type AssemblySettings,
} from "@/features/timeline-editor/assembly-settings";
import {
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
import { MusicLane } from "@/features/timeline-editor/components/music-lane";
import { MusicTracks } from "@/features/timeline-editor/components/music-tracks";
import { SequencePlayer } from "@/features/timeline-editor/components/sequence-player";
import { SequenceSettings } from "@/features/timeline-editor/components/sequence-settings";
import { SortableVideoTrack } from "@/features/timeline-editor/components/sortable-video-track";
import { SubtitleLane } from "@/features/timeline-editor/components/subtitle-lane";
import { TakeBin } from "@/features/timeline-editor/components/take-bin";
import { TimelineScrubber } from "@/features/timeline-editor/components/timeline-scrubber";
import { isExportAspectRatio } from "@/features/timeline-editor/export-options";
import { createPlayheadStore } from "@/features/timeline-editor/playhead-store";
import { buildSequenceClock } from "@/features/timeline-editor/sequence-clock";
import { parseSubtitles, shiftCues, type SubtitleCue } from "@/features/timeline-editor/subtitles";
import {
  formatTimecode,
  pixelsPerSecondFor,
  rulerTicks,
} from "@/features/timeline-editor/timecode";
import {
  sameTitleCard,
  savedTitleCard,
  titleCardDuration,
  titleCardPayload,
  validateTitleCard,
  type TitleCard,
} from "@/features/timeline-editor/title-card";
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
 * Request that re-saves the loaded sequence with the edited clips and music tracks. `assemble`
 * replaces the whole sequence, so everything GET /timeline returns is carried over (name, aspect
 * ratio, fps, saved subtitle text) and the title card shown in the Sequence tab travels with it.
 * Legacy sequences saved before the manifest kept `subtitle_content` return none; for those the
 * caller confirms the subtitle loss.
 */
function clipEditRequest(
  timeline: TimelineSequence,
  clips: readonly DraftClip[],
  subtitleFormat: string,
  subtitleContent: string,
  titleCard: TitleCard,
  audioTracks: AudioTrackItem[],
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
    title_card: titleCardPayload(timeline.manifest.title_card, titleCard),
    subtitle_format: hasNewSubtitleText ? subtitleFormat : timeline.manifest.subtitle_format,
    subtitle_content: effectiveSubtitles,
    audio_tracks: audioTracks,
    custom_clips: toCustomClips(clips),
  };
}

/**
 * Request that builds the sequence from the shots' selected takes with the Sequence settings. The
 * title card shown in the Sequence tab (the saved one unless edited) and the music tracks of the
 * draft are sent, so re-assembling keeps them.
 */
function assembleRequest(
  settings: AssemblySettings,
  savedTitleCardJson: TimelineSequence["manifest"]["title_card"] | undefined,
  titleCard: TitleCard,
  audioTracks: AudioTrackItem[],
): TimelineAssembleRequest {
  return {
    name: settings.sequenceName.trim() || DEFAULT_ASSEMBLY_SETTINGS.sequenceName,
    default_transition: settings.defaultTransition,
    transition_duration_seconds:
      settings.defaultTransition === "cross_dissolve"
        ? clampCrossDissolveDuration(settings.transitionDuration)
        : 0,
    allow_missing_shots: settings.allowMissingShots,
    title_card: titleCardPayload(savedTitleCardJson, titleCard),
    subtitle_format: settings.subtitleFormat,
    subtitle_content: settings.subtitleContent,
    audio_tracks: audioTracks,
  };
}

const EMPTY_CLIPS: never[] = [];
const EMPTY_TRACKS: never[] = [];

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
  const audioAssetsQuery = useProjectAudioAssets(projectId);
  const uploadAudioMutation = useUploadAudioAsset(projectId);
  const setAudioDuration = useAudioDurationStore((state) => state.set);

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
  // Music tracks edited in the Sequence tab, scoped like the clip draft.
  const [audioDraft, setAudioDraft] = useState<{
    sequenceId: string | null;
    tracks: AudioTrackDraft[] | null;
  }>({ sequenceId: null, tracks: null });
  const [uploadingKey, setUploadingKey] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<{ key: string; message: string } | null>(null);
  const [confirmingSubtitleLoss, setConfirmingSubtitleLoss] = useState(false);
  const [activeCue, setActiveCue] = useState<SubtitleCue | null>(null);
  // Shared by the viewer, the timeline playhead and the timecode; see playhead-store.ts.
  const [playhead] = useState(() => createPlayheadStore());

  const timeline = timelineQuery.data;
  const timelineAspectRatio = timeline?.aspect_ratio;
  const mediaAspect = useMemo(() => parseMediaAspect(timelineAspectRatio), [timelineAspectRatio]);
  const isNoTimelineYet =
    timelineQuery.isError &&
    timelineQuery.error instanceof ApiError &&
    timelineQuery.error.status === 404;

  const sequenceId = timeline?.sequence_id ?? null;
  const clips = timeline?.manifest.video_clips ?? EMPTY_CLIPS;
  const audioTracks = timeline?.manifest.audio_tracks ?? EMPTY_TRACKS;
  const warnings = timeline?.warnings ?? [];

  const savedTitleCardJson = timeline?.manifest.title_card;
  const savedTitle = useMemo(() => savedTitleCard(savedTitleCardJson), [savedTitleCardJson]);
  const titleCard = effectiveTitleCard(settings, savedTitle);
  const titleErrors = validateTitleCard(titleCard);
  const titleChanged = !sameTitleCard(titleCard, savedTitle);
  const draftTitleSeconds = titleCardDuration(titleCard);

  const savedDraft = useMemo(() => draftFromClips(clips), [clips]);
  const draftClips =
    clipDraft.sequenceId === sequenceId && clipDraft.clips ? clipDraft.clips : savedDraft.clips;
  const isDirty = isDraftDirty(savedDraft.clips, draftClips);
  const savedAudio = useMemo(() => draftAudioTracks(audioTracks), [audioTracks]);
  const draftAudio =
    audioDraft.sequenceId === sequenceId && audioDraft.tracks ? audioDraft.tracks : savedAudio;
  const audioDirty = !sameAudioTracks(savedAudio, draftAudio);
  const invalidAudioCount = audioErrorCount(draftAudio);
  // Clip edits and music changes are saved together through the same request.
  const editsDirty = isDirty || audioDirty;
  const { layouts } = layoutClips(draftClips);
  const timelineFps = timeline?.fps;
  const clock = useMemo(
    () => buildSequenceClock(draftClips, { titleSeconds: draftTitleSeconds, fps: timelineFps }),
    [draftClips, draftTitleSeconds, timelineFps],
  );
  // Subtitles as the next save would carry them (typed text wins over the saved text, as in
  // clipEditRequest), placed after the title card like the exporter's -itsoffset.
  const savedSubtitleText = timeline?.manifest.subtitle_content ?? "";
  const typedSubtitles = settings.subtitleContent.trim().length > 0;
  const subtitleText = typedSubtitles ? settings.subtitleContent : savedSubtitleText;
  const subtitleFormat = typedSubtitles
    ? settings.subtitleFormat
    : (timeline?.manifest.subtitle_format ?? "srt");
  const parsedSubtitles = useMemo(
    () => parseSubtitles(subtitleText, subtitleFormat),
    [subtitleText, subtitleFormat],
  );
  const timelineCues = useMemo(
    () => shiftCues(parsedSubtitles.cues, clock.titleSeconds),
    [parsedSubtitles.cues, clock.titleSeconds],
  );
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
    editsDirty &&
    draftClips.length > 0 &&
    invalidClipCount === 0 &&
    invalidAudioCount === 0 &&
    titleErrors.valid &&
    !saveClipsMutation.isPending;
  const isBusy = assembleMutation.isPending || saveClipsMutation.isPending;

  // Subtitle text and assembly settings are page state too: leaving or reloading with them
  // unused asks first. They do not lock Assemble or enable Save, which stay tied to the clips.
  const settingsDirty = !sameAssemblySettings(settings, settingsBaseline, savedTitle);
  const hasUnsavedWork = editsDirty || settingsDirty;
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
  // Building from shots needs at least one selected take; the backend refuses an empty build.
  const shotsWithTake = orderedShots?.filter((shot) => shot.selected_take_id).length;
  const nothingToAssemble = shotsWithTake === 0;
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

  // Stage glow: the clip being edited, else the first clip, else (empty sequence) the first
  // shot's frame, like the Shot stage and Deliver.
  const glowClip = activeClip ?? draftClips[0];
  const firstShot = orderedShots?.[0];
  const ambientAssetId = glowClip
    ? frameFor(glowClip)
    : firstShot
      ? ((firstShot.selected_take_id ? firstShot.last_frame_asset_id : null) ??
        firstShot.first_frame_asset_id)
      : null;

  const commitDraft = (next: DraftClip[]) => {
    saveClipsMutation.reset();
    setConfirmingSubtitleLoss(false);
    setClipDraft({ sequenceId, clips: next });
  };
  const selectClip = (key: string | null, options: { seek?: boolean } = {}) => {
    setClipSelection({ sequenceId, key });
    setTabChoice("clip");
    // Picking a clip moves the playhead to where it starts on the sequence.
    const segment = clock.clipSegments[draftClips.findIndex((clip) => clip.key === key)];
    if (options.seek !== false && segment) playhead.set(segment.start);
  };
  const patchClip = (key: string, patch: ClipPatch) =>
    commitDraft(updateClip(draftClips, key, patch));
  const moveDraftClip = (from: number, to: number) => {
    const moved = draftClips[from];
    commitDraft(moveClip(draftClips, from, to));
    if (moved) selectClip(moved.key, { seek: false });
  };
  const removeDraftClip = (key: string) => {
    const index = draftClips.findIndex((clip) => clip.key === key);
    const next = removeClip(draftClips, key);
    commitDraft(next);
    selectClip(next[Math.min(Math.max(index, 0), next.length - 1)]?.key ?? null, { seek: false });
  };
  const discardDraft = () => {
    saveClipsMutation.reset();
    setConfirmingSubtitleLoss(false);
    setClipDraft({ sequenceId: null, clips: null });
    setAudioDraft({ sequenceId: null, tracks: null });
  };
  const changeAudio = (update: (current: AudioTrackDraft[]) => AudioTrackDraft[]) => {
    saveClipsMutation.reset();
    setAudioDraft((current) => ({
      sequenceId,
      tracks: update(
        current.sequenceId === sequenceId && current.tracks ? current.tracks : savedAudio,
      ),
    }));
  };
  const uploadAudio = (trackKey: string, file: File) => {
    setUploadError(null);
    setUploadingKey(trackKey);
    uploadAudioMutation.mutate(file, {
      onSuccess: (asset) => {
        setUploadingKey(null);
        changeAudio((current) => {
          const track = current.find((candidate) => candidate.key === trackKey);
          const renamed =
            track && (track.name === "BGM Track" || track.name.trim() === "")
              ? { name: asset.filename }
              : {};
          return updateAudioTrack(current, trackKey, { assetId: asset.id, ...renamed });
        });
        void measureLocalAudioDuration(file).then((seconds) => {
          if (seconds !== null) setAudioDuration(asset.id, seconds);
        });
      },
      onError: (error) => {
        setUploadingKey(null);
        setUploadError({
          key: trackKey,
          message: actionErrorMessage(error, activeAdminToken, t("music.uploadAction")),
        });
      },
    });
  };
  const submitClipEdits = () => {
    if (!timeline) return;
    setConfirmingSubtitleLoss(false);
    const submitted = settings;
    saveClipsMutation.mutate(
      clipEditRequest(
        timeline,
        draftClips,
        settings.subtitleFormat,
        settings.subtitleContent,
        titleCard,
        toAudioTrackItems(draftAudio),
      ),
      {
        onSuccess: () => {
          setClipDraft({ sequenceId: null, clips: null });
          setAudioDraft({ sequenceId: null, tracks: null });
          // The subtitles and the title card travelled with the clip edits.
          setSettingsBaseline((current) => ({
            ...current,
            subtitleFormat: submitted.subtitleFormat,
            subtitleContent: submitted.subtitleContent,
            titleText: submitted.titleText,
            titleDurationSeconds: submitted.titleDurationSeconds,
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
    if (!titleErrors.valid) return;
    const submitted = settings;
    assembleMutation.mutate(
      assembleRequest(submitted, savedTitleCardJson, titleCard, toAudioTrackItems(draftAudio)),
      {
        onSuccess: () => {
          setSettingsBaseline(submitted);
          setAudioDraft({ sequenceId: null, tracks: null });
        },
      },
    );
  };

  // Cmd/Ctrl+S saves the clip draft through the same path as the Save button.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.key.toLowerCase() !== "s") {
        return;
      }
      if (!editsDirty) return;
      event.preventDefault();
      if (canSaveClips && !confirmingSubtitleLoss) requestSaveClipEdits();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const pixelsPerSecond = pixelsPerSecondFor(layouts.map((layout) => layout.effectiveSeconds));
  // The sequence opens with the title card; once the clips or the card change, the draft defines
  // the end (the saved total already counts the saved title card).
  const draftChanged = isDirty || titleChanged;
  const audioSummary = audioSummaryText(
    exportAudioSummary(
      draftAudio,
      draftClips.map((clip) => clip.sourceHasAudio),
    ),
  );
  const sequenceEndSeconds = draftChanged
    ? clock.totalSeconds
    : Math.max(clock.totalSeconds, timeline?.total_duration_seconds ?? 0);
  const ticks = rulerTicks(sequenceEndSeconds, pixelsPerSecond);
  const laneCues = timelineCues.filter((cue) => cue.start < sequenceEndSeconds);
  const cuesAfterEnd = timelineCues.length - laneCues.length;
  const contentWidthPx = Math.ceil(sequenceEndSeconds * pixelsPerSecond);
  const trackWidthPx = contentWidthPx + TRACK_END_PADDING_PX;
  // The title card opens the sequence, so every lane starts after it.
  const titlePx = Math.round(clock.titleSeconds * pixelsPerSecond);

  // The Sequence tab is where a project without a timeline starts.
  const tab: InspectorTab = tabChoice ?? (timeline ? "clip" : "sequence");
  const tabId = (value: InspectorTab) => `${idPrefix}-tab-${value}`;
  const panelId = (value: InspectorTab) => `${idPrefix}-panel-${value}`;
  const assembleError = assembleMutation.isError
    ? actionErrorMessage(assembleMutation.error, activeAdminToken, t("actions.assemble"))
    : null;
  const totalLabel = timeline
    ? t(draftChanged ? "track.draftTotal" : "track.total", {
        time: formatTimecode(sequenceEndSeconds),
        count: isDirty ? draftClips.length : clips.length,
      })
    : null;

  return (
    <MediaAspectContext.Provider value={mediaAspect}>
      <div
        data-testid="timeline-editor-page"
        data-project-id={projectId}
        className="relative isolate"
      >
        <FrameAmbient assetId={ambientAssetId} />
        <h1 className="sr-only">{t("editTitle")}</h1>
        {/* One screen on lg, like the prototype: the timeline is docked at the bottom and the bin
            and inspector scroll inside their panels. Without the fixed height a 60-shot bin made
            the page ~2,800 px tall and pushed the empty state and the timeline off screen. When
            the timeline panel grows (warnings, confirmations) the upper row shrinks to 18rem and
            the page scrolls from there. */}
        <div className="grid gap-3 lg:h-[calc(100dvh-var(--app-chrome-h))] lg:grid-rows-[minmax(18rem,1fr)_auto]">
          <div className="grid min-h-0 gap-3 lg:grid-cols-[15rem_minmax(0,1fr)_21rem] lg:grid-rows-[minmax(0,1fr)]">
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
              <div className="flex min-h-0 flex-col items-center justify-center gap-3 rounded-2xl border border-dashed border-border p-8 text-center">
                <h2 className="text-lg font-semibold">{t("empty.title")}</h2>
                <p className="max-w-sm text-sm text-muted-foreground">{t("empty.description")}</p>
                {orderedShots && orderedShots.length > 0 && (
                  <p
                    className="font-mono text-xs text-muted-foreground tabular-nums"
                    data-testid="timeline-empty-count"
                  >
                    {t("empty.readyCount", {
                      count: shotsWithTake,
                      total: orderedShots.length,
                    })}
                  </p>
                )}
                <Button
                  type="button"
                  size="lg"
                  disabled={isBusy || !titleErrors.valid || nothingToAssemble}
                  aria-describedby={nothingToAssemble ? `${idPrefix}-no-takes` : undefined}
                  onClick={assemble}
                >
                  {assembleMutation.isPending ? (
                    <LoaderCircle className="animate-spin" aria-hidden="true" />
                  ) : (
                    <Wand2 aria-hidden="true" />
                  )}
                  {assembleMutation.isPending ? t("sequence.assembling") : t("empty.assemble")}
                </Button>
                {nothingToAssemble && (
                  <p id={`${idPrefix}-no-takes`} className="max-w-sm text-xs text-muted-foreground">
                    {t("empty.noTakes")}
                  </p>
                )}
                {onOpenShots &&
                  orderedShots &&
                  orderedShots.some((shot) => !shot.selected_take_id) && (
                    <Button type="button" variant="ghost" size="sm" onClick={onOpenShots}>
                      {t("empty.openShots")}
                      <ArrowUpRight aria-hidden="true" />
                    </Button>
                  )}
                {assembleError && (
                  <p role="alert" className="text-xs text-destructive">
                    {assembleError}
                  </p>
                )}
              </div>
            ) : (
              <SequencePlayer
                clock={clock}
                clips={draftClips}
                playhead={playhead}
                titleText={titleCard.text}
                posterFor={frameFor}
                selectedIndex={selectedIndex}
                audioTracks={draftAudio}
                subtitleCues={timelineCues}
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
                    startSeconds={clock.clipSegments[selectedIndex]?.start ?? 0}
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
                  title={titleCard}
                  titleErrors={titleErrors}
                  hasTimeline={Boolean(timeline)}
                  isAssembling={assembleMutation.isPending}
                  assembleDisabled={isBusy || isDirty || !titleErrors.valid || nothingToAssemble}
                  onAssemble={assemble}
                  errorMessage={timeline ? assembleError : null}
                  musicSection={
                    <MusicTracks
                      tracks={draftAudio}
                      onChange={(next) => changeAudio(() => next)}
                      assets={audioAssetsQuery.data}
                      assetsLoading={audioAssetsQuery.isPending}
                      assetsError={
                        audioAssetsQuery.isError
                          ? authErrorMessage(
                              audioAssetsQuery.error,
                              activeAdminToken,
                              t("resources.audioFiles"),
                            )
                          : null
                      }
                      onRetryAssets={() => void audioAssetsQuery.refetch()}
                      uploadingKey={uploadingKey}
                      uploadError={uploadError}
                      onUpload={uploadAudio}
                      prepareUpload={normalizeAudioUpload}
                      sequenceSeconds={sequenceEndSeconds}
                      disabled={isBusy}
                    />
                  }
                />
                {timeline && isDirty && (
                  <p className="mt-2 text-xs text-warning">{t("sequence.reassembleBlocked")}</p>
                )}
              </section>
            </aside>
          </div>

          <section aria-label={t("track.region")} className="glass min-w-0 rounded-2xl p-4">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <h2 className="text-sm font-semibold">
                {timeline ? timeline.name : t("track.region")}
              </h2>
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
                      editsDirty
                        ? "bg-warning/15 text-warning"
                        : "bg-secondary text-muted-foreground",
                    )}
                  >
                    {editsDirty ? t("edits.dirty") : t("edits.clean")}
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
                    disabled={!editsDirty || saveClipsMutation.isPending}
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
                    {editsDirty && (
                      <p className="text-xs text-muted-foreground">
                        {t("edits.explain")}
                        {timeline.manifest.has_subtitles &&
                          !(timeline.manifest.subtitle_content ?? "").trim() &&
                          t("edits.explainSubtitles")}
                      </p>
                    )}
                    {editsDirty && !titleErrors.valid && (
                      <p className="text-xs font-medium text-destructive">
                        {t("edits.titleInvalid")}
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

            {!timeline && isNoTimelineYet && (
              <p className="mt-3 rounded-xl border border-dashed border-border p-4 text-xs text-muted-foreground">
                {t("track.noTimeline")}
              </p>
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
                  <div
                    className={LANE_LABEL}
                    style={{ height: musicLaneHeight(draftAudio.length) }}
                  >
                    {t("timeline.lanes.music")}
                  </div>
                  <div className={cn(LANE_LABEL, "h-8")}>{t("timeline.lanes.subtitles")}</div>
                </div>
                <div
                  role="group"
                  aria-label={t("track.tracks")}
                  tabIndex={0}
                  className="min-w-0 flex-1 overflow-x-auto rounded-lg pb-1 outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <div className="relative space-y-2" style={{ width: trackWidthPx }}>
                    <TimelineScrubber
                      clock={clock}
                      playhead={playhead}
                      pixelsPerSecond={pixelsPerSecond}
                      widthPx={contentWidthPx}
                    />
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
                      <div className="relative h-20">
                        {titlePx > 0 && (
                          <div
                            data-testid="timeline-title-card"
                            className="absolute inset-y-0 left-0 flex min-w-0 items-center gap-1.5 overflow-hidden rounded-xl border-2 border-white/10 bg-black px-2 text-xs text-white"
                            style={{ width: Math.max(24, titlePx - 4) }}
                            title={titleCard.text}
                          >
                            <Type className="size-3.5 shrink-0" aria-hidden="true" />
                            <span className="truncate">{titleCard.text}</span>
                          </div>
                        )}
                        <div className="absolute inset-y-0 right-0" style={{ left: titlePx }}>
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
                        </div>
                      </div>
                    )}

                    {/* Tracks start at 00:00 of the export (title card included), so the lane
                        spans the whole sequence rather than starting after the title card. */}
                    <MusicLane
                      tracks={draftAudio}
                      totalSeconds={sequenceEndSeconds}
                      pixelsPerSecond={pixelsPerSecond}
                      widthPx={contentWidthPx}
                    />

                    {laneCues.length > 0 ? (
                      <SubtitleLane
                        cues={laneCues}
                        endSeconds={sequenceEndSeconds}
                        pixelsPerSecond={pixelsPerSecond}
                        widthPx={contentWidthPx}
                        onSeek={(seconds) => playhead.set(seconds)}
                        onActiveCueChange={setActiveCue}
                      />
                    ) : subtitleText.trim() || timeline.manifest.has_subtitles ? (
                      <div
                        data-testid="timeline-subtitle-lane"
                        className="flex h-8 items-center truncate rounded-lg border border-dashed border-border px-3 text-xs text-muted-foreground"
                        style={{ marginLeft: titlePx, width: contentWidthPx - titlePx }}
                      >
                        <Subtitles className="mr-1.5 size-3.5 shrink-0" aria-hidden="true" />
                        {subtitleText.trim()
                          ? t("timeline.noReadableSubtitles", {
                              format: subtitleFormat.toUpperCase(),
                            })
                          : t("track.subtitles", {
                              format: timeline.manifest.subtitle_format.toUpperCase(),
                            })}
                      </div>
                    ) : (
                      <div
                        data-testid="timeline-no-subtitles-lane"
                        className="flex h-8 items-center truncate rounded-lg border border-dashed border-border px-3 text-xs text-muted-foreground"
                        style={{ marginLeft: titlePx, width: contentWidthPx - titlePx }}
                      >
                        <Subtitles className="mr-1.5 size-3.5 shrink-0" aria-hidden="true" />
                        {t("timeline.noSubtitles")}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {timeline && clips.length > 0 && laneCues.length > 0 && (
              <p
                data-testid="timeline-subtitle-readout"
                aria-live="polite"
                className="mt-2 min-h-4 text-xs whitespace-pre-line text-foreground"
              >
                {activeCue
                  ? t("timeline.subtitleReadout", {
                      start: formatTimecode(activeCue.start),
                      end: formatTimecode(activeCue.end),
                      text: activeCue.text,
                    })
                  : t("timeline.subtitleReadoutHint")}
              </p>
            )}
            {timeline && clips.length > 0 && (parsedSubtitles.skipped > 0 || cuesAfterEnd > 0) && (
              <p data-testid="timeline-subtitle-notes" className="mt-1 text-xs text-warning">
                {[
                  parsedSubtitles.skipped > 0 &&
                    t("timeline.subtitlesSkipped", { count: parsedSubtitles.skipped }),
                  cuesAfterEnd > 0 && t("timeline.subtitlesAfterEnd", { count: cuesAfterEnd }),
                ]
                  .filter(Boolean)
                  .join(" ")}
              </p>
            )}
            {timeline && (
              <p
                data-testid="timeline-audio-summary"
                className="mt-3 text-xs text-muted-foreground"
              >
                {t("track.audio", { summary: audioSummary })}
              </p>
            )}
          </section>
        </div>
      </div>
    </MediaAspectContext.Provider>
  );
}

export default TimelineEditorPage;
