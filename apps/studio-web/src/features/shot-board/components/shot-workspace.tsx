import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Eye,
  ImageOff,
  LayoutGrid,
  Pencil,
  TriangleAlert,
} from "lucide-react";
import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  composerText,
  isComposerDraftDirty,
  useComposerDraftStore,
} from "@/features/shot-board/composer-draft-store";
import { StateBadge } from "@/features/shot-board/components/shot-badges";
import {
  InspectorHeading,
  ShotDetails,
  ShotPromptLint,
} from "@/features/shot-board/components/shot-details";
import { FramePendingOverlay } from "@/features/shot-board/components/frame-pending-overlay";
import { TakeMedia } from "@/features/shot-board/components/take-media";
import type { FramePending } from "@/features/shot-board/first-frame-activity";
import type { StoryBibleEntity } from "@/entities/story-bible/api";
import { SHOT_BOARD_TABS, type ShotBoardTab } from "@/features/shot-board/search";
import { cameraMotionLabel, shotSizeLabel } from "@/features/shot-board/shot-labels";
import {
  shotApprovalLabel,
  shotApprovalTone,
  shotContinuityLabel,
  shotGenerationLabel,
  shotGenerationTone,
  shotLabel,
  SHOT_LIMITS,
  type ProjectShot,
} from "@/features/shot-board/state";
import {
  FRAME_PREVIEW_MAX_BYTES,
  isPredecessorOutOfOrder,
  predecessorOrderWarning,
} from "@/features/shot-board/takes";
import { formatSeconds, shotLintSummary } from "@/features/shot-board/workspace";
import {
  hasCommandModifier,
  isEditableTarget,
  isImeComposing,
  isInsideOverlay,
  isMediaTarget,
} from "@/lib/keyboard";
import { useMediaAspect } from "@/lib/media/aspect";
import { cn } from "@/lib/utils";

/** Where the shot sits in the project, for the eyebrow above its title. */
export interface ShotPosition {
  scene: number;
  index: number;
  total: number;
}

interface ShotWorkspaceProps {
  /** Owner of the shot; composer drafts are kept per project and shot. */
  projectId: string;
  shot: ProjectShot;
  /** All shots of the project, to name linked shots. */
  shots: readonly ProjectShot[];
  position: ShotPosition;
  /** Neighbours in navigator order, for previous/next navigation. */
  previousInOrder: ProjectShot | undefined;
  nextInOrder: ProjectShot | undefined;
  onSelectShot: (shotId: string) => void;
  /** Switches to the storyboard layout. */
  onOpenBoard?: () => void;
  tab: ShotBoardTab;
  onTabChange: (tab: ShotBoardTab) => void;
  canGenerate: boolean;
  generateDisabledReason: string | null;
  /** Opens the generation setup; offered next to a setup-related disabled reason. */
  onSetUpGeneration?: () => void;
  /**
   * Generates a take. `action` is the composer's action text: when it differs from the shot's,
   * the shot is saved (and its prompt recompiled) first.
   */
  onGenerate: (action: string) => void;
  /** Saving the composer's action failed, or is in progress. */
  composerError?: string | null;
  isSavingAction?: boolean;
  /** The generate confirmation for this shot is open: the action it will use is frozen. */
  confirmOpen?: boolean;
  /** Model and connection the next take uses, for the composer's model chip. */
  generationSummary: string | null;
  /** Project output aspect, for the composer's format chip. */
  aspectRatio?: string;
  isEditing: boolean;
  onEdit: () => void;
  /** Opens the editor on the action boundaries (lint shortcut for an unspecified handoff). */
  onEditActionBoundaries?: () => void;
  /** The shot editor, shown in the Details tab while editing. */
  editPanel?: ReactNode;
  /** Generate confirmation, queueing status and enqueue result, above the composer. */
  actions: ReactNode;
  /** The take stage (viewer, take strip); it docks the composer it receives at its bottom. */
  stage: (composer: ReactNode) => ReactNode;
  /** The latest generation task of the shot, at the foot of the inspector. */
  latestTask?: ReactNode;
  /** Generates the shot's first frame (rendered under the frame chain). */
  firstFrameAction?: ReactNode;
  /** The shot's first frame is being rendered or waits in a batch. */
  firstFramePending?: FramePending;
  /** Story Bible entries by code, for named entity chips. */
  entities?: ReadonlyMap<string, StoryBibleEntity>;
  /** Move focus to the shot heading on mount (after Prev/Next or a chain link replaced it). */
  focusOnMount?: boolean;
}

