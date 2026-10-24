import { CheckCircle2, Eye, EyeOff, Flag, FlagOff, LoaderCircle, Star } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { StateBadge } from "@/features/shot-board/components/shot-badges";
import { TakeMedia } from "@/features/shot-board/components/take-media";
import {
  FRAME_PREVIEW_MAX_BYTES,
  parseTakeCreatedAt,
  takeLabel,
  type ShotTake,
} from "@/features/shot-board/takes";
import { useMediaAspect } from "@/lib/media/aspect";
import { cn } from "@/lib/utils";

interface TakeStripProps {
  takes: readonly ShotTake[];
  /** True while a continuity form is open: the focused take stays put until it closes. */
  locked?: boolean;
  focusedTakeId: string | null;
  /** Take IDs chosen for A/B compare (at most two, in A/B order). */
  compareIds: readonly string[];
  onFocus: (takeId: string) => void;
  onToggleCompare: (takeId: string) => void;
}

/** Every take of the shot under the viewer; the focused one is shown large above it. */
export function TakeStrip({
  locked = false,
  takes,
  focusedTakeId,
  compareIds,
  onFocus,
  onToggleCompare,
}: TakeStripProps) {
  const aspect = useMediaAspect();
  return (
    <ul className="flex gap-3 overflow-x-auto pb-1" aria-label="Takes">
      {takes.map((take) => {
        const label = takeLabel(take);
        const focused = take.id === focusedTakeId;
        const compareIndex = compareIds.indexOf(take.id);
        const inCompare = compareIndex >= 0;
        return (
          <li
            key={take.id}
            data-testid={`take-${take.id}`}
            className="flex shrink-0 flex-col gap-1.5"
          >
            <button
              type="button"
              onClick={() => onFocus(take.id)}
              disabled={locked && !focused}
              title={locked && !focused ? "Close the continuity form first" : undefined}
              aria-pressed={focused}
              aria-label={`Show ${label}`}
              aria-describedby={`${take.id}-state`}
              className={cn(
                "relative block overflow-hidden rounded-xl border-2 bg-media-well transition-transform hover:-translate-y-0.5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-40 disabled:hover:translate-y-0",
                aspect.portrait ? "w-16" : "w-28",
                focused ? "border-primary" : "border-white/10",
              )}
              style={{ aspectRatio: aspect.ratio }}
            >
              <TakeMedia
                assetId={take.last_frame_asset_id}
                label={`${label} last frame`}
                maxBytes={FRAME_PREVIEW_MAX_BYTES}
                variant="cover"
              />
              <span
                aria-hidden="true"
                className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent px-1.5 pt-4 pb-1 text-left font-mono text-xs font-semibold text-white"
              >
                T{take.take_number}
              </span>
              {take.is_selected && (
                <Star
                  className="absolute top-1 right-1 size-3.5 fill-white text-white"
                  aria-hidden="true"
                />
              )}
              {take.continuity_flagged && (
                <Flag className="absolute top-1 left-1 size-3.5 text-warning" aria-hidden="true" />
              )}
            </button>
            <span id={`${take.id}-state`} className="sr-only">
              {[take.is_selected && "Selected", take.continuity_flagged && "Continuity flagged"]
                .filter(Boolean)
                .join(", ")}
            </span>
            <label className="inline-flex items-center gap-1 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={inCompare}
                disabled={!inCompare && compareIds.length >= 2}
                onChange={() => onToggleCompare(take.id)}
                className="size-3.5 accent-primary"
                aria-label={`Compare ${label}`}
              />
              {inCompare ? (compareIndex === 0 ? "A" : "B") : "A/B"}
            </label>
          </li>
        );
      })}
    </ul>
  );
}

interface TakeDetailProps {
  take: ShotTake;
  previewOpen: boolean;
  busy: boolean;
  actionsEnabled: boolean;
  onTogglePreview: () => void;
  onSelect: () => void;
  onFlag: () => void;
  onClearFlag: () => void;
  /** The continuity flag form, when open for this take. */
  children?: ReactNode;
}

