import { ChevronDown, Clapperboard, Film, ImageOff, Link2, Pencil } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { StateBadge } from "@/features/shot-board/components/shot-badges";
import { FramePendingOverlay } from "@/features/shot-board/components/frame-pending-overlay";
import { TakeMedia } from "@/features/shot-board/components/take-media";
import type { FramePending } from "@/features/shot-board/first-frame-activity";
import { useMediaAspect } from "@/lib/media/aspect";
import {
  groupShotsByScene,
  shotApprovalLabel,
  shotGenerationLabel,
  shotLabel,
  type ProjectShot,
} from "@/features/shot-board/state";
import {
  composerDraftKey,
  isComposerDraftDirty,
  useComposerDraftStore,
} from "@/features/shot-board/composer-draft-store";
import { FRAME_PREVIEW_MAX_BYTES } from "@/features/shot-board/takes";
import {
  filterSceneGroups,
  formatSeconds,
  isShotBlocked,
  shotFilterLabel,
  shotLintSummary,
  type ShotFilter,
} from "@/features/shot-board/workspace";
import { cn } from "@/lib/utils";

interface ShotRailProps {
  /** Scopes the unsaved-draft marker to this project's composer drafts. */
  projectId: string;
  shots: readonly ProjectShot[];
  /** Shot shown in the main panel. */
  selectedShotId: string | undefined;
  filter: ShotFilter;
  onSelect: (shotId: string) => void;
  /** Shots whose first frame is being rendered or waits in a batch. */
  pendingFrames?: ReadonlyMap<string, FramePending>;
}

const NAV_ITEM_SELECTOR = "[data-shot-nav]";
const PAGE_STEP = 5;
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Scene → shot navigator. Each shot is a button (`aria-current` marks the open one) in a roving
 * tab order: the open shot is the single tab stop (the first visible shot when it is filtered
 * out), so Tab crosses the rail in one step. Arrow Up/Down, Home/End and Page Up/Down move focus
 * through the list and Enter/Space opens the focused shot. The open shot is scrolled into view
 * when it changes. A "skip to workspace" link jumps past the list. Below `lg` the list collapses
 * behind a toggle so the selected shot stays on screen.
 *
 * Size trade-off: every shot renders one button with a thumbnail wrapper (about 15 DOM nodes);
 * off-screen items use `content-visibility: auto` and thumbnails fetch only near the viewport
 * (4 at a time), so a 100-shot project costs roughly 1.5k nodes. Real virtualization is worth
 * adding past about 300 shots.
 */