/**
 * The selected shot as a studio, as in the approved prototype: a centred title, the takes
 * large in the middle with the composer docked under them, and an inspector for the compiled
 * prompt, the shot's details and its continuity.
 */
export function ShotWorkspace({
  projectId,
  shot,
  shots,
  position,
  previousInOrder,
  nextInOrder,
  onSelectShot,
  onOpenBoard,
  tab,
  onTabChange,
  canGenerate,
  generateDisabledReason,
  onSetUpGeneration,
  onGenerate,
  composerError = null,
  isSavingAction = false,
  confirmOpen = false,
  generationSummary,
  aspectRatio,
  isEditing,
  onEdit,
  onEditActionBoundaries,
  editPanel,
  actions,
  stage,
  latestTask,
  firstFrameAction,
  firstFramePending,
  entities,
  focusOnMount = false,
}: ShotWorkspaceProps) {
  const { t } = useTranslation("shot-board");
  const idPrefix = useId();
  const tabRefs = useRef<Partial<Record<ShotBoardTab, HTMLButtonElement | null>>>({});
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  // Mount-only: the workspace is keyed by shot, so this runs once per opened shot.
  useEffect(() => {
    if (focusOnMount) headingRef.current?.focus();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const label = shotLabel(shot);
  const aspect = useMediaAspect();
  const lint = shotLintSummary(shot);
  const predecessor = shot.previous_shot_id
    ? shots.find((candidate) => candidate.id === shot.previous_shot_id)
    : undefined;
  const successors = shots.filter((candidate) => candidate.previous_shot_id === shot.id);
  // Only a frame-chained shot starts from its predecessor's last frame; any other shot starts
  // from the first frame set on it, if any (ADR-020).
  const chainedFrom = shot.continuity_mode === "frame_chain" ? predecessor : undefined;
  const headingId = `${idPrefix}-heading`;
  const tabId = (value: ShotBoardTab) => `${idPrefix}-tab-${value}`;
  const panelId = `${idPrefix}-panel`;
  const actionId = `${idPrefix}-action`;
  // The composer's draft lives in a store keyed by project and shot, so Prev/Next, the rail or
  // the storyboard never drop typed text. Without an entry the composer follows the saved
  // action; an entry is never overwritten by a refetched saved action, and it is dropped once
  // the saved action equals it (the draft was saved, here or in the shot editor).
  const draft = useComposerDraftStore((state) => state.drafts[`${projectId}:${shot.id}`]);
  const setDraft = useComposerDraftStore((state) => state.setDraft);
  const clearDraft = useComposerDraftStore((state) => state.clearDraft);
  const action = composerText(draft, shot.action);
  const setAction = (text: string) => setDraft(projectId, shot.id, text);
  useEffect(() => {
    if (draft !== undefined && draft === shot.action) clearDraft(projectId, shot.id);
  }, [clearDraft, draft, projectId, shot.action, shot.id]);
  const trimmed = action.trim();
  const dirty = isComposerDraftDirty(draft, shot.action);
  const localError = !trimmed
    ? t("composer.emptyAction")
    : trimmed.length > SHOT_LIMITS.actionMaxChars
      ? t("composer.tooLong", { max: SHOT_LIMITS.actionMaxChars })
      : null;
  // While the editor or the confirmation is open the action is not the composer's to change.
  const frozen = isEditing || confirmOpen || isSavingAction;
  const generateDisabled = !canGenerate || isSavingAction || isEditing || Boolean(localError);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  // A failed save hands focus back to the text it is about.
  useEffect(() => {
    if (composerError) textareaRef.current?.focus();
  }, [composerError]);

  // `G` generates, as the composer's key hint says, unless the user is typing, a dialog or the
  // editor is open, or the key is held down.
  const generateRef = useRef(() => {});
  generateRef.current = () => {
    if (!generateDisabled && !confirmOpen) onGenerate(action);
  };
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      // Caps Lock and Shift still type "G"; Ctrl, Cmd and Alt make it another shortcut.
      if (event.key.toLowerCase() !== "g" || hasCommandModifier(event)) return;
      if (event.defaultPrevented || event.repeat || isImeComposing(event)) return;
      const target = event.target;
      if (
        isEditableTarget(target) ||
        isInsideOverlay(target) ||
        isMediaTarget(target) ||
        (target instanceof Element && target.closest("[role=tab]"))
      ) {
        return;
      }
      event.preventDefault();
      generateRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Move from the focused tab (it may differ from the selected one after a click elsewhere).
    const focused = SHOT_BOARD_TABS.find((value) => tabRefs.current[value] === event.target);
    const index = SHOT_BOARD_TABS.indexOf(focused ?? tab);
    const next =
      event.key === "ArrowRight"
        ? SHOT_BOARD_TABS[(index + 1) % SHOT_BOARD_TABS.length]
        : event.key === "ArrowLeft"
          ? SHOT_BOARD_TABS[(index - 1 + SHOT_BOARD_TABS.length) % SHOT_BOARD_TABS.length]
          : event.key === "Home"
            ? SHOT_BOARD_TABS[0]
            : event.key === "End"
              ? SHOT_BOARD_TABS[SHOT_BOARD_TABS.length - 1]
              : undefined;
    if (!next) return;
    event.preventDefault();
    onTabChange(next);
    tabRefs.current[next]?.focus();
  };

  // The model chip is a button and keeps the pill look; the other chips only inform.
  const chip =
    "inline-flex h-8 items-center gap-1.5 rounded-full border border-border px-3 text-xs text-muted-foreground";
  // Information chips (not buttons): pill-shaped like the prototype, no hover affordance.
  const info =
    "inline-flex h-8 cursor-default items-center gap-1.5 rounded-full border border-border bg-[var(--glass-strong)] px-3 text-xs text-muted-foreground";

  const composer = (
    <div className="space-y-2">
      {actions}
      <div
        className="glass focus-ring-within rounded-3xl px-4 pt-3 pb-3 sm:px-5"
        data-testid="shot-composer"
      >
        <label htmlFor={actionId} className="sr-only">
          {t("composer.actionLabel")}
        </label>
        <textarea
          id={actionId}
          ref={textareaRef}
          value={action}
          onChange={(event) => setAction(event.target.value)}
          rows={2}
          maxLength={SHOT_LIMITS.actionMaxChars + 1}
          placeholder={t("composer.placeholder")}
          readOnly={frozen}
          aria-invalid={localError || composerError ? true : undefined}
          aria-describedby={`${actionId}-hint`}
          className="block w-full resize-none bg-transparent text-[15px] leading-relaxed outline-none placeholder:text-muted-foreground"
        />
        <p
          id={`${actionId}-hint`}
          className={cn("mt-1 text-xs text-muted-foreground", !dirty && !frozen && "sr-only")}
        >
          {isEditing
            ? t("composer.editorOpen")
            : confirmOpen
              ? t("composer.confirmOpen")
              : dirty
                ? t("composer.willSave")
                : t("composer.actionHint")}
        </p>
        {(composerError || (dirty && localError)) && (
          <p role="alert" className="mt-1 text-xs text-destructive">
            {composerError ?? localError}
          </p>
        )}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {onSetUpGeneration && (
            <button
              type="button"
              onClick={onSetUpGeneration}
              aria-haspopup="dialog"
              className={cn(
                chip,
                "font-medium text-foreground hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
              )}
            >
              {generationSummary ?? t("workspace.noProvider")}
              <span aria-hidden="true">⌄</span>
            </button>
          )}
          <span className={cn(info, "font-mono")} title={t("composer.chips.duration")}>
            {formatSeconds(shot.duration_seconds)}
          </span>
          {aspectRatio && (
            <span className={cn(info, "font-mono")} title={t("composer.chips.aspect")}>
              {aspectRatio}
            </span>
          )}
          <span
            className={cn(info, shot.first_frame_asset_id && !chainedFrom && "pl-1")}
            title={t("composer.chips.firstFrame")}
          >
            {shot.first_frame_asset_id && !chainedFrom && (
              <span
                aria-hidden="true"
                className="relative h-6 shrink-0 overflow-hidden rounded-full bg-media-well"
                style={{ aspectRatio: aspect.ratio }}
              >
                <TakeMedia
                  assetId={shot.first_frame_asset_id}
                  label={t("frames.firstOf", { label })}
                  maxBytes={FRAME_PREVIEW_MAX_BYTES}
                  variant="cover"
                />
              </span>
            )}
            {chainedFrom
              ? t("composer.firstFrameFrom", {
                  shot: t("studio.shotNumber", { number: chainedFrom.sequence_index }),
                })
              : shot.first_frame_asset_id
                ? t("composer.firstFrameSet")
                : shotContinuityLabel(shot.continuity_mode)}
          </span>
          <Button
            type="button"
            className="ml-auto h-10 rounded-full px-5"
            onClick={() => onGenerate(action)}
            disabled={generateDisabled}
            title={generateDisabledReason ?? undefined}
            aria-haspopup="dialog"
          >
            {isSavingAction ? t("composer.saving") : t("workspace.generate")}
            <span className="sr-only"> {label}</span>
            <kbd
              aria-hidden="true"
              className="rounded border border-current/30 px-1.5 font-mono text-xs opacity-70"
            >
              G
            </kbd>
          </Button>
        </div>
        {generateDisabledReason && (
          <p className="mt-2 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            {generateDisabledReason}
            {onSetUpGeneration && (
              <button
                type="button"
                onClick={onSetUpGeneration}
                className="font-medium text-foreground underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                {t("workspace.setUpGeneration")}
              </button>
            )}
          </p>
        )}
      </div>
    </div>
  );

  return (
    <section
      aria-labelledby={headingId}
      data-testid={`shot-workspace-${shot.id}`}
      className="grid min-w-0 gap-4 lg:h-full lg:min-h-0 lg:grid-cols-[minmax(0,1fr)_21rem] xl:grid-cols-[minmax(0,1fr)_22.5rem]"
    >
      <div className="flex min-w-0 flex-col gap-3 lg:min-h-0">
        <header className="relative px-20 text-center sm:px-24">
          <div className="absolute top-0 left-0 flex gap-1">
            {onOpenBoard && (
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="size-8 rounded-full"
                onClick={onOpenBoard}
                aria-label={t("layout.board")}
                title={t("layout.board")}
              >
                <LayoutGrid aria-hidden="true" />
              </Button>
            )}
          </div>
          <p className="flex flex-wrap items-center justify-center gap-x-2.5 text-xs font-medium text-muted-foreground">
            <span>{t("studio.scene", { number: position.scene })}</span>
            <span>{t("studio.shotOf", { index: position.index, total: position.total })}</span>
            {shot.shot_size && (
              <span className="hidden sm:inline">{shotSizeLabel(shot.shot_size)}</span>
            )}
            {shot.camera_motion && (
              <span className="hidden sm:inline">{cameraMotionLabel(shot.camera_motion)}</span>
            )}
            <span>{formatSeconds(shot.duration_seconds)}</span>
          </p>
          <h3
            id={headingId}
            ref={headingRef}
            tabIndex={-1}
            className="mt-0.5 line-clamp-1 text-lg font-semibold sm:line-clamp-2 sm:text-xl tracking-tight break-words focus-visible:outline-none"
          >
            <span className="sr-only">{label}</span>
            <span aria-hidden="true">{shot.title.trim() || label}</span>
          </h3>
          <div className="sr-only" data-testid="shot-status">
            <StateBadge
              size="sm"
              tone={shotGenerationTone(shot.generation_state)}
              testId="shot-generation-state"
            >
              {shotGenerationLabel(shot.generation_state)}
            </StateBadge>
            <StateBadge
              size="sm"
              tone={shotApprovalTone(shot.approval_state)}
              testId="shot-approval-state"
            >
              {shotApprovalLabel(shot.approval_state)}
            </StateBadge>
            <StateBadge size="sm" tone={lint.tone} testId="shot-lint-status">
              {lint.label}
            </StateBadge>
            <span data-testid="shot-take-status">
              {shot.selected_take_id ? t("workspace.takeSelected") : t("noSelectedTake")}
            </span>
          </div>
          <div className="absolute top-0 right-0 flex gap-1">
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-8 rounded-full"
              disabled={!previousInOrder}
              onClick={() => previousInOrder && onSelectShot(previousInOrder.id)}
              aria-label={
                previousInOrder
                  ? t("workspace.previousShotNamed", { label: shotLabel(previousInOrder) })
                  : t("workspace.previousShot")
              }
            >
              <ChevronLeft aria-hidden="true" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-8 rounded-full"
              disabled={!nextInOrder}
              onClick={() => nextInOrder && onSelectShot(nextInOrder.id)}
              aria-label={
                nextInOrder
                  ? t("workspace.nextShotNamed", { label: shotLabel(nextInOrder) })
                  : t("workspace.nextShot")
              }
            >
              <ChevronRight aria-hidden="true" />
            </Button>
          </div>
        </header>

        {isPredecessorOutOfOrder(shot, predecessor) && predecessor && (
          <p
            role="note"
            data-testid="shot-predecessor-warning"
            className="mx-auto flex max-w-2xl items-start gap-2 rounded-xl bg-warning/10 p-2.5 text-xs text-warning"
          >
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span>
              {t("workspace.predecessorOutOfOrder", {
                warning: predecessorOrderWarning(),
                previous: shotLabel(predecessor),
                previousIndex: predecessor.sequence_index,
                index: shot.sequence_index,
              })}
            </span>
          </p>
        )}

        <div className="flex min-w-0 flex-col lg:min-h-0 lg:flex-1">{stage(composer)}</div>
      </div>

      <aside className="glass flex min-w-0 flex-col gap-4 rounded-3xl p-4 lg:min-h-0 lg:overflow-y-auto [scrollbar-width:thin]">
        <div
          role="tablist"
          aria-label={t("workspace.sections", { label })}
          onKeyDown={onTabKeyDown}
          className="flex gap-1 rounded-xl border border-border bg-[var(--glass-strong)] p-1"
        >
          {SHOT_BOARD_TABS.map((value) => {
            const active = value === tab;
            const badge =
              value === "prompt" && shot.lint_report.length > 0
                ? String(shot.lint_report.length)
                : null;
            return (
              <button
                key={value}
                ref={(element) => {
                  tabRefs.current[value] = element;
                }}
                type="button"
                role="tab"
                id={tabId(value)}
                aria-selected={active}
                aria-controls={panelId}
                tabIndex={active ? 0 : -1}
                onClick={() => onTabChange(value)}
                className={cn(
                  "inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-sm whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                  active
                    ? "bg-primary font-medium text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t(`workspace.tabs.${value}`)}
                {badge && (
                  <span className="rounded-full bg-black/20 px-1.5 text-xs tabular-nums">
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* The editor stays mounted across tabs so a draft is never lost by switching tabs. */}
        {editPanel}

        <div
          role="tabpanel"
          id={panelId}
          aria-labelledby={tabId(tab)}
          data-testid={`shot-tab-panel-${tab}`}
          className="min-w-0"
        >
          {tab === "prompt" ? (
            <div className="space-y-5">
              {/* First: the first frame decides how the next video starts (ADR-020), and the
                  prompt below can be long. */}
              <section>
                <InspectorHeading>{t("studio.frameChain")}</InspectorHeading>
                <FrameChain
                  shot={shot}
                  predecessor={predecessor}
                  successors={successors}
                  pending={firstFramePending}
                />
                {firstFrameAction && <div className="mt-3">{firstFrameAction}</div>}
              </section>
              <ShotPromptLint
                shot={shot}
                entities={entities}
                onEditActionBoundaries={onEditActionBoundaries}
              />
              <section>
                <InspectorHeading>{t("studio.details")}</InspectorHeading>
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
                  <dt className="text-muted-foreground">{t("studio.shotSize")}</dt>
                  <dd className="text-right font-medium">{shotSizeLabel(shot.shot_size) || "—"}</dd>
                  <dt className="text-muted-foreground">{t("studio.cameraMotion")}</dt>
                  <dd className="text-right font-medium">
                    {cameraMotionLabel(shot.camera_motion) || "—"}
                  </dd>
                  <dt className="text-muted-foreground">{t("studio.duration")}</dt>
                  <dd className="text-right font-mono font-medium">
                    {formatSeconds(shot.duration_seconds)}
                  </dd>
                  <dt className="text-muted-foreground">{t("studio.take")}</dt>
                  <dd className="text-right font-medium">
                    {shot.selected_take_id ? t("workspace.takeSelected") : t("noSelectedTake")}
                  </dd>
                </dl>
              </section>
            </div>
          ) : tab === "details" ? (
            <div className="space-y-4">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="rounded-full"
                onClick={onEdit}
                disabled={isEditing}
                aria-label={t("workspace.editShotNamed", { label })}
              >
                <Pencil aria-hidden="true" />
                {t("workspace.editShot")}
              </Button>
              <ShotDetails shot={shot} shots={shots} entities={entities} />
            </div>
          ) : (
            <ContinuityPanel
              shot={shot}
              predecessor={predecessor}
              successors={successors}
              onSelectShot={onSelectShot}
            />
          )}
        </div>

        {latestTask && <div className="mt-auto">{latestTask}</div>}
      </aside>
    </section>
  );
}

/** First and last frame of the shot, with where each comes from and goes. */
function FrameChain({
  shot,
  predecessor,
  successors,
  pending,
}: {
  shot: ProjectShot;
  predecessor: ProjectShot | undefined;
  successors: readonly ProjectShot[];
  pending?: FramePending;
}) {
  const { t } = useTranslation("shot-board");
  const aspect = useMediaAspect();
  const label = shotLabel(shot);
  const chainedFrom = shot.continuity_mode === "frame_chain" ? predecessor : undefined;
  const lastFrameAssetId = shot.selected_take_id ? shot.last_frame_asset_id : null;
  // An empty slot reads as "nothing yet" (dashed, an icon) rather than a black frame.
  const well = (assetId: string | null) =>
    cn(
      "relative grid shrink-0 place-items-center overflow-hidden rounded-lg",
      assetId ? "bg-media-well" : "border border-dashed border-border text-muted-foreground",
      aspect.portrait ? "w-12" : "w-20",
    );
  return (
    <div className="grid grid-cols-2 gap-3 text-xs">
      <div className="flex items-center gap-2.5">
        <span className={well(shot.first_frame_asset_id)} style={{ aspectRatio: aspect.ratio }}>
          {!shot.first_frame_asset_id && <ImageOff className="size-4" aria-hidden="true" />}
          <TakeMedia
            assetId={shot.first_frame_asset_id}
            label={t("frames.firstOf", { label })}
            maxBytes={FRAME_PREVIEW_MAX_BYTES}
            variant="cover"
          />
          {pending && <FramePendingOverlay state={pending} compact />}
        </span>
        <span className="min-w-0">
          <b className="block font-semibold text-foreground">{t("frames.first")}</b>
          <span className="text-muted-foreground">
            {chainedFrom
              ? t("studio.fromShot", {
                  shot: t("studio.shotNumber", { number: chainedFrom.sequence_index }),
                })
              : shot.first_frame_asset_id
                ? t("studio.firstFrameSet")
                : t("studio.free")}
          </span>
        </span>
      </div>
      <div className="flex items-center gap-2.5">
        <span className={well(lastFrameAssetId)} style={{ aspectRatio: aspect.ratio }}>
          {!lastFrameAssetId && <ImageOff className="size-4" aria-hidden="true" />}
          <TakeMedia
            assetId={lastFrameAssetId}
            label={t("frames.lastOf", { label })}
            maxBytes={FRAME_PREVIEW_MAX_BYTES}
            variant="cover"
          />
        </span>
        <span className="min-w-0">
          <b className="block font-semibold text-foreground">{t("frames.last")}</b>
          <span className="text-muted-foreground">
            {successors.length > 0
              ? t("studio.intoShot", {
                  shot: t("studio.shotNumber", { number: successors[0]!.sequence_index }),
                })
              : t("studio.notChained")}
          </span>
        </span>
      </div>
    </div>
  );
}

/** The frame chain around the shot: where its first frame comes from and where its last goes. */
function ContinuityPanel({
  shot,
  predecessor,
  successors,
  onSelectShot,
}: {
  shot: ProjectShot;
  predecessor: ProjectShot | undefined;
  successors: readonly ProjectShot[];
  onSelectShot: (shotId: string) => void;
}) {
  const { t } = useTranslation("shot-board");
  const label = shotLabel(shot);
  return (
    <div className="space-y-4 text-sm">
      {predecessor && <CutCheck shot={shot} previous={predecessor} />}
      <p>
        <span className="text-muted-foreground">{t("continuity.mode")} </span>
        {shotContinuityLabel(shot.continuity_mode)}
      </p>
      <div className="grid grid-cols-[auto_auto_auto] items-center justify-start gap-3">
        <figure className="space-y-1">
          <TakeMedia
            assetId={shot.first_frame_asset_id}
            label={t("frames.firstOf", { label })}
            maxBytes={FRAME_PREVIEW_MAX_BYTES}
            variant="frame"
            emptyText={t("frames.noFirst")}
          />
          <figcaption className="text-xs text-muted-foreground">{t("frames.first")}</figcaption>
        </figure>
        <ArrowRight className="size-4 text-muted-foreground" aria-hidden="true" />
        <figure className="space-y-1">
          <TakeMedia
            assetId={shot.selected_take_id ? shot.last_frame_asset_id : null}
            label={t("frames.lastOf", { label })}
            maxBytes={FRAME_PREVIEW_MAX_BYTES}
            variant="frame"
            emptyText={shot.selected_take_id ? t("frames.noLast") : t("noSelectedTake")}
          />
          <figcaption className="text-xs text-muted-foreground">{t("frames.last")}</figcaption>
        </figure>
      </div>
      <dl className="space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <dt className="text-muted-foreground">{t("continuity.firstFrameFrom")}</dt>
          <dd>
            {predecessor ? (
              <button
                type="button"
                onClick={() => onSelectShot(predecessor.id)}
                className="font-medium hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                {shotLabel(predecessor)}
              </button>
            ) : (
              t("continuity.notChained")
            )}
          </dd>
        </div>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <dt className="text-muted-foreground">{t("continuity.lastFrameInto")}</dt>
          <dd>
            {successors.length > 0
              ? successors.map((successor) => (
                  <button
                    key={successor.id}
                    type="button"
                    onClick={() => onSelectShot(successor.id)}
                    className="mr-3 font-medium hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  >
                    {shotLabel(successor)}
                  </button>
                ))
              : t("continuity.noFollowing")}
          </dd>
        </div>
      </dl>
    </div>
  );
}

/**
 * The cut into this shot: how the previous shot ends (its picked take's last frame, else its
 * first frame) beside how this one opens, with the two action lines, and what the first-frame
 * check said about continuity with the previous shot. Nothing is run from here.
 */
function CutCheck({ shot, previous }: { shot: ProjectShot; previous: ProjectShot }) {
  const { t } = useTranslation("shot-board");
  const previousEnd = previous.selected_take_id ? previous.last_frame_asset_id : null;
  const previousStill = previousEnd ?? previous.first_frame_asset_id;
  const chained = shot.continuity_mode === "frame_chain";
  const qc = shot.first_frame_qc;
  const checked = qc && qc.state === "done" && qc.current && !qc.outdated;
  const verdict: { tone: string; icon: typeof CheckCircle2; text: string } = chained
    ? { tone: "text-success", icon: CheckCircle2, text: t("continuity.cut.chained") }
    : !checked || qc.continuity_ok == null
      ? { tone: "text-muted-foreground", icon: Eye, text: t("continuity.cut.unchecked") }
      : qc.continuity_ok
        ? { tone: "text-success", icon: CheckCircle2, text: t("continuity.cut.ok") }
        : { tone: "text-warning", icon: AlertTriangle, text: t("continuity.cut.off") };
  const Icon = verdict.icon;
  return (
    <section
      aria-label={t("continuity.cut.title", { shot: shotLabel(previous) })}
      data-testid="cut-check"
      className="space-y-2.5 rounded-xl bg-secondary p-3"
    >
      <p className="text-xs font-medium text-muted-foreground">
        {t("continuity.cut.title", { shot: shotLabel(previous) })}
      </p>
      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-start gap-2">
        <figure className="min-w-0 space-y-1">
          <TakeMedia
            assetId={previousStill}
            label={t("continuity.cut.previousEnd", { shot: shotLabel(previous) })}
            maxBytes={FRAME_PREVIEW_MAX_BYTES}
            variant="frame"
            emptyText={t("frames.noLast")}
          />
          <figcaption className="text-xs text-muted-foreground">
            {previousEnd ? t("frames.last") : t("continuity.cut.previousFirst")}
            {previous.action_end.trim() && (
              <span className="mt-0.5 line-clamp-2 block text-foreground/80">
                {previous.action_end.trim()}
              </span>
            )}
          </figcaption>
        </figure>
        <ArrowRight className="mt-6 size-4 text-muted-foreground" aria-hidden="true" />
        <figure className="min-w-0 space-y-1">
          <TakeMedia
            assetId={shot.first_frame_asset_id}
            label={t("continuity.cut.thisFirst", { shot: shotLabel(shot) })}
            maxBytes={FRAME_PREVIEW_MAX_BYTES}
            variant="frame"
            emptyText={t("frames.noFirst")}
          />
          <figcaption className="text-xs text-muted-foreground">
            {t("frames.first")}
            {(shot.action_start.trim() || shot.action.trim()) && (
              <span className="mt-0.5 line-clamp-2 block text-foreground/80">
                {shot.action_start.trim() || shot.action.trim()}
              </span>
            )}
          </figcaption>
        </figure>
      </div>
      <p className={`flex items-start gap-1.5 text-xs ${verdict.tone}`}>
        <Icon className="mt-px size-3.5 shrink-0" aria-hidden="true" />
        {verdict.text}
      </p>
      {!chained && checked && qc.continuity_ok === false && (qc.issues ?? []).length > 0 && (
        <ul className="ml-5 list-disc space-y-0.5 text-xs text-warning">
          {(qc.issues ?? []).slice(0, 3).map((issue) => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
