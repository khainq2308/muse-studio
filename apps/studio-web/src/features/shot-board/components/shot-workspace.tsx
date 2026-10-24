import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Link2,
  Pencil,
  Sparkles,
  TriangleAlert,
} from "lucide-react";
import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { StateBadge } from "@/features/shot-board/components/shot-badges";
import { ShotDetails, ShotPromptLint } from "@/features/shot-board/components/shot-details";
import { TakeMedia } from "@/features/shot-board/components/take-media";
import { SHOT_BOARD_TABS, type ShotBoardTab } from "@/features/shot-board/search";
import {
  shotApprovalLabel,
  shotApprovalTone,
  shotContinuityLabel,
  shotGenerationLabel,
  shotGenerationTone,
  shotLabel,
  type ProjectShot,
} from "@/features/shot-board/state";
import {
  FRAME_PREVIEW_MAX_BYTES,
  PREDECESSOR_ORDER_WARNING,
  isPredecessorOutOfOrder,
} from "@/features/shot-board/takes";
import { formatSeconds, shotLintSummary } from "@/features/shot-board/workspace";
import { cn } from "@/lib/utils";

const TAB_LABELS: Record<ShotBoardTab, string> = {
  prompt: "Prompt & lint",
  details: "Details",
  continuity: "Continuity",
};

interface ShotWorkspaceProps {
  shot: ProjectShot;
  /** All shots of the project, to name linked shots. */
  shots: readonly ProjectShot[];
  /** Neighbours in navigator order, for previous/next navigation. */
  previousInOrder: ProjectShot | undefined;
  nextInOrder: ProjectShot | undefined;
  onSelectShot: (shotId: string) => void;
  tab: ShotBoardTab;
  onTabChange: (tab: ShotBoardTab) => void;
  canGenerate: boolean;
  generateDisabledReason: string | null;
  /** Opens the generation setup; offered next to a setup-related disabled reason. */
  onSetUpGeneration?: () => void;
  onGenerate: () => void;
  /** Provider and model the next take uses, shown on the composer. */
  generationSummary: string | null;
  isEditing: boolean;
  onEdit: () => void;
  /** The shot editor, shown in the Details tab while editing. */
  editPanel?: ReactNode;
  /** Generate confirmation, queueing status and enqueue result, above the composer. */
  actions: ReactNode;
  /**
   * The take stage (viewer, take strip, focused take). It places the composer, which it receives,
   * right under the take strip.
   */
  stage: (composer: ReactNode) => ReactNode;
  /** The latest generation task of the shot, at the foot of the inspector. */
  latestTask?: ReactNode;
  /** Move focus to the shot heading on mount (after Prev/Next or a chain link replaced it). */
  focusOnMount?: boolean;
}

/**
 * The selected shot as a studio: its takes large in the centre with the generate composer
 * under them, and an inspector for the compiled prompt, the shot's details and its continuity.
 */