export function ShotRail({
  projectId,
  shots,
  selectedShotId,
  filter,
  onSelect,
  pendingFrames,
}: ShotRailProps) {
  const { t } = useTranslation("shot-board");
  const listId = useId();
  const [open, setOpen] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  const navRef = useRef<HTMLElement | null>(null);

  const { portrait } = useMediaAspect();
  const groups = useMemo(() => filterSceneGroups(shots, filter), [shots, filter]);
  const { sceneTotals, sceneNumbers } = useMemo(() => {
    const all = groupShotsByScene(shots);
    return {
      sceneTotals: new Map(
        all.map((group) => [
          group.sceneId,
          {
            count: group.shots.length,
            seconds: group.shots.reduce(
              (sum, shot) =>
                sum + (Number.isFinite(shot.duration_seconds) ? shot.duration_seconds : 0),
              0,
            ),
          },
        ]),
      ),
      sceneNumbers: new Map(all.map((group, index) => [group.sceneId, index + 1])),
    };
  }, [shots]);
  const selectedShot = shots.find((shot) => shot.id === selectedShotId);
  const selectedHidden =
    selectedShot !== undefined &&
    !groups.some((group) => group.shots.some((shot) => shot.id === selectedShot.id));
  // Roving tab stop: the open shot, or the first visible one when it is filtered out.
  const tabStopId = selectedHidden || !selectedShot ? groups[0]?.shots[0]?.id : selectedShot.id;

  useEffect(() => {
    if (!selectedShotId) return;
    const item = listRef.current?.querySelector<HTMLElement>(
      `${NAV_ITEM_SELECTOR}[aria-current="true"]`,
    );
    if (item && typeof item.scrollIntoView === "function") {
      item.scrollIntoView({
        block: "nearest",
        behavior: prefersReducedMotion() ? "auto" : "smooth",
      });
    }
  }, [selectedShotId]);

  const skipToWorkspace = () => {
    const nav = navRef.current;
    const scope = nav?.closest("main") ?? document;
    const target = [...scope.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].find(
      (element) => !nav?.contains(element),
    );
    target?.focus();
  };

  const moveFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End", "PageDown", "PageUp"].includes(event.key)) return;
    const items = [...(listRef.current?.querySelectorAll<HTMLElement>(NAV_ITEM_SELECTOR) ?? [])];
    if (items.length === 0) return;
    const current = items.indexOf(document.activeElement as HTMLElement);
    if (current < 0 && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? items.length - 1
          : event.key === "ArrowDown"
            ? Math.min(current + 1, items.length - 1)
            : event.key === "PageDown"
              ? Math.min(current + PAGE_STEP, items.length - 1)
              : event.key === "PageUp"
                ? Math.max(current - PAGE_STEP, 0)
                : Math.max(current - 1, 0);
    items[next]?.focus();
  };

  return (
    <nav
      ref={navRef}
      aria-label={t("rail.navigator")}
      data-testid="shot-rail"
      className="glass rounded-3xl lg:flex lg:h-full lg:min-h-0 lg:flex-col"
      data-layout="filmstrip"
    >
      <button
        type="button"
        onClick={skipToWorkspace}
        className="focus-ring sr-only rounded-md bg-background px-2 py-1 text-xs font-medium text-foreground focus-visible:not-sr-only focus-visible:m-2"
      >
        {t("rail.skipToWorkspace")}
      </button>
      <div className="flex items-center justify-between gap-2 px-3 pt-3 pb-1">
        <h3 className="sr-only">
          {t("rail.heading")} {shots.length}
        </h3>
        <Clapperboard className="size-3.5 text-muted-foreground lg:hidden" aria-hidden="true" />
        <button
          type="button"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen((current) => !current)}
          className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs font-medium text-foreground hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:hidden"
        >
          {open ? t("rail.hideList") : t("rail.showList")}
          <ChevronDown
            className={cn("size-3.5 transition-transform", open && "rotate-180")}
            aria-hidden="true"
          />
        </button>
      </div>

      <div
        id={listId}
        className={cn(
          "space-y-3 px-2 pb-2 lg:block lg:min-h-0 lg:flex-1 lg:overflow-y-auto [scrollbar-width:none]",
          open ? "block" : "hidden",
        )}
      >
        {selectedHidden && selectedShot && (
          <p role="note" className="text-xs text-muted-foreground">
            {t("rail.hiddenByFilter", {
              shot: shotLabel(selectedShot),
              filter: shotFilterLabel(filter),
            })}
          </p>
        )}

        {groups.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
            {t("rail.noMatch", { filter: shotFilterLabel(filter) })}
          </p>
        ) : (
          <div ref={listRef} onKeyDown={moveFocus} className="space-y-4">
            {groups.map((group) => {
              const totals = sceneTotals.get(group.sceneId);
              return (
                <section
                  key={group.sceneId}
                  aria-label={t("rail.sceneNumber", {
                    number: sceneNumbers.get(group.sceneId) ?? 1,
                  })}
                  data-testid={`shot-scene-${group.sceneId}`}
                  className="space-y-1.5"
                >
                  <h4
                    className="px-1.5 font-mono text-xs tracking-wider text-muted-foreground uppercase"
                    title={
                      totals
                        ? `${t("shotCount", { count: totals.count })} · ${formatSeconds(totals.seconds)}`
                        : undefined
                    }
                  >
                    {t("rail.sceneNumber", { number: sceneNumbers.get(group.sceneId) ?? 1 })}
                  </h4>
                  <ul className="grid gap-2">
                    {group.shots.map((shot) => (
                      <li
                        key={shot.id}
                        // Paint containment clips at the padding box, so pad for the selection
                        // ring and cancel the padding with a negative margin.
                        className={cn(
                          "cv-auto -mx-1.5 -my-1.5 px-1.5 py-1.5",
                          portrait ? "[--cv-h:9.5rem]" : "[--cv-h:5rem]",
                        )}
                      >
                        <ShotRailItem
                          projectId={projectId}
                          shot={shot}
                          selected={shot.id === selectedShotId}
                          tabbable={shot.id === tabStopId}
                          pending={pendingFrames?.get(shot.id)}
                          onSelect={() => {
                            onSelect(shot.id);
                            setOpen(false);
                          }}
                        />
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
        )}
      </div>
    </nav>
  );
}

function ShotRailItem({
  projectId,
  shot,
  selected,
  tabbable,
  onSelect,
  pending,
}: {
  projectId: string;
  shot: ProjectShot;
  selected: boolean;
  tabbable: boolean;
  onSelect: () => void;
  pending?: FramePending;
}) {
  const { t } = useTranslation("shot-board");
  const statusId = useId();
  const label = shotLabel(shot);
  const lint = shotLintSummary(shot);
  const blocked = isShotBlocked(shot);
  const takeFrame = shot.selected_take_id ? shot.last_frame_asset_id : null;
  // Before any take, the generated first frame stands in as the thumbnail.
  const poster = takeFrame ?? shot.first_frame_asset_id;
  const hasSelectedFrame = Boolean(poster);
  const aspect = useMediaAspect();
  // A boolean selector: this item re-renders only when its own draft flips between dirty and
  // clean, not on every keystroke in the composer of another shot (or of this one).
  const hasUnsavedDraft = useComposerDraftStore((state) =>
    isComposerDraftDirty(state.drafts[composerDraftKey(projectId, shot.id)], shot.action),
  );

  const statusDot =
    blocked || shot.generation_state === "failed"
      ? "bg-destructive"
      : shot.generation_state === "running" || shot.generation_state === "queued"
        ? "bg-info"
        : shot.selected_take_id
          ? "bg-success"
          : lint.level !== "clear"
            ? "bg-warning"
            : "bg-muted-foreground";

  return (
    <button
      type="button"
      data-shot-nav=""
      data-testid={`shot-card-${shot.id}`}
      tabIndex={tabbable ? 0 : -1}
      aria-current={selected ? "true" : undefined}
      aria-label={label}
      aria-describedby={statusId}
      onClick={onSelect}
      title={label}
      className={cn(
        "group flex w-full justify-center rounded-xl p-0.5 transition-transform hover:scale-[1.03] focus-ring",
      )}
    >
      <span
        className={cn(
          "relative block overflow-hidden rounded-lg border-2 bg-media-well",
          aspect.portrait ? "w-[4.75rem]" : "w-full",
          // A blocked shot keeps its red border; the selection ring is a shadow, so a selected
          // blocked shot still reads as selected.
          blocked ? "border-destructive" : selected ? "border-primary" : "border-transparent",
          selected && "shot-selected",
          !shot.selected_take_id &&
            "bg-[repeating-linear-gradient(135deg,transparent_0_8px,var(--border)_8px_9px)]",
        )}
        style={{ aspectRatio: aspect.ratio }}
      >
        {hasSelectedFrame && (
          <TakeMedia
            assetId={poster}
            label={takeFrame ? t("rail.selectedFrame", { label }) : t("rail.firstFrame", { label })}
            maxBytes={FRAME_PREVIEW_MAX_BYTES}
            variant="cover"
          />
        )}
        {!hasSelectedFrame && (
          <span className="absolute inset-0 flex items-center justify-center text-muted-foreground">
            {shot.selected_take_id ? (
              <Film className="size-4" aria-hidden="true" />
            ) : (
              <ImageOff className="size-4" aria-hidden="true" />
            )}
          </span>
        )}
        {pending && <FramePendingOverlay state={pending} compact />}
        <span className="absolute top-1 left-1 rounded bg-black/55 px-1 font-mono text-xs font-semibold text-white">
          {shot.sequence_index}
        </span>
        <span
          aria-hidden="true"
          className={cn(
            "absolute top-1.5 right-1.5 size-2 rounded-full ring-2 ring-black/40",
            statusDot,
          )}
        />
        {hasUnsavedDraft && (
          <span
            aria-hidden="true"
            data-testid="shot-draft-marker"
            className="absolute right-1 bottom-1 grid size-4 place-items-center rounded-full bg-warning text-black ring-2 ring-black/40"
          >
            <Pencil className="size-2.5" />
          </span>
        )}
      </span>
      {/* Full status for assistive technology; the dot carries it visually. */}
      <span id={statusId} className="sr-only">
        <StateBadge size="sm" tone="" testId="shot-generation-state">
          {shotGenerationLabel(shot.generation_state)}
        </StateBadge>
        <StateBadge size="sm" tone="" testId="shot-approval-state">
          {shotApprovalLabel(shot.approval_state)}
        </StateBadge>
        {lint.level !== "clear" && (
          <StateBadge size="sm" tone="" testId="shot-lint-status">
            {lint.label}
          </StateBadge>
        )}
        {shot.continuity_mode === "frame_chain" && (
          <StateBadge size="sm" tone="" testId="shot-continuity">
            <Link2 className="size-3" aria-hidden="true" />
            {t("frameChain")}
          </StateBadge>
        )}
        {hasUnsavedDraft && <span data-testid="shot-draft-status">{t("rail.unsavedDraft")}</span>}
        {!shot.selected_take_id && (
          <span data-testid="shot-take-status">{t("noSelectedTake")}</span>
        )}
      </span>
    </button>
  );
}
