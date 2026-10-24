import { ChevronDown, Clapperboard, Film, ImageOff, Link2 } from "lucide-react";
import { useId, useRef, useState, type KeyboardEvent } from "react";
import { StateBadge } from "@/features/shot-board/components/shot-badges";
import { TakeMedia } from "@/features/shot-board/components/take-media";
import { useMediaAspect } from "@/lib/media/aspect";
import {
  groupShotsByScene,
  shotApprovalLabel,
  shotGenerationLabel,
  shotLabel,
  type ProjectShot,
} from "@/features/shot-board/state";
import { FRAME_PREVIEW_MAX_BYTES } from "@/features/shot-board/takes";
import {
  SHOT_FILTER_LABELS,
  filterSceneGroups,
  formatSeconds,
  isShotBlocked,
  shotLintSummary,
  type ShotFilter,
} from "@/features/shot-board/workspace";
import { cn } from "@/lib/utils";

interface ShotRailProps {
  shots: readonly ProjectShot[];
  /** Shot shown in the main panel. */
  selectedShotId: string | undefined;
  filter: ShotFilter;
  onSelect: (shotId: string) => void;
}

const NAV_ITEM_SELECTOR = "[data-shot-nav]";

/**
 * Scene → shot navigator. Each shot is a button (`aria-current` marks the open one); Arrow
 * Up/Down, Home and End move focus through the list and Enter/Space opens the focused shot.
 * Below `lg` the list collapses behind a toggle so the selected shot stays on screen.
 */
export function ShotRail({ shots, selectedShotId, filter, onSelect }: ShotRailProps) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);

  const groups = filterSceneGroups(shots, filter);
  const sceneTotals = new Map(
    groupShotsByScene(shots).map((group) => [
      group.sceneId,
      {
        count: group.shots.length,
        seconds: group.shots.reduce(
          (sum, shot) => sum + (Number.isFinite(shot.duration_seconds) ? shot.duration_seconds : 0),
          0,
        ),
      },
    ]),
  );
  const selectedShot = shots.find((shot) => shot.id === selectedShotId);
  const selectedHidden =
    selectedShot !== undefined &&
    !groups.some((group) => group.shots.some((shot) => shot.id === selectedShot.id));

  const moveFocus = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const items = [...(listRef.current?.querySelectorAll<HTMLElement>(NAV_ITEM_SELECTOR) ?? [])];
    if (items.length === 0) return;
    const current = items.indexOf(document.activeElement as HTMLElement);
    if (current < 0 && (event.key === "ArrowDown" || event.key === "ArrowUp")) return;
    event.preventDefault();
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? items.length - 1
          : event.key === "ArrowDown"
            ? Math.min(current + 1, items.length - 1)
            : Math.max(current - 1, 0);
    items[next]?.focus();
  };

  return (
    <nav
      aria-label="Shot navigator"
      data-testid="shot-rail"
      className="glass rounded-2xl lg:sticky lg:top-24 lg:flex lg:max-h-[calc(100vh-7rem)] lg:flex-col"
      data-layout="filmstrip"
    >
      <div className="flex items-center justify-between gap-2 px-3 pt-3 pb-1">
        <h3 className="flex items-center gap-1.5 font-mono text-xs tracking-wider text-muted-foreground uppercase">
          <Clapperboard className="size-3.5" aria-hidden="true" />
          Shots
          <span className="tabular-nums">{shots.length}</span>
        </h3>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen((current) => !current)}
          className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs font-medium text-foreground hover:bg-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:hidden"
        >
          {open ? "Hide shot list" : "Show shot list"}
          <ChevronDown
            className={cn("size-3.5 transition-transform", open && "rotate-180")}
            aria-hidden="true"
          />
        </button>
      </div>

      <div
        id={listId}
        className={cn(
          "space-y-3 p-2 lg:block lg:min-h-0 lg:flex-1 lg:overflow-y-auto [scrollbar-width:thin]",
          open ? "block" : "hidden",
        )}
      >
        {selectedHidden && selectedShot && (
          <p role="note" className="text-xs text-muted-foreground">
            {shotLabel(selectedShot)} is open but hidden by the &quot;{SHOT_FILTER_LABELS[filter]}
            &quot; filter.
          </p>
        )}

        {groups.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
            No shots match the &quot;{SHOT_FILTER_LABELS[filter]}&quot; filter.
          </p>
        ) : (
          <div ref={listRef} onKeyDown={moveFocus} className="space-y-4">
            {groups.map((group) => {
              const totals = sceneTotals.get(group.sceneId);
              return (
                <section
                  key={group.sceneId}
                  aria-label={`Scene ${group.sceneId}`}
                  data-testid={`shot-scene-${group.sceneId}`}
                  className="space-y-1.5"
                >
                  <h4 className="px-1 font-mono text-xs text-muted-foreground">
                    <span className="block truncate" title={`Scene ${group.sceneId}`}>
                      Scene {group.sceneId}
                    </span>
                    {totals && (
                      <span className="block">
                        {totals.count} {totals.count === 1 ? "shot" : "shots"} ·{" "}
                        {formatSeconds(totals.seconds)}
                      </span>
                    )}
                  </h4>
                  <ul className="grid gap-2">
                    {group.shots.map((shot) => (
                      <li key={shot.id}>
                        <ShotRailItem
                          shot={shot}
                          selected={shot.id === selectedShotId}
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
  shot,
  selected,
  onSelect,
}: {
  shot: ProjectShot;
  selected: boolean;
  onSelect: () => void;
}) {
  const statusId = useId();
  const label = shotLabel(shot);
  const lint = shotLintSummary(shot);
  const blocked = isShotBlocked(shot);
  const hasSelectedFrame = Boolean(shot.selected_take_id && shot.last_frame_asset_id);
  const aspect = useMediaAspect();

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
      aria-current={selected ? "true" : undefined}
      aria-label={label}
      aria-describedby={statusId}
      onClick={onSelect}
      title={label}
      className={cn(
        "group flex w-full flex-col items-center gap-1 rounded-xl p-1.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
        selected ? "bg-accent" : "hover:bg-accent/60",
      )}
    >
      <span
        className={cn(
          "relative block overflow-hidden rounded-lg border-2 bg-media-well",
          aspect.portrait ? "w-16" : "w-full",
          selected ? "border-primary" : "border-transparent",
          !shot.selected_take_id && "border-dashed border-border bg-transparent",
          blocked && "border-destructive",
        )}
        style={{ aspectRatio: aspect.ratio }}
      >
        {hasSelectedFrame && (
          <TakeMedia
            assetId={shot.last_frame_asset_id}
            label={`${label} selected take last frame`}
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
      </span>
      <span className="line-clamp-2 w-full text-xs text-muted-foreground group-aria-[current=true]:text-foreground">
        {shot.title.trim() || label}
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
            Frame chain
          </StateBadge>
        )}
        {!shot.selected_take_id && <span data-testid="shot-take-status">No selected take</span>}
      </span>
    </button>
  );
}
