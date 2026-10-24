import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type Modifier,
} from "@dnd-kit/core";
import {
  SortableContext,
  horizontalListSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { AlertTriangle, GripVertical } from "lucide-react";
import { useTranslation } from "react-i18next";
import { TakeMedia } from "@/components/shared/take-media";
import type { ClipLayout, DraftClip } from "@/features/timeline-editor/clip-draft";
import { transitionFor } from "@/features/timeline-editor/clip-draft";
import i18n from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** Clips only move along the track. */
const lockToHorizontalAxis: Modifier = ({ transform }) => ({ ...transform, y: 0 });

function formatSeconds(value: number): string {
  return `${Number(value.toFixed(2))}s`;
}

function clipLabel(clip: DraftClip | undefined, position: number): string {
  return clip
    ? i18n.t("timeline-editor:trackClip.label", {
        n: position,
        shot: clip.shotId ?? i18n.t("timeline-editor:clipInspector.custom"),
      })
    : i18n.t("timeline-editor:trackClip.labelNoShot", { n: position });
}

interface SortableVideoTrackProps {
  clips: readonly DraftClip[];
  layouts: readonly ClipLayout[];
  pixelsPerSecond: number;
  selectedKey: string | null;
  invalidKeys: ReadonlySet<string>;
  disabled?: boolean;
  onSelect: (key: string) => void;
  onMove: (from: number, to: number) => void;
  /** Still shown behind a clip (its shot's selected-take frame), when one is known. */
  frameFor?: (clip: DraftClip) => string | null;
  frameMaxBytes?: number;
}

/** The video track of the draft: clips placed by duration, reorderable with dnd-kit. */
export function SortableVideoTrack({
  clips,
  layouts,
  pixelsPerSecond,
  selectedKey,
  invalidKeys,
  disabled = false,
  onSelect,
  onMove,
  frameFor,
  frameMaxBytes = 20 * 1024 * 1024,
}: SortableVideoTrackProps) {
  const { t } = useTranslation("timeline-editor");
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const keys = clips.map((clip) => clip.key);
  const positionOf = (id: string | number) => keys.indexOf(String(id));
  const describe = (id: string | number) => {
    const index = positionOf(id);
    return clipLabel(clips[index], index + 1);
  };
  const announcements: Announcements = {
    onDragStart: ({ active }) => t("trackClip.pickedUp", { clip: describe(active.id) }),
    onDragOver: ({ active, over }) =>
      over
        ? t("trackClip.over", { clip: describe(active.id), n: positionOf(over.id) + 1 })
        : undefined,
    onDragEnd: ({ active, over }) =>
      over
        ? t("trackClip.droppedAt", { clip: describe(active.id), n: positionOf(over.id) + 1 })
        : t("trackClip.dropped", { clip: describe(active.id) }),
    onDragCancel: ({ active }) => t("trackClip.cancelled", { clip: describe(active.id) }),
  };

  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = positionOf(active.id);
    const to = positionOf(over.id);
    if (from >= 0 && to >= 0) onMove(from, to);
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[lockToHorizontalAxis]}
      accessibility={{
        announcements,
        screenReaderInstructions: {
          draggable: t("trackClip.instructions"),
        },
      }}
      onDragEnd={handleDragEnd}
    >
      <SortableContext items={keys} strategy={horizontalListSortingStrategy} disabled={disabled}>
        <div className="relative h-20" data-testid="timeline-video-track">
          {clips.map((clip, index) => (
            <SortableClip
              key={clip.key}
              clip={clip}
              index={index}
              layout={layouts[index]}
              pixelsPerSecond={pixelsPerSecond}
              isSelected={clip.key === selectedKey}
              isInvalid={invalidKeys.has(clip.key)}
              onSelect={onSelect}
              frameAssetId={frameFor?.(clip) ?? null}
              frameMaxBytes={frameMaxBytes}
            />
          ))}
        </div>
      </SortableContext>
    </DndContext>
  );
}

