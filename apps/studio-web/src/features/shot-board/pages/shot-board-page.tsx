import { useQueryClient } from "@tanstack/react-query";
import {
  Focus,
  ImagePlus,
  LayoutGrid,
  LoaderCircle,
  MessageCircleQuestion,
  RotateCcw,
  Rocket,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FrameAmbient } from "@/components/shared/ambient-backdrop";
import { LeaveGuardDialog } from "@/components/shared/leave-guard-dialog";
import { QueryState } from "@/components/shared/query-state";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useConnections } from "@/entities/connection/api";
import { useStoryBible } from "@/entities/story-bible/api";
import { useProjects } from "@/entities/project/api";
import { useRecentProjectTasks } from "@/entities/task/api";
import { isShotFailed } from "@/entities/shot/status";
import { isQueueTaskActive } from "@/entities/task/state";
import {
  useEnqueueShotTask,
  useLaunchBatch,
  useRetryFailedShots,
  useProjectShots,
  useShotTakes,
  useUpdateShot,
  useFirstFrameJobs,
} from "@/features/shot-board/api";
import { BatchLaunchPanel } from "@/features/shot-board/components/batch-launch-panel";
import { RetryFailedDialog } from "@/features/shot-board/components/retry-failed-dialog";
import {
  GenerationSettings,
  type GenerationSettingsValue,
} from "@/features/shot-board/components/generation-settings";
import { ShotLatestTask } from "@/features/shot-board/components/shot-latest-task";
import {
  EMPTY_GENERATION_SETTINGS,
  useGenerationSettingsStore,
  withDefaultConnection,
} from "@/features/shot-board/generation-settings-store";
import {
  composerDraftKey,
  isComposerDraftDirty,
  useComposerDraftStore,
} from "@/features/shot-board/composer-draft-store";
import { useEscapeToCloseWorkspace } from "@/features/shot-board/use-escape-to-close-workspace";
import { latestTaskByShot, summarizeGenerationActivity } from "@/features/shot-board/queue-status";
import {
  ShotEditPanel,
  type ShotEditFocusField,
} from "@/features/shot-board/components/shot-edit-panel";
import {
  ShotEnqueueResult,
  ShotGenerateConfirm,
} from "@/features/shot-board/components/shot-generate-confirm";
import { ShotFilterBar } from "@/features/shot-board/components/shot-filter-bar";
import { ShotRail } from "@/features/shot-board/components/shot-rail";
import { ShotStoryboard } from "@/features/shot-board/components/shot-storyboard";
import { ShotTakeReview } from "@/features/shot-board/components/shot-take-review";
import { useBoardDensityStore } from "@/features/shot-board/board-density-store";
import { CameraSuggestions } from "@/features/shot-board/components/camera-suggestions";
import { FirstFrameBatchDialog } from "@/features/shot-board/components/first-frame-batch-dialog";
import { summarizeFirstFrameJobs } from "@/features/shot-board/first-frame-activity";
import { ShotFirstFrameEditor } from "@/features/shot-board/components/shot-first-frame-editor";
import { ShotFirstFrameGenerator } from "@/features/shot-board/components/shot-first-frame-generator";
import { ShotFirstFrameHistory } from "@/features/shot-board/components/shot-first-frame-history";
import { ShotFrameQc } from "@/features/shot-board/components/shot-frame-qc";
import { ShotSceneMaster } from "@/features/shot-board/components/shot-scene-master";
import { ShotReferenceRoles } from "@/features/shot-board/components/shot-reference-roles";
import { ShotSetCamera } from "@/features/shot-board/components/shot-set-camera";
import { locationSet, shotCamera } from "@/entities/story-bible/set-target";
import { ShotWorkspace } from "@/features/shot-board/components/shot-workspace";
import { MediaAspectContext, parseMediaAspect } from "@/lib/media/aspect";
import {
  DEFAULT_SHOT_BOARD_TAB,
  isShotBoardTab,
  shotBoardLayout,
  type ShotBoardSearch,
  type ShotBoardTab,
} from "@/features/shot-board/search";
import {
  buildEnqueueRequest,
  generationErrorMessage,
  groupShotsByScene,
  isQcInFlight,
  mapShotUpdateError,
  uncheckedFirstFrameShots,
  type ProjectShot,
  type ShotEditField,
  type ShotUpdate,
} from "@/features/shot-board/state";
import {
  formatSeconds,
  isShotBlocked,
  orderedShots,
  resolveSelectedShot,
  type ShotFilter,
} from "@/features/shot-board/workspace";
import { authErrorMessage } from "@/lib/api/errors";
import { queryKeys } from "@/lib/api/queryKeys";
import { useSessionStore } from "@/lib/stores/session-store";
import { cn } from "@/lib/utils";

export interface ShotBoardNavigateOptions {
  /** Replace the current history entry instead of pushing a new one. */
  replace?: boolean;
}

interface ShotBoardPageProps {
  projectId: string;
  /** Navigation state from the URL (`?shot=&tab=`), validated by the route. */
  search: ShotBoardSearch;
  /** Writes navigation state back to the URL. */
  onSearchChange: (search: ShotBoardSearch, options?: ShotBoardNavigateOptions) => void;
  /** Reports unsaved shot-editor changes, so the route can guard leaving the stage. */
  onDirtyChange?: (dirty: boolean) => void;
  /**
   * Reports work a reload or tab close would lose: the shot editor's unsaved changes or any
   * composer draft. Composer drafts survive in-app navigation, so this must only arm the
   * browser's beforeunload prompt, never an in-app leave prompt.
   */
  onUnsavedWorkChange?: (unsaved: boolean) => void;
}

const NO_FIELD_ERRORS: Partial<Record<ShotEditField, string>> = {};

/** Shot list refresh while tasks run; task progress itself polls with the queue's backoff. */
const ACTIVE_SHOTS_POLL_MS = 5_000;