/** Facts and actions of the focused take: frames, provenance, play, select and continuity. */
export function TakeDetail({
  take,
  previewOpen,
  busy,
  actionsEnabled,
  onTogglePreview,
  onSelect,
  onFlag,
  onClearFlag,
  children,
}: TakeDetailProps) {
  const label = takeLabel(take);
  const createdAt = parseTakeCreatedAt(take.created_at);
  return (
    <div data-testid={`take-detail-${take.id}`} className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h5 className="font-semibold">{label}</h5>
        {take.is_selected && (
          <StateBadge
            tone="border border-success/30 bg-success/10 text-success"
            testId="take-selected-badge"
          >
            <CheckCircle2 className="size-3.5" aria-hidden="true" />
            Selected
          </StateBadge>
        )}
        {take.continuity_flagged && (
          <StateBadge
            tone="border border-warning/30 bg-warning/10 text-warning"
            testId="take-continuity-badge"
          >
            <Flag className="size-3.5" aria-hidden="true" />
            Continuity flagged
          </StateBadge>
        )}
      </div>

      <div className="flex flex-col gap-4 md:flex-row">
        <div className="flex shrink-0 gap-2">
          <figure className="space-y-1">
            <TakeMedia
              assetId={take.first_frame_asset_id}
              label={`${label} first frame`}
              maxBytes={FRAME_PREVIEW_MAX_BYTES}
              variant="frame"
              emptyText="No first frame"
            />
            <figcaption className="text-xs text-muted-foreground">First frame</figcaption>
          </figure>
          <figure className="space-y-1">
            <TakeMedia
              assetId={take.last_frame_asset_id}
              label={`${label} last frame`}
              maxBytes={FRAME_PREVIEW_MAX_BYTES}
              variant="frame"
              emptyText="No last frame"
            />
            <figcaption className="text-xs text-muted-foreground">Last frame</figcaption>
          </figure>
        </div>
        <dl className="grid min-w-0 flex-1 gap-2 text-sm sm:grid-cols-2">
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">Created</dt>
            <dd className="break-words">
              {createdAt ? (
                <time dateTime={createdAt.toISOString()} data-testid="take-created-at">
                  {createdAt.toLocaleString()}
                </time>
              ) : (
                <span data-testid="take-created-at">
                  {take.created_at?.trim() || "Not recorded"}
                </span>
              )}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">Model</dt>
            <dd className="font-medium break-all">{take.model_id}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">Generated by task</dt>
            <dd className="font-mono text-xs break-all">{take.task_id}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">Account used</dt>
            <dd className="break-all">{take.account_used ?? "Not recorded"}</dd>
          </div>
          {take.continuity_flagged && (
            <div className="min-w-0 sm:col-span-2">
              <dt className="text-xs text-muted-foreground">Director notes</dt>
              <dd className="break-words whitespace-pre-wrap" data-testid="take-notes">
                {take.director_notes || "None"}
              </dd>
            </div>
          )}
        </dl>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={onTogglePreview}
          aria-expanded={previewOpen}
        >
          {previewOpen ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
          {previewOpen ? "Hide" : "Preview"}
          <span className="sr-only"> {label}</span>
        </Button>
        <Button
          type="button"
          size="sm"
          onClick={onSelect}
          disabled={take.is_selected || !actionsEnabled}
          aria-label={take.is_selected ? `${label} is selected` : `Select ${label}`}
        >
          {busy ? (
            <LoaderCircle className="animate-spin" aria-hidden="true" />
          ) : (
            <CheckCircle2 aria-hidden="true" />
          )}
          {take.is_selected ? "Selected" : "Select take"}
        </Button>
        {take.continuity_flagged && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onClearFlag}
            disabled={!actionsEnabled}
            aria-label={`Clear continuity flag on ${label}`}
          >
            <FlagOff aria-hidden="true" />
            Clear flag
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-flag-take={take.id}
          onClick={onFlag}
          disabled={!actionsEnabled}
          aria-label={`Flag continuity on ${label}`}
        >
          <Flag aria-hidden="true" />
          {take.continuity_flagged ? "Edit flag" : "Flag continuity"}
        </Button>
      </div>
      {children}
    </div>
  );
}