interface SortableClipProps {
  clip: DraftClip;
  index: number;
  layout: ClipLayout | undefined;
  pixelsPerSecond: number;
  isSelected: boolean;
  isInvalid: boolean;
  onSelect: (key: string) => void;
  frameAssetId: string | null;
  frameMaxBytes: number;
}

function SortableClip({
  clip,
  index,
  layout,
  pixelsPerSecond,
  isSelected,
  isInvalid,
  onSelect,
  frameAssetId,
  frameMaxBytes,
}: SortableClipProps) {
  const { t } = useTranslation("timeline-editor");
  const shotText = clip.shotId ?? t("clipInspector.custom");
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: clip.key });
  const start = layout?.startSeconds ?? 0;
  const effective = layout?.effectiveSeconds ?? 0;
  const transitionType = transitionFor(clip, index);

  return (
    <div
      ref={setNodeRef}
      data-testid="timeline-clip"
      data-clip-key={clip.key}
      className={cn("absolute inset-y-0", isDragging && "z-10 opacity-90")}
      style={{
        left: start * pixelsPerSecond,
        width: Math.max(24, effective * pixelsPerSecond - 4),
        transform: CSS.Translate.toString(transform),
        transition,
      }}
    >
      <button
        type="button"
        aria-pressed={isSelected}
        onClick={() => onSelect(clip.key)}
        className={cn(
          "relative h-full w-full overflow-hidden rounded-xl border-2 bg-media-well text-left text-white transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
          isInvalid
            ? "border-destructive"
            : isSelected
              ? "border-primary"
              : "border-white/10 hover:border-white/30",
        )}
      >
        {frameAssetId && (
          <TakeMedia
            assetId={frameAssetId}
            label={t("trackClip.frame", { n: index + 1 })}
            maxBytes={frameMaxBytes}
            variant="cover"
          />
        )}
        <span
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-b from-black/70 via-black/20 to-black/70"
        />
        <span className="relative flex h-full flex-col justify-between p-2 pr-7">
          <span className="flex items-center justify-between gap-2 text-xs">
            <span className="flex items-center gap-1 rounded bg-black/50 px-1.5 py-0.5 font-mono font-semibold">
              #{index + 1}
              {isInvalid && (
                <>
                  <AlertTriangle className="size-3 text-destructive" aria-hidden="true" />
                  <span className="sr-only">{t("trackClip.invalid")}</span>
                </>
              )}
            </span>
            <span className="font-mono text-white/80">{formatSeconds(effective)}</span>
          </span>
          <span className="min-w-0">
            <span className="block truncate font-mono text-xs font-semibold drop-shadow">
              {t("trackClip.shot", { shot: shotText })}
            </span>
            <span className="block truncate font-mono text-xs text-white/70">
              {t("trackClip.take", {
                take: clip.takeId ?? t("clipInspector.unassigned"),
                transition: transitionType,
              })}
              {clip.gapBeforeSeconds > 0
                ? t("trackClip.gap", { gap: formatSeconds(clip.gapBeforeSeconds) })
                : ""}
            </span>
          </span>
        </span>
      </button>
      <button
        type="button"
        ref={setActivatorNodeRef}
        {...attributes}
        {...listeners}
        aria-label={t("trackClip.reorder", { n: index + 1, shot: shotText })}
        className="absolute top-1 right-1 flex h-7 w-5 cursor-grab touch-none items-center justify-center rounded bg-black/40 text-white/80 hover:bg-black/70 hover:text-white focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:cursor-grabbing"
      >
        <GripVertical className="size-3.5" aria-hidden="true" />
      </button>
      {transitionType === "cross_dissolve" && clip.transitionDurationSeconds > 0 && (
        <span
          aria-hidden="true"
          title={`${t("clipInspector.crossDissolve")} ${formatSeconds(clip.transitionDurationSeconds)}`}
          className="pointer-events-none absolute top-1/2 -left-2.5 z-20 grid size-[18px] -translate-y-1/2 place-items-center rounded bg-selection text-xs leading-none font-bold text-slate-950 shadow"
        >
          ◆
        </span>
      )}
    </div>
  );
}