export function ShotWorkspace({
  shot,
  shots,
  previousInOrder,
  nextInOrder,
  onSelectShot,
  tab,
  onTabChange,
  canGenerate,
  generateDisabledReason,
  onSetUpGeneration,
  onGenerate,
  generationSummary,
  isEditing,
  onEdit,
  editPanel,
  actions,
  stage,
  latestTask,
  focusOnMount = false,
}: ShotWorkspaceProps) {
  const idPrefix = useId();
  const tabRefs = useRef<Partial<Record<ShotBoardTab, HTMLButtonElement | null>>>({});
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  // Mount-only: the workspace is keyed by shot, so this runs once per opened shot.
  useEffect(() => {
    if (focusOnMount) headingRef.current?.focus();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const label = shotLabel(shot);
  const lint = shotLintSummary(shot);
  const predecessor = shot.previous_shot_id
    ? shots.find((candidate) => candidate.id === shot.previous_shot_id)
    : undefined;
  const successors = shots.filter((candidate) => candidate.previous_shot_id === shot.id);
  const headingId = `${idPrefix}-heading`;
  const tabId = (value: ShotBoardTab) => `${idPrefix}-tab-${value}`;
  const panelId = `${idPrefix}-panel`;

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

  return (
    <section
      aria-labelledby={headingId}
      data-testid={`shot-workspace-${shot.id}`}
      className="grid min-w-0 gap-3 xl:grid-cols-[minmax(0,1fr)_22rem]"
    >
      <div className="flex min-w-0 flex-col gap-4">
        <header className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <p className="flex flex-wrap items-center gap-x-2 font-mono text-xs tracking-wider text-muted-foreground uppercase">
              <span className="break-all">Scene {shot.scene_id}</span>
              <span aria-hidden="true">·</span>
              <span>#{shot.sequence_index}</span>
              <span aria-hidden="true">·</span>
              <span>{formatSeconds(shot.duration_seconds)}</span>
            </p>
            <h3
              id={headingId}
              ref={headingRef}
              tabIndex={-1}
              className="text-2xl font-semibold tracking-tight break-words focus-visible:outline-none"
            >
              {label}
            </h3>
            <div className="flex flex-wrap gap-1.5 pt-1" data-testid="shot-status">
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
              {shot.continuity_mode === "frame_chain" && (
                <StateBadge
                  size="sm"
                  tone="border border-primary/30 bg-primary/10 text-primary"
                  testId="shot-continuity"
                >
                  <Link2 className="size-3" aria-hidden="true" />
                  Frame chain
                </StateBadge>
              )}
              <span className="sr-only" data-testid="shot-take-status">
                {shot.selected_take_id ? "Take selected" : "No selected take"}
              </span>
            </div>
          </div>
          <div className="flex gap-1">
            <Button
              type="button"
              size="icon"
              variant="ghost"
              disabled={!previousInOrder}
              onClick={() => previousInOrder && onSelectShot(previousInOrder.id)}
              aria-label={
                previousInOrder ? `Previous shot: ${shotLabel(previousInOrder)}` : "Previous shot"
              }
            >
              <ChevronLeft aria-hidden="true" />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              disabled={!nextInOrder}
              onClick={() => nextInOrder && onSelectShot(nextInOrder.id)}
              aria-label={nextInOrder ? `Next shot: ${shotLabel(nextInOrder)}` : "Next shot"}
            >
              <ChevronRight aria-hidden="true" />
            </Button>
          </div>
        </header>

        {isPredecessorOutOfOrder(shot, predecessor) && predecessor && (
          <p
            role="note"
            data-testid="shot-predecessor-warning"
            className="flex items-start gap-2 rounded-xl bg-warning/10 p-2.5 text-xs text-warning"
          >
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
            <span>
              {PREDECESSOR_ORDER_WARNING}: {shotLabel(predecessor)} is #{predecessor.sequence_index}
              ; this shot is #{shot.sequence_index}.
            </span>
          </p>
        )}

        {stage(
          <>
            {actions}
            <div className="glass space-y-2 rounded-2xl p-3 sm:p-4">
              <p
                className="line-clamp-2 text-sm text-muted-foreground"
                title={shot.prompt_final ?? ""}
              >
                {shot.prompt_final?.trim() || "No compiled prompt yet."}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                {onSetUpGeneration ? (
                  <button
                    type="button"
                    onClick={onSetUpGeneration}
                    className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border bg-secondary/60 px-3 text-xs hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  >
                    <Clapperboard className="size-3.5" aria-hidden="true" />
                    {generationSummary ?? "No provider chosen"}
                  </button>
                ) : null}
                <span className="rounded-full border border-border px-3 py-1 font-mono text-xs text-muted-foreground">
                  {formatSeconds(shot.duration_seconds)}
                </span>
                <span className="rounded-full border border-border px-3 py-1 text-xs text-muted-foreground">
                  {shotContinuityLabel(shot.continuity_mode)}
                </span>
                <Button
                  type="button"
                  size="lg"
                  className="ml-auto rounded-full"
                  onClick={onGenerate}
                  disabled={!canGenerate}
                  title={generateDisabledReason ?? undefined}
                  aria-haspopup="dialog"
                >
                  <Sparkles aria-hidden="true" />
                  Generate
                  <span className="sr-only"> {label}</span>
                </Button>
              </div>
              {generateDisabledReason && (
                <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                  {generateDisabledReason}
                  {onSetUpGeneration && (
                    <button
                      type="button"
                      onClick={onSetUpGeneration}
                      className="font-medium text-foreground underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    >
                      Set up generation
                    </button>
                  )}
                </p>
              )}
            </div>
          </>,
        )}
      </div>

      <aside className="glass flex min-w-0 flex-col gap-3 self-start rounded-2xl p-3 xl:sticky xl:top-24">
        <div
          role="tablist"
          aria-label={`${label} sections`}
          onKeyDown={onTabKeyDown}
          className="flex gap-1 rounded-xl border border-border bg-secondary/50 p-1"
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
                  "inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                  active
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {TAB_LABELS[value]}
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
          className="min-w-0 px-1"
        >
          {tab === "prompt" ? (
            <ShotPromptLint shot={shot} />
          ) : tab === "details" ? (
            <div className="space-y-4">
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={onEdit}
                disabled={isEditing}
                aria-label={`Edit ${label}`}
              >
                <Pencil aria-hidden="true" />
                Edit shot
              </Button>
              <ShotDetails shot={shot} shots={shots} />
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

        {latestTask}
      </aside>
    </section>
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
  const label = shotLabel(shot);
  return (
    <div className="space-y-4 text-sm">
      <p>
        <span className="text-muted-foreground">Continuity: </span>
        {shotContinuityLabel(shot.continuity_mode)}
      </p>
      <div className="grid grid-cols-[auto_auto_auto] items-center justify-start gap-3">
        <figure className="space-y-1">
          <TakeMedia
            assetId={shot.first_frame_asset_id}
            label={`${label} first frame`}
            maxBytes={FRAME_PREVIEW_MAX_BYTES}
            variant="frame"
            emptyText="No first frame"
          />
          <figcaption className="text-xs text-muted-foreground">First frame</figcaption>
        </figure>
        <ArrowRight className="size-4 text-muted-foreground" aria-hidden="true" />
        <figure className="space-y-1">
          <TakeMedia
            assetId={shot.selected_take_id ? shot.last_frame_asset_id : null}
            label={`${label} last frame`}
            maxBytes={FRAME_PREVIEW_MAX_BYTES}
            variant="frame"
            emptyText={shot.selected_take_id ? "No last frame" : "No selected take"}
          />
          <figcaption className="text-xs text-muted-foreground">Last frame</figcaption>
        </figure>
      </div>
      <dl className="space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <dt className="text-muted-foreground">First frame from</dt>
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
              "Not chained"
            )}
          </dd>
        </div>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <dt className="text-muted-foreground">Last frame continues into</dt>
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
              : "No following shot"}
          </dd>
        </div>
      </dl>
    </div>
  );
}