export function ShotBoardPage({
  projectId,
  search,
  onSearchChange,
  onDirtyChange,
  onUnsavedWorkChange,
}: ShotBoardPageProps) {
  const { t } = useTranslation("shot-board");
  const activeAdminToken = useSessionStore((state) => state.adminToken);
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const tasksQuery = useRecentProjectTasks(projectId);
  const latestTasks = useMemo(
    () => latestTaskByShot(tasksQuery.data?.items ?? []),
    [tasksQuery.data],
  );
  const activity = tasksQuery.data
    ? summarizeGenerationActivity(tasksQuery.data, latestTasks)
    : null;
  // Shot states (queued → running → succeeded/failed) change while tasks are active. Shots only
  // poll while the task query itself polls, so they stop with its bounded window or its errors.
  const tasksActive = Boolean(tasksQuery.isPolling && activity && activity.active > 0);
  // First-frame checks finish on the worker, so the shots also poll while one is in flight
  // (bounded by the check's own window, so a lost worker does not poll forever).
  const shotsQuery = useProjectShots(projectId, {
    refetchInterval: (loaded) =>
      tasksActive || (loaded ?? []).some((shot) => isQcInFlight(shot.first_frame_qc))
        ? ACTIVE_SHOTS_POLL_MS
        : false,
  });
  const connectionsQuery = useConnections();
  const updateMutation = useUpdateShot(projectId);
  const enqueueMutation = useEnqueueShotTask(projectId);
  const batchMutation = useLaunchBatch(projectId);
  const retryFailedMutation = useRetryFailedShots(projectId);

  const storedSettings = useGenerationSettingsStore(
    (state) => state.byProject[projectId] ?? EMPTY_GENERATION_SETTINGS,
  );
  const setStoredSettings = useGenerationSettingsStore((state) => state.setForProject);
  const settings = withDefaultConnection(storedSettings, connectionsQuery.data);
  const setSettings = (value: GenerationSettingsValue) => setStoredSettings(projectId, value);
  const [setupOpen, setSetupOpen] = useState(false);
  const [editingShotId, setEditingShotId] = useState<string | null>(null);
  const [editFocus, setEditFocus] = useState<{ field: ShotEditFocusField; request: number }>({
    field: "action",
    request: 0,
  });
  /** The shot whose generate confirmation is open; `forceRetry` for a new attempt. */
  const [generateRequest, setGenerateRequest] = useState<{
    shotId: string;
    forceRetry: boolean;
  } | null>(null);
  const generateShotId = generateRequest?.shotId ?? null;
  /** The open shot editor has unsaved edits. */
  const [editDirty, setEditDirty] = useState(false);
  /** A shot or layout switch waiting for the user to confirm discarding the editor's edits. */
  const [pendingLeave, setPendingLeave] = useState<(() => void) | null>(null);
  const [filter, setFilter] = useState<ShotFilter>("all");
  const [batchOpen, setBatchOpen] = useState(false);
  const [firstFrameBatchOpen, setFirstFrameBatchOpen] = useState(false);
  /** Shots picked on the storyboard for a batch action (UI state, not in the URL). */
  const [pickedIds, setPickedIds] = useState<ReadonlySet<string>>(() => new Set());
  /** The picked shots a batch dialog was opened for; undefined when it covers the project. */
  const [batchSelection, setBatchSelection] = useState<readonly string[] | undefined>();
  const [retryFailedOpen, setRetryFailedOpen] = useState(false);

  const shots = useMemo(() => shotsQuery.data ?? [], [shotsQuery.data]);
  const storyBible = useStoryBible(projectId);
  const entities = useMemo(
    () => new Map((storyBible.data ?? []).map((entry) => [entry.code_name, entry])),
    [storyBible.data],
  );
  const characterNames = useMemo(
    () => new Map((storyBible.data ?? []).map((entry) => [entry.code_name, entry.display_name])),
    [storyBible.data],
  );
  const characterOptions = useMemo(
    () =>
      (storyBible.data ?? [])
        .filter((entry) => entry.entry_type === "character")
        .map((entry) => ({ code: entry.code_name, name: entry.display_name || entry.code_name })),
    [storyBible.data],
  );
  const locationNames = useMemo(
    () =>
      new Map(
        (storyBible.data ?? [])
          .filter((entry) => entry.entry_type === "location")
          .map((entry) => [entry.code_name, entry.display_name]),
      ),
    [storyBible.data],
  );
  // The set design of each location (floor plan and cameras), for the storyboard's scene headings.
  const locationSets = useMemo(
    () =>
      new Map(
        (storyBible.data ?? [])
          .filter((entry) => entry.entry_type === "location")
          .map((entry) => [entry.code_name, locationSet(entry)]),
      ),
    [storyBible.data],
  );
  // The set camera of each shot (C1, C2, …), read from its location's set in the Story Bible.
  const cameraLabels = useMemo(() => {
    const labels = new Map<string, string>();
    for (const shot of shots) {
      const camera = shotCamera(shot, locationSet(entities.get(shot.location_code.trim())));
      if (camera) labels.set(shot.id, camera.label);
    }
    return labels;
  }, [entities, shots]);
  const firstFrameJobs = useFirstFrameJobs(projectId);
  const frameActivity = useMemo(
    () => summarizeFirstFrameJobs(firstFrameJobs.data?.items ?? []),
    [firstFrameJobs.data],
  );
  // Each first frame that lands refreshes the shots, so thumbnails follow a running batch.
  const framesDone = frameActivity.batch?.done ?? 0;
  const lastFramesDone = useRef(framesDone);
  useEffect(() => {
    if (framesDone === lastFramesDone.current) return;
    lastFramesDone.current = framesDone;
    void queryClient.invalidateQueries({
      queryKey: queryKeys.projectShots(sessionVersion, projectId),
    });
  }, [framesDone, projectId, queryClient, sessionVersion]);
  const sceneIds = useMemo(() => groupShotsByScene(shots).map((group) => group.sceneId), [shots]);
  const navigatorOrder = useMemo(() => orderedShots(shots), [shots]);
  const selectedShot = useMemo(() => resolveSelectedShot(shots, search.shot), [shots, search.shot]);
  const missingShotId =
    shotsQuery.data && search.shot && selectedShot?.id !== search.shot ? search.shot : null;
  const selectedIndex = selectedShot ? navigatorOrder.indexOf(selectedShot) : -1;
  // Frame wells follow the project's output shape (the project list is already cached by the
  // app shell and the module route).
  const projectsQuery = useProjects();
  const currentProject = projectsQuery.data?.find((project) => project.id === projectId);
  const projectAspectRatio = currentProject?.aspect_ratio;
  const mediaAspect = useMemo(() => parseMediaAspect(projectAspectRatio), [projectAspectRatio]);

  // Loaded for the selected shot only; shares its cache entry with the take stage.
  useShotTakes(projectId, selectedShot?.id ?? "", { enabled: Boolean(selectedShot) });
  const tab: ShotBoardTab = isShotBoardTab(search.tab) ? search.tab : DEFAULT_SHOT_BOARD_TAB;
  const layout = shotBoardLayout(search);

  const connection = (connectionsQuery.data ?? []).find(
    (item) => item.enabled && item.id === settings.connectionId,
  );

  // When a task that was active is no longer active, it ended: refresh shots and takes once so
  // new states and takes appear without waiting for the next poll. Compared by task ID, so a task
  // finishing while another starts is still noticed; reset per project and session.
  const activeTaskIds = useMemo(
    () =>
      tasksQuery.data
        ? new Set(
            tasksQuery.data.items
              .filter((task) => isQueueTaskActive(task.state))
              .map((task) => task.id),
          )
        : null,
    [tasksQuery.data],
  );
  const previousActiveIds = useRef<{ scope: string; ids: Set<string> } | null>(null);
  useEffect(() => {
    const scope = `${sessionVersion}:${projectId}`;
    const before = previousActiveIds.current;
    if (!activeTaskIds) return;
    previousActiveIds.current = { scope, ids: activeTaskIds };
    if (!before || before.scope !== scope) return;
    if (![...before.ids].some((id) => !activeTaskIds.has(id))) return;
    void queryClient.invalidateQueries({
      queryKey: queryKeys.projectShots(sessionVersion, projectId),
    });
    void queryClient.invalidateQueries({
      queryKey: queryKeys.shotTakesPrefix(sessionVersion, projectId),
    });
  }, [activeTaskIds, projectId, queryClient, sessionVersion]);

  const { reset: resetUpdate } = updateMutation;
  const { reset: resetEnqueue } = enqueueMutation;
  const { reset: resetBatch } = batchMutation;
  const { reset: resetRetryFailed } = retryFailedMutation;
  // A new admin session must not show results or errors from the previous one.
  const startedSession = useRef(sessionVersion);
  useEffect(() => {
    if (startedSession.current === sessionVersion) return;
    startedSession.current = sessionVersion;
    resetUpdate();
    resetEnqueue();
    resetBatch();
    resetRetryFailed();
    setGenerateRequest(null);
  }, [resetBatch, resetEnqueue, resetRetryFailed, resetUpdate, sessionVersion]);

  const generateDisabledReason = !connection
    ? t("workspace.noConnectionReason")
    : !settings.modelId.trim()
      ? t("workspace.noModelReason")
      : null;

  const updateShotId = updateMutation.variables?.shotId ?? null;
  const updateErrors = useMemo(
    () => (updateMutation.error ? mapShotUpdateError(updateMutation.error) : null),
    [updateMutation.error],
  );

  useEffect(() => {
    onDirtyChange?.(editDirty);
  }, [editDirty, onDirtyChange]);

  // Switching shot or layout unmounts the shot editor; with unsaved edits, ask first.
  const guardEditDirty = (proceed: () => void) => {
    if (editDirty) setPendingLeave(() => proceed);
    else proceed();
  };
  const selectShotNow = (shotId: string) => {
    if (shotId !== selectedShot?.id) setGenerateRequest(null);
    // A new shot opens on its default tab, in the focus layout.
    onSearchChange({ shot: shotId });
  };
  const selectShot = (shotId: string) => {
    if (shotId === selectedShot?.id) return selectShotNow(shotId);
    guardEditDirty(() => selectShotNow(shotId));
  };
  const changeLayout = (next: "focus" | "board") =>
    guardEditDirty(() =>
      onSearchChange(
        { shot: selectedShot?.id, tab: search.tab, layout: next === "board" ? "board" : undefined },
        { replace: true },
      ),
    );

  // Unsaved composer text is kept in the draft store, but Escape still never acts on it.
  const composerDraft = useComposerDraftStore((state) =>
    selectedShot ? state.drafts[composerDraftKey(projectId, selectedShot.id)] : undefined,
  );
  const composerDirty = selectedShot
    ? isComposerDraftDirty(composerDraft, selectedShot.action)
    : false;
  const drafts = useComposerDraftStore((state) => state.drafts);
  // Once the project's shots have loaded, drop drafts of shots that no longer exist.
  const pruneProjectDrafts = useComposerDraftStore((state) => state.pruneProjectDrafts);
  const loadedShots = shotsQuery.data;
  useEffect(() => {
    if (loadedShots) {
      pruneProjectDrafts(
        projectId,
        loadedShots.map((shot) => shot.id),
      );
    }
  }, [loadedShots, projectId, pruneProjectDrafts]);
  const anyComposerDraftDirty = shots.some((shot) =>
    isComposerDraftDirty(drafts[composerDraftKey(projectId, shot.id)], shot.action),
  );
  const unsavedWork = editDirty || anyComposerDraftDirty;
  useEffect(() => {
    onUnsavedWorkChange?.(unsavedWork);
  }, [unsavedWork, onUnsavedWorkChange]);
  useEscapeToCloseWorkspace({
    enabled: layout !== "board",
    blocked:
      setupOpen ||
      batchOpen ||
      generateRequest !== null ||
      editingShotId !== null ||
      editDirty ||
      composerDirty ||
      pendingLeave !== null,
    onClose: () => changeLayout("board"),
  });

  // Opening a shot from inside the studio (Prev/Next, chain links) or from the storyboard
  // replaces the element that had focus, so the new shot's heading takes it.
  const focusWorkspaceNext = useRef(false);
  const openShotAndFocus = (shotId: string) => {
    const open = () => {
      focusWorkspaceNext.current = true;
      selectShotNow(shotId);
    };
    if (shotId === selectedShot?.id) open();
    else guardEditDirty(open);
  };
  useEffect(() => {
    focusWorkspaceNext.current = false;
  });
  const changeTab = (next: ShotBoardTab) => {
    if (!selectedShot) return;
    onSearchChange({ shot: selectedShot.id, tab: next }, { replace: true });
  };

  const openEditor = (shotId: string, focusField: ShotEditFocusField = "action") => {
    resetUpdate();
    setComposerShotId(null);
    setGenerateRequest(null);
    setEditingShotId(shotId);
    // A new request re-focuses the field even when the editor is already open.
    setEditFocus((current) => ({ field: focusField, request: current.request + 1 }));
  };
  const closeEditor = () => {
    resetUpdate();
    setEditingShotId(null);
    setEditDirty(false);
  };
  const saveShot = (shotId: string, update: ShotUpdate) => {
    updateMutation.mutate({ shotId, update });
  };

  // Opening the confirmation leaves an open shot editor (and its unsaved draft) alone.
  const openGenerate = (shotId: string, forceRetry = false) => {
    resetEnqueue();
    setGenerateRequest({ shotId, forceRetry });
  };
  const { resetPollingWindow } = tasksQuery;
  const confirmGenerate = useCallback(
    (shot: ProjectShot, forceRetry: boolean) => {
      if (!connection || generateDisabledReason) return;
      // New work restarts the bounded polling window.
      resetPollingWindow();
      enqueueMutation.mutate(
        buildEnqueueRequest({
          shotId: shot.id,
          connectionId: connection.id,
          modelId: settings.modelId,
          taskType: settings.taskType,
          forceRetry,
        }),
      );
      setGenerateRequest(null);
    },
    [connection, enqueueMutation, generateDisabledReason, resetPollingWindow, settings],
  );
  const enqueueShotId = enqueueMutation.variables?.request.shot_id ?? null;

  const refresh = () => {
    void shotsQuery.refetch({ cancelRefetch: true });
    void tasksQuery.refetch({ cancelRefetch: true });
    resetPollingWindow();
  };

  const generationSummary = connection
    ? t("workspace.generationSummary", {
        model: settings.modelId.trim() || t("workspace.noModel"),
        connection: connection.name,
      })
    : null;
  const shotPosition = (shot: ProjectShot) => ({
    scene: Math.max(1, sceneIds.indexOf(shot.scene_id) + 1),
    index: navigatorOrder.indexOf(shot) + 1,
    total: navigatorOrder.length,
  });
  // A video batch launched for the picked shots puts the picks away.
  const launchedBatch = batchMutation.data;
  const launchedForPicks = useRef(false);
  launchedForPicks.current = Boolean(batchSelection);
  useEffect(() => {
    if (launchedBatch && launchedForPicks.current) setPickedIds(new Set());
  }, [launchedBatch]);
  const density = useBoardDensityStore((state) => state.density);
  const anyDialogOpen = batchOpen || firstFrameBatchOpen || setupOpen || retryFailedOpen;
  // The queue drawer's "Retry" opens the retry of failed shots here (it asks before spending),
  // once the shots are loaded; the key is then dropped so a reload does not open it again.
  const retryRequested = search.retry === "failed" && Boolean(shotsQuery.data);
  useEffect(() => {
    if (!retryRequested) return;
    if (!retryFailedMutation.isPending) resetRetryFailed();
    setRetryFailedOpen(true);
    onSearchChange({ ...search, retry: undefined }, { replace: true });
  }, [retryRequested]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (layout !== "board" || pickedIds.size === 0 || anyDialogOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) setPickedIds(new Set());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [anyDialogOpen, layout, pickedIds.size]);
  const withoutTake = shots.filter((shot) => !shot.selected_take_id).length;
  // Picked shots in storyboard order; a shot deleted since it was picked drops out.
  const pickedShots = shots.filter((shot) => pickedIds.has(shot.id));
  const togglePick = (shotId: string) =>
    setPickedIds((current) => {
      const next = new Set(current);
      if (next.has(shotId)) next.delete(shotId);
      else next.add(shotId);
      return next;
    });
  const clearPicked = () => setPickedIds(new Set());
  const blockedCount = shots.filter(isShotBlocked).length;
  const failedShots = useMemo(() => shots.filter(isShotFailed), [shots]);
  const totalSeconds = shots.reduce(
    (sum, shot) => sum + (Number.isFinite(shot.duration_seconds) ? shot.duration_seconds : 0),
    0,
  );
  // The setup and batch dialogs are opened from several places without a Radix trigger, so the
  // element that opened them is remembered and gets focus back when they close.
  const dialogOpener = useRef<HTMLElement | null>(null);
  const rememberOpener = () => {
    dialogOpener.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
  };
  const returnFocusToOpener = (event: Event) => {
    // The opener can be gone (the disabled-reason link disappears once a connection is chosen);
    // then focus goes to the model chip, which opens the same setup.
    const target = dialogOpener.current?.isConnected
      ? dialogOpener.current
      : document.querySelector<HTMLElement>(
          '[data-testid="shot-composer"] button[aria-haspopup="dialog"], [data-testid="generation-setup-summary"]',
        );
    if (!target) return;
    event.preventDefault();
    target.focus();
  };
  const openSetup = () => {
    rememberOpener();
    setSetupOpen(true);
  };

  // Generate from the composer: a changed action is saved first (the backend recompiles the
  // prompt from it), then the usual confirmation opens. A failed save is shown on the composer.
  const [composerShotId, setComposerShotId] = useState<string | null>(null);
  const generateWithAction = (shot: ProjectShot, action: string) => {
    const next = action.trim();
    if (next === shot.action.trim()) {
      openGenerate(shot.id);
      return;
    }
    resetUpdate();
    setComposerShotId(shot.id);
    updateMutation.mutate(
      { shotId: shot.id, update: { action: next } },
      { onSuccess: () => openGenerate(shot.id) },
    );
  };
  const composerSaving = (shotId: string) =>
    composerShotId === shotId && updateShotId === shotId && updateMutation.isPending;
  const composerError = (shotId: string) =>
    composerShotId === shotId && updateShotId === shotId && updateErrors && editingShotId !== shotId
      ? (updateErrors.fieldErrors.action ??
        updateErrors.formError ??
        Object.values(updateErrors.fieldErrors)[0] ??
        null)
      : null;

  const renderLatestTask = (shot: ProjectShot) =>
    latestTasks.get(shot.id) ? (
      <ShotLatestTask
        projectId={projectId}
        task={latestTasks.get(shot.id)!}
        retryDisabledReason={
          generateDisabledReason ??
          (enqueueMutation.isPending ? t("workspace.requestInProgress") : null)
        }
        onRetry={() => openGenerate(shot.id, true)}
      />
    ) : null;

  const renderEditPanel = (shot: ProjectShot) =>
    editingShotId === shot.id ? (
      <ShotEditPanel
        key={shot.id}
        shot={shot}
        characters={characterOptions}
        shots={shots}
        isSaving={updateMutation.isPending && updateShotId === shot.id}
        fieldErrors={
          updateShotId === shot.id && updateErrors ? updateErrors.fieldErrors : NO_FIELD_ERRORS
        }
        formError={updateShotId === shot.id ? (updateErrors?.formError ?? null) : null}
        review={updateShotId === shot.id ? (updateMutation.data ?? null) : null}
        onSave={(update) => saveShot(shot.id, update)}
        onClose={closeEditor}
        onDirtyChange={setEditDirty}
        focusField={editFocus.field}
        focusRequest={editFocus.request}
      />
    ) : null;

  const renderShotActions = (shot: ProjectShot) => (
    <>
      {generateShotId === shot.id && connection && (
        <ShotGenerateConfirm
          shot={shot}
          connection={connection}
          modelId={settings.modelId}
          taskType={settings.taskType}
          isSubmitting={enqueueMutation.isPending}
          forceRetry={generateRequest?.forceRetry ?? false}
          onConfirm={() => confirmGenerate(shot, generateRequest?.forceRetry ?? false)}
          onCancel={() => setGenerateRequest(null)}
        />
      )}
      {enqueueShotId === shot.id && enqueueMutation.isPending && (
        <p role="status" className="text-sm text-muted-foreground">
          {t("workspace.queueing")}
        </p>
      )}
      {enqueueShotId === shot.id && enqueueMutation.data && (
        <ShotEnqueueResult
          projectId={projectId}
          task={enqueueMutation.data}
          liveTask={tasksQuery.data?.items.find((item) => item.id === enqueueMutation.data.id)}
          onDismiss={resetEnqueue}
          onRetry={generateDisabledReason ? undefined : () => openGenerate(shot.id, true)}
        />
      )}
      {enqueueShotId === shot.id && enqueueMutation.error && (
        <p
          role="alert"
          className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
        >
          {generationErrorMessage(enqueueMutation.error, "enqueue")}
        </p>
      )}
    </>
  );

  const modelChip = (
    <button
      type="button"
      onClick={openSetup}
      aria-haspopup="dialog"
      data-testid="generation-setup-summary"
      className="inline-flex h-9 max-w-full items-center gap-2 rounded-full border border-border bg-[var(--glass-strong)] px-3.5 text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <span
        aria-hidden="true"
        className={cn("size-2 rounded-full", connection ? "bg-success" : "bg-warning")}
      />
      <span className="truncate">{generationSummary ?? t("workspace.noProvider")}</span>
      <span aria-hidden="true">⌄</span>
    </button>
  );

  return (
    <MediaAspectContext.Provider value={mediaAspect}>
      <section
        data-testid="shot-board-page"
        data-project-id={projectId}
        aria-labelledby="shot-board-heading"
        className="relative isolate"
      >
        {/* The selected take's last frame, else the shot's first frame, so a shot with no
            take yet still lights the stage. */}
        <FrameAmbient
          assetId={
            (selectedShot?.selected_take_id ? selectedShot.last_frame_asset_id : null) ??
            selectedShot?.first_frame_asset_id
          }
        />
        {/* The storyboard shows its own visible heading once shots are listed. */}
        {(layout === "focus" || shots.length === 0) && (
          <h1 id="shot-board-heading" className="sr-only">
            {t("title")}
          </h1>
        )}

        <LeaveGuardDialog
          open={pendingLeave !== null}
          title={t("leaveGuard.shotEditTitle", { ns: "common" })}
          description={t("leaveGuard.shotEditBody", { ns: "common" })}
          confirmLabel={t("leaveGuard.shotEditConfirm", { ns: "common" })}
          onStay={() => setPendingLeave(null)}
          onLeave={() => {
            const proceed = pendingLeave;
            setPendingLeave(null);
            closeEditor();
            proceed?.();
          }}
        />

        <Dialog open={setupOpen} onOpenChange={setSetupOpen}>
          <DialogContent
            className="sm:max-w-xl"
            closeLabel={t("setup.done")}
            onCloseAutoFocus={returnFocusToOpener}
          >
            <DialogHeader>
              <DialogTitle>{t("setup.title")}</DialogTitle>
              <DialogDescription>{t("setup.description")}</DialogDescription>
            </DialogHeader>
            <div data-testid="generation-setup" data-setup-panel>
              <GenerationSettings
                connections={connectionsQuery.data ?? []}
                isLoading={connectionsQuery.isPending}
                isError={connectionsQuery.isError}
                errorMessage={authErrorMessage(
                  connectionsQuery.error,
                  activeAdminToken,
                  t("resources.connections"),
                )}
                onRetry={() => void connectionsQuery.refetch()}
                value={settings}
                onChange={setSettings}
              />
            </div>
          </DialogContent>
        </Dialog>

        <Dialog open={batchOpen} onOpenChange={setBatchOpen}>
          <DialogContent
            className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl"
            closeLabel={t("setup.done")}
            aria-describedby={undefined}
            onCloseAutoFocus={returnFocusToOpener}
          >
            <DialogTitle>{t("batchLaunch")}</DialogTitle>
            <BatchLaunchPanel
              projectId={projectId}
              shots={shots}
              sceneIds={sceneIds}
              selectedShotIds={batchSelection}
              connection={connection}
              modelId={settings.modelId}
              taskType={settings.taskType}
              isLaunching={batchMutation.isPending}
              result={batchMutation.data ?? null}
              errorMessage={
                batchMutation.error ? generationErrorMessage(batchMutation.error, "batch") : null
              }
              onLaunch={(request) => {
                resetPollingWindow();
                batchMutation.mutate(request);
              }}
            />
          </DialogContent>
        </Dialog>

        <FirstFrameBatchDialog
          open={firstFrameBatchOpen}
          onOpenChange={setFirstFrameBatchOpen}
          projectId={projectId}
          shots={shots}
          preferredConnectionId={settings.connectionId}
          batch={frameActivity.batch}
          progressError={firstFrameJobs.isError}
          onRefreshProgress={() => void firstFrameJobs.refetch()}
          entities={entities}
          selectedShotIds={batchSelection}
          // Picks are done with once their batch started.
          onStarted={() => batchSelection && clearPicked()}
        />

        <RetryFailedDialog
          open={retryFailedOpen}
          onOpenChange={setRetryFailedOpen}
          projectId={projectId}
          shots={shots}
          failedShots={failedShots}
          connection={connection}
          modelId={settings.modelId}
          taskType={settings.taskType}
          isRetrying={retryFailedMutation.isPending}
          result={retryFailedMutation.data ?? null}
          error={retryFailedMutation.error}
          onConfirm={() => {
            if (!connection) return;
            resetPollingWindow();
            retryFailedMutation.mutate({ connectionId: connection.id, modelId: settings.modelId });
          }}
        />

        {activity && activity.active > 0 && !tasksQuery.isPolling && !tasksQuery.isError && (
          <p
            role="status"
            data-testid="shot-board-refresh-stopped"
            className="mb-3 flex flex-wrap items-center gap-3 rounded-xl border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-warning"
          >
            {t("activity.stopped")}
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 rounded-full"
              onClick={refresh}
            >
              {t("refresh")}
            </Button>
          </p>
        )}
        {tasksQuery.isError && (
          <p
            role="alert"
            className="mb-3 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
          >
            {authErrorMessage(tasksQuery.error, activeAdminToken, t("resources.generationStatus"))}
          </p>
        )}

        <section aria-label={t("shotsRegion")}>
          <QueryState
            isLoading={shotsQuery.isPending}
            isError={shotsQuery.isError}
            hasData={Boolean(shotsQuery.data)}
            isEmpty={shots.length === 0}
            loadingMessage={t("loading")}
            errorMessage={authErrorMessage(
              shotsQuery.error,
              activeAdminToken,
              t("resources.shots"),
            )}
            emptyTitle={t("workspace.emptyListTitle")}
            emptyDescription={t("workspace.emptyListDescription")}
            onRetry={refresh}
          >
            {layout === "board" ? (
              <div className="space-y-6 pb-24">
                <div className="flex flex-wrap items-end justify-between gap-3 px-1 pt-1">
                  <div>
                    <p className="text-xs font-medium text-muted-foreground">
                      {t("board.eyebrow", {
                        count: shots.length,
                        seconds: formatSeconds(totalSeconds),
                      })}
                    </p>
                    <h1
                      id="shot-board-heading"
                      className="mt-1 text-4xl font-semibold tracking-tight"
                    >
                      {t("board.title")}
                    </h1>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {modelChip}
                    <ShotFilterBar shots={shots} filter={filter} onFilterChange={setFilter} />
                    <DensityToggle />
                    <LayoutToggle layout={layout} onChange={changeLayout} />
                  </div>
                </div>
                <CameraSuggestions projectId={projectId} shots={shots} />
                <ShotStoryboard
                  shots={shots}
                  filter={filter}
                  // Opened without a shot, the board marks none as current.
                  selectedShotId={search.shot ? selectedShot?.id : undefined}
                  onOpen={openShotAndFocus}
                  pendingFrames={frameActivity.pendingByShot}
                  locationNames={locationNames}
                  cameraLabels={cameraLabels}
                  locationSets={locationSets}
                  pickedIds={pickedIds}
                  onTogglePick={togglePick}
                  density={density}
                />
                {/* Room for the floating dock, so it never covers the last row of cards. */}
                <div aria-hidden="true" className="h-28 sm:h-20" />
                {pickedShots.length > 0 ? (
                  <div
                    role="toolbar"
                    aria-label={t("selection.label")}
                    data-testid="selection-bar"
                    className="fixed bottom-5 left-1/2 z-20 flex w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-wrap items-center gap-2 rounded-2xl bg-primary py-2 pr-2 pl-5 text-primary-foreground shadow-float"
                  >
                    <span className="text-sm font-semibold">
                      {t("selection.count", { count: pickedShots.length })}
                    </span>
                    <span className="max-w-60 truncate text-sm opacity-70">
                      {pickedShots
                        .map((shot) => String(shot.sequence_index).padStart(2, "0"))
                        .join(", ")}
                    </span>
                    <Button
                      type="button"
                      variant="secondary"
                      className="rounded-full"
                      aria-haspopup="dialog"
                      onClick={() => {
                        setBatchSelection(pickedShots.map((shot) => shot.id));
                        setFirstFrameBatchOpen(true);
                      }}
                    >
                      <ImagePlus aria-hidden="true" />
                      {t("selection.firstFrames")}
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      className="rounded-full"
                      aria-haspopup="dialog"
                      onClick={() => {
                        rememberOpener();
                        setBatchSelection(pickedShots.map((shot) => shot.id));
                        setBatchOpen(true);
                      }}
                    >
                      <Rocket aria-hidden="true" />
                      {t("selection.generate")}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      className="rounded-full text-primary-foreground/70 hover:bg-black/5 hover:text-primary-foreground"
                      onClick={clearPicked}
                    >
                      {t("selection.clear")}
                    </Button>
                  </div>
                ) : (
                  <div className="glass fixed bottom-5 left-1/2 z-20 flex w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-wrap items-center gap-3 rounded-2xl py-2.5 pr-2.5 pl-5">
                    <span className="text-sm text-muted-foreground">
                      {t("board.dock", { count: withoutTake, blocked: blockedCount })}
                    </span>
                    {failedShots.length > 0 && (
                      <Button
                        type="button"
                        variant="outline"
                        className="rounded-full"
                        aria-haspopup="dialog"
                        onClick={() => {
                          // A previous outcome must not look like the answer to a new confirmation.
                          if (!retryFailedMutation.isPending) resetRetryFailed();
                          setRetryFailedOpen(true);
                        }}
                      >
                        <RotateCcw aria-hidden="true" />
                        {t("retryFailed.open", { count: failedShots.length })}
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="outline"
                      className={cn(
                        "rounded-full",
                        (frameActivity.batch?.waiting.length ?? 0) > 0 &&
                          "border-warning/50 text-warning",
                      )}
                      aria-haspopup="dialog"
                      onClick={() => {
                        setBatchSelection(undefined);
                        setFirstFrameBatchOpen(true);
                      }}
                      data-testid="first-frame-batch-open"
                    >
                      {(frameActivity.batch?.waiting.length ?? 0) > 0 ? (
                        <>
                          <MessageCircleQuestion aria-hidden="true" />
                          {t("firstFrameBatch.dockAsking", {
                            count: frameActivity.batch!.waiting.length,
                          })}
                        </>
                      ) : frameActivity.anyActive &&
                        !(frameActivity.batch && frameActivity.batch.active > 0) ? (
                        <>
                          <LoaderCircle className="animate-spin" aria-hidden="true" />
                          {t("firstFrameBatch.dockPending", {
                            count: frameActivity.pendingByShot.size,
                          })}
                        </>
                      ) : frameActivity.batch && frameActivity.batch.active > 0 ? (
                        <>
                          <LoaderCircle className="animate-spin" aria-hidden="true" />
                          {t("firstFrameBatch.dockProgress", {
                            done: frameActivity.batch.done,
                            total: frameActivity.batch.jobs.length,
                          })}
                          <span
                            aria-hidden="true"
                            className="relative ml-1 h-1 w-16 overflow-hidden rounded-full bg-white/15"
                          >
                            <span
                              className="absolute inset-y-0 left-0 rounded-full bg-primary transition-[width] duration-500"
                              style={{
                                width: `${Math.round(
                                  ((frameActivity.batch.done + frameActivity.batch.failed.length) /
                                    Math.max(1, frameActivity.batch.jobs.length)) *
                                    100,
                                )}%`,
                              }}
                            />
                          </span>
                        </>
                      ) : (
                        <>
                          <ImagePlus aria-hidden="true" />
                          {t("firstFrameBatch.open")}
                        </>
                      )}
                    </Button>
                    <Button
                      type="button"
                      className="rounded-full"
                      aria-haspopup="dialog"
                      onClick={() => {
                        rememberOpener();
                        setBatchSelection(undefined);
                        setBatchOpen(true);
                      }}
                    >
                      <Rocket aria-hidden="true" />
                      {t("batchLaunch")}
                    </Button>
                  </div>
                )}
              </div>
            ) : (
              <div className="grid gap-4 lg:h-[calc(100dvh-var(--app-chrome-h))] lg:min-h-[34rem] lg:grid-cols-[7.5rem_minmax(0,1fr)]">
                <ShotRail
                  projectId={projectId}
                  shots={shots}
                  selectedShotId={selectedShot?.id}
                  filter="all"
                  onSelect={selectShot}
                  pendingFrames={frameActivity.pendingByShot}
                />
                <div className="min-w-0 space-y-3 lg:min-h-0">
                  {missingShotId && (
                    <p role="note" className="rounded-xl bg-warning/10 p-2.5 text-xs text-warning">
                      {t("workspace.missingShotNote", { shotId: missingShotId })}
                    </p>
                  )}
                  {selectedShot && (
                    <ShotWorkspace
                      key={selectedShot.id}
                      projectId={projectId}
                      shot={selectedShot}
                      shots={shots}
                      position={shotPosition(selectedShot)}
                      previousInOrder={
                        selectedIndex > 0 ? navigatorOrder[selectedIndex - 1] : undefined
                      }
                      nextInOrder={
                        selectedIndex >= 0 ? navigatorOrder[selectedIndex + 1] : undefined
                      }
                      onSelectShot={openShotAndFocus}
                      onOpenBoard={() => changeLayout("board")}
                      focusOnMount={focusWorkspaceNext.current}
                      tab={tab}
                      onTabChange={changeTab}
                      canGenerate={!generateDisabledReason && !enqueueMutation.isPending}
                      generateDisabledReason={generateDisabledReason}
                      onSetUpGeneration={openSetup}
                      onGenerate={(action) => generateWithAction(selectedShot, action)}
                      composerError={composerError(selectedShot.id)}
                      confirmOpen={generateShotId === selectedShot.id}
                      isSavingAction={composerSaving(selectedShot.id)}
                      generationSummary={generationSummary}
                      aspectRatio={projectAspectRatio}
                      isEditing={editingShotId === selectedShot.id}
                      onEdit={() => {
                        openEditor(selectedShot.id);
                        if (tab !== "details") changeTab("details");
                      }}
                      onEditActionBoundaries={() => openEditor(selectedShot.id, "action_start")}
                      editPanel={renderEditPanel(selectedShot)}
                      actions={renderShotActions(selectedShot)}
                      latestTask={renderLatestTask(selectedShot)}
                      firstFrameAction={
                        <>
                          {/* The camera decides the room of the first frame: chosen before drawing. */}
                          <ShotSetCamera
                            projectId={projectId}
                            shot={selectedShot}
                            location={entities.get(selectedShot.location_code.trim())}
                          />
                          <ShotFirstFrameGenerator
                            key={selectedShot.id}
                            projectId={projectId}
                            shot={selectedShot}
                            preferredConnectionId={settings.connectionId}
                            serverJob={frameActivity.latestByShot.get(selectedShot.id)}
                          />
                          {selectedShot.first_frame_asset_id &&
                            !(
                              selectedShot.continuity_mode === "frame_chain" &&
                              selectedShot.previous_shot_id
                            ) && (
                              <ShotFirstFrameEditor
                                key={`edit-${selectedShot.id}`}
                                projectId={projectId}
                                shot={selectedShot}
                                preferredConnectionId={settings.connectionId}
                              />
                            )}
                          <ShotFirstFrameHistory
                            key={`history-${selectedShot.id}`}
                            projectId={projectId}
                            shot={selectedShot}
                          />
                          <ShotReferenceRoles
                            job={frameActivity.latestByShot.get(selectedShot.id)}
                            firstFrameAssetId={selectedShot.first_frame_asset_id}
                            entities={entities}
                          />
                          <ShotFrameQc
                            projectId={projectId}
                            shot={selectedShot}
                            preferredConnectionId={settings.connectionId}
                            characterNames={characterNames}
                            uncheckedCount={uncheckedFirstFrameShots(shots).length}
                          />
                          <ShotSceneMaster
                            projectId={projectId}
                            shot={selectedShot}
                            sceneMaster={shots.find(
                              (s) => s.scene_id === selectedShot.scene_id && s.is_scene_master,
                            )}
                          />
                        </>
                      }
                      firstFramePending={frameActivity.pendingByShot.get(selectedShot.id)}
                      entities={entities}
                      stage={(composer) => (
                        <ShotTakeReview
                          key={selectedShot.id}
                          projectId={projectId}
                          shot={selectedShot}
                          shots={shots}
                          fps={currentProject?.fps}
                          connection={connection}
                          modelId={settings.modelId}
                          regenerateDisabledReason={generateDisabledReason}
                          composer={composer}
                          hasActiveTask={isQueueTaskActive(
                            latestTasks.get(selectedShot.id)?.state ?? "succeeded",
                          )}
                          onSelectShot={openShotAndFocus}
                          onNewTake={
                            generateDisabledReason ||
                            enqueueMutation.isPending ||
                            editingShotId === selectedShot.id
                              ? null
                              : () => openGenerate(selectedShot.id)
                          }
                        />
                      )}
                    />
                  )}
                </div>
              </div>
            )}
          </QueryState>
        </section>
      </section>
    </MediaAspectContext.Provider>
  );
}

/** Large / compact storyboard cards. */
function DensityToggle() {
  const { t } = useTranslation("shot-board");
  const density = useBoardDensityStore((state) => state.density);
  const setDensity = useBoardDensityStore((state) => state.setDensity);
  return (
    <div
      role="group"
      aria-label={t("density.label")}
      className="flex gap-0.5 rounded-xl border border-border bg-[var(--glass-strong)] p-1"
    >
      {(["large", "compact"] as const).map((value) => (
        <button
          key={value}
          type="button"
          aria-pressed={density === value}
          onClick={() => setDensity(value)}
          className={cn(
            "inline-flex h-8 items-center rounded-lg px-3 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
            density === value
              ? "bg-accent text-foreground"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {t(`density.${value}`)}
        </button>
      ))}
    </div>
  );
}

/** Storyboard / Focus switch, as the segmented control of the prototype. */
function LayoutToggle({
  layout,
  onChange,
}: {
  layout: "focus" | "board";
  onChange: (layout: "focus" | "board") => void;
}) {
  const { t } = useTranslation("shot-board");
  return (
    <div
      role="group"
      aria-label={t("layout.label")}
      className="flex gap-0.5 rounded-xl border border-border bg-[var(--glass-strong)] p-1"
    >
      {(["board", "focus"] as const).map((value) => {
        const Icon = value === "board" ? LayoutGrid : Focus;
        return (
          <button
            key={value}
            type="button"
            aria-pressed={layout === value}
            onClick={() => onChange(value)}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
              layout === value
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className="size-4" aria-hidden="true" />
            {t(`layout.${value}`)}
          </button>
        );
      })}
    </div>
  );
}

export default ShotBoardPage;
