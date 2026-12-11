import { Crosshair, Map as MapIcon } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { SetAssetImage } from "@/features/set-design/components/set-asset-image";
import {
  bearing,
  clamp01,
  turn as turnBy,
  facingTowardCentre,
  roundPlan,
  viewState,
  type Facing,
  type SetCameraOut,
  type SetDesignOut,
} from "@/features/set-design/set-utils";
import { cn } from "@/lib/utils";

/** How far an arrow key moves the selected camera on the plan (share of the plan's side). */
const KEY_STEP = 0.02;
/** A press that moves less than this (share of the plan) is a click, not a drag. */
const DRAG_THRESHOLD = 0.01;
/** Key presses are gathered and sent as one change once the keys rest this long (ms). */
const KEY_COMMIT_MS = 350;

interface FloorPlanCanvasProps {
  design: SetDesignOut;
  selectedCameraId?: string;
  onSelectCamera: (cameraId: string) => void;
  onAddCamera: (x: number, y: number, facing: Facing) => void;
  onMoveCamera: (cameraId: string, x: number, y: number) => void;
  onSetFacing: (cameraId: string, facing: Facing) => void;
  /** Disables placing while a camera is being added. */
  adding: boolean;
  /** The floor plan's generate control, shown in the canvas toolbar. */
  planControl: ReactNode;
  className?: string;
}

/** A camera moved or turned with the keys, not sent yet. */
interface Nudge {
  cameraId: string;
  x: number;
  y: number;
  facing: Facing;
}

interface Drag {
  cameraId: string;
  startX: number;
  startY: number;
  x: number;
  y: number;
}

/**
 * The floor plan (north at the top) with the location's cameras on it. Click "Place camera" then
 * the plan to add one looking into the room; drag a camera to move it; with a camera focused, the
 * arrow keys move it and `[` / `]` turn it by 45°.
 */
export function FloorPlanCanvas({
  design,
  selectedCameraId,
  onSelectCamera,
  onAddCamera,
  onMoveCamera,
  onSetFacing,
  adding,
  planControl,
  className,
}: FloorPlanCanvasProps) {
  const { t } = useTranslation("set-design");
  const surface = useRef<HTMLDivElement>(null);
  const [placing, setPlacing] = useState(false);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [nudge, setNudge] = useState<Nudge | null>(null);
  const commitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The plan's image decides the surface's size; until it has loaded, positions would be wrong.
  const [loadedPlan, setLoadedPlan] = useState<string | null>(null);
  const planReady = !design.floor_plan_asset_id || loadedPlan === design.floor_plan_asset_id;
  useEffect(
    () => () => {
      if (commitTimer.current) clearTimeout(commitTimer.current);
    },
    [],
  );

  const planPoint = (clientX: number, clientY: number) => {
    const box = surface.current?.getBoundingClientRect();
    if (!box || box.width === 0 || box.height === 0) return null;
    return {
      x: clamp01((clientX - box.left) / box.width),
      y: clamp01((clientY - box.top) / box.height),
    };
  };

  const placeAt = (event: PointerEvent<HTMLDivElement>) => {
    if (!placing || adding) return;
    const point = planPoint(event.clientX, event.clientY);
    if (!point) return;
    setPlacing(false);
    onAddCamera(roundPlan(point.x), roundPlan(point.y), facingTowardCentre(point.x, point.y));
  };

  const cancelDrag = () => setDrag(null);

  const startDrag = (camera: SetCameraOut, event: PointerEvent<HTMLButtonElement>) => {
    if (placing || camera.x === null || camera.y === null) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDrag({ cameraId: camera.id, startX: camera.x, startY: camera.y, x: camera.x, y: camera.y });
  };

  const moveDrag = (event: PointerEvent<HTMLButtonElement>) => {
    if (!drag) return;
    const point = planPoint(event.clientX, event.clientY);
    if (point) setDrag({ ...drag, x: point.x, y: point.y });
  };

  const endDrag = () => {
    if (!drag) return;
    const moved =
      Math.abs(drag.x - drag.startX) > DRAG_THRESHOLD ||
      Math.abs(drag.y - drag.startY) > DRAG_THRESHOLD;
    setDrag(null);
    onSelectCamera(drag.cameraId);
    if (moved) onMoveCamera(drag.cameraId, roundPlan(drag.x), roundPlan(drag.y));
  };

  const commitNudge = (camera: SetCameraOut, next: Nudge) => {
    if (camera.x !== next.x || camera.y !== next.y) onMoveCamera(camera.id, next.x, next.y);
    if (camera.facing !== next.facing) onSetFacing(camera.id, next.facing);
    setNudge(null);
  };

  const onMarkerKey = (camera: SetCameraOut, event: KeyboardEvent<HTMLButtonElement>) => {
    const current: Nudge =
      nudge?.cameraId === camera.id
        ? nudge
        : { cameraId: camera.id, x: camera.x ?? 0.5, y: camera.y ?? 0.5, facing: camera.facing };
    const delta: Record<string, [number, number]> = {
      ArrowUp: [0, -KEY_STEP],
      ArrowDown: [0, KEY_STEP],
      ArrowLeft: [-KEY_STEP, 0],
      ArrowRight: [KEY_STEP, 0],
    };
    let next: Nudge | null = null;
    if (event.key === "[" || event.key === "]") {
      next = { ...current, facing: turnBy(current.facing, event.key === "]" ? 1 : -1) };
    } else if (delta[event.key]) {
      const [dx, dy] = delta[event.key];
      next = { ...current, x: roundPlan(current.x + dx), y: roundPlan(current.y + dy) };
    }
    if (!next) return;
    event.preventDefault();
    // A held key repeats: the camera follows on screen and one change is sent when the keys rest.
    setNudge(next);
    if (commitTimer.current) clearTimeout(commitTimer.current);
    const pending = next;
    commitTimer.current = setTimeout(() => commitNudge(camera, pending), KEY_COMMIT_MS);
  };

  const placed = design.cameras.filter((c) => c.x !== null && c.y !== null);
  const unplaced = design.cameras.filter((c) => c.x === null || c.y === null);

  return (
    <section
      aria-label={t("canvas.label")}
      data-testid="floor-plan-canvas"
      className={cn("flex min-h-0 flex-col bg-media-well/40", className)}
    >
      <div className="flex shrink-0 flex-wrap items-start justify-between gap-2 border-b border-border px-3 py-2">
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant={placing ? "default" : "outline"}
            aria-pressed={placing}
            disabled={adding || !planReady}
            onClick={() => setPlacing((value) => !value)}
            data-testid="place-camera"
          >
            <Crosshair className="size-3.5" aria-hidden="true" />
            {placing ? t("canvas.placing") : t("canvas.place")}
          </Button>
          {placing && (
            // The keyboard way to place a camera: in the middle of the room, then move it.
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={adding}
              onClick={() => {
                setPlacing(false);
                onAddCamera(0.5, 0.5, "north");
              }}
            >
              {t("canvas.placeCentre")}
            </Button>
          )}
          <p className="hidden text-xs text-muted-foreground lg:block">{t("canvas.hint")}</p>
        </div>
        <div className="min-w-0">{planControl}</div>
      </div>

      <div className="flex items-center justify-center p-6 lg:min-h-0 lg:flex-1 lg:overflow-auto">
        <div className="relative grid max-h-full w-full max-w-4xl place-items-center">
          {/* Compass: north is always the top of the plan. */}
          <CompassLabel side="north" className="-top-5 left-1/2 -translate-x-1/2" />
          <CompassLabel side="south" className="-bottom-5 left-1/2 -translate-x-1/2" />
          <CompassLabel side="west" className="top-1/2 -left-5 -translate-y-1/2" />
          <CompassLabel side="east" className="top-1/2 -right-5 -translate-y-1/2" />
          <div
            ref={surface}
            role="presentation"
            onPointerDown={placeAt}
            className={cn(
              "relative w-full overflow-hidden rounded-xl border border-border bg-card/60",
              placing && "cursor-crosshair ring-2 ring-primary/60",
            )}
          >
            {design.floor_plan_asset_id ? (
              <SetAssetImage
                assetId={design.floor_plan_asset_id}
                alt={t("canvas.planAlt", { name: design.display_name })}
                className="block h-auto w-full select-none"
                onLoad={() => setLoadedPlan(design.floor_plan_asset_id)}
              />
            ) : (
              <div className="flex aspect-video w-full flex-col items-center justify-center gap-2 bg-[linear-gradient(var(--border)_1px,transparent_1px),linear-gradient(90deg,var(--border)_1px,transparent_1px)] bg-[size:10%_10%] p-6 text-center">
                <MapIcon className="size-6 text-muted-foreground" aria-hidden="true" />
                <p className="text-sm font-medium text-foreground">{t("canvas.noPlan")}</p>
                <p className="max-w-sm text-xs text-muted-foreground">{t("canvas.noPlanHint")}</p>
              </div>
            )}
            {(planReady ? placed : []).map((camera) => {
              const dragged = drag?.cameraId === camera.id ? drag : null;
              const nudged = nudge?.cameraId === camera.id ? nudge : null;
              return (
                <CameraMarker
                  key={camera.id}
                  camera={nudged ? { ...camera, facing: nudged.facing } : camera}
                  x={dragged ? dragged.x : nudged ? nudged.x : camera.x!}
                  y={dragged ? dragged.y : nudged ? nudged.y : camera.y!}
                  selected={camera.id === selectedCameraId}
                  onPointerDown={(event) => startDrag(camera, event)}
                  onPointerMove={moveDrag}
                  onPointerUp={endDrag}
                  onPointerCancel={cancelDrag}
                  onKeyDown={(event) => onMarkerKey(camera, event)}
                  onFocusSelect={() => onSelectCamera(camera.id)}
                />
              );
            })}
          </div>
        </div>
      </div>

      {unplaced.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border px-3 py-2 text-xs text-muted-foreground">
          <span>{t("canvas.unplaced")}</span>
          {unplaced.map((camera) => (
            <button
              key={camera.id}
              type="button"
              onClick={() => onSelectCamera(camera.id)}
              className={cn(
                "rounded-full border px-2 py-0.5 font-mono text-foreground",
                camera.id === selectedCameraId ? "border-primary bg-primary/10" : "border-border",
              )}
            >
              {camera.label}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

function CompassLabel({ side, className }: { side: Facing; className: string }) {
  const { t } = useTranslation("set-design");
  return (
    <span
      aria-hidden="true"
      className={cn(
        "absolute z-10 font-mono text-xs font-semibold text-muted-foreground",
        className,
      )}
    >
      {t(`compass.short.${side}`)}
    </span>
  );
}

function CameraMarker({
  camera,
  x,
  y,
  selected,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onKeyDown,
  onFocusSelect,
}: {
  camera: SetCameraOut;
  x: number;
  y: number;
  selected: boolean;
  onPointerDown: (event: PointerEvent<HTMLButtonElement>) => void;
  onPointerMove: (event: PointerEvent<HTMLButtonElement>) => void;
  onPointerUp: () => void;
  onPointerCancel: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
  onFocusSelect: () => void;
}) {
  const { t } = useTranslation("set-design");
  const state = viewState(camera);
  return (
    <button
      type="button"
      data-testid={`camera-marker-${camera.label}`}
      aria-label={t("canvas.marker", {
        label: camera.label,
        facing: t(`compass.long.${camera.facing}`),
      })}
      aria-pressed={selected}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={onPointerCancel}
      onKeyDown={onKeyDown}
      onFocus={onFocusSelect}
      style={{ left: `${x * 100}%`, top: `${y * 100}%` }}
      className="absolute z-20 size-20 -translate-x-1/2 -translate-y-1/2 touch-none rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      {/* The view cone points the way the camera looks (north = up). */}
      <svg
        viewBox="-40 -40 80 80"
        className="pointer-events-none absolute inset-0 size-full overflow-visible"
        aria-hidden="true"
      >
        <g transform={`rotate(${bearing(camera.facing)})`}>
          <path
            d="M0 0 L-20 -35 A40 40 0 0 1 20 -35 Z"
            className={cn(
              "stroke-1",
              selected
                ? "fill-primary/50 stroke-primary"
                : "fill-background/50 stroke-foreground/70",
            )}
          />
        </g>
        <circle
          r="11"
          className={cn(
            "stroke-2",
            selected ? "fill-primary stroke-primary-foreground" : "fill-card stroke-foreground",
          )}
        />
        <circle
          r="3.5"
          cx="10"
          cy="-10"
          className={cn(
            state === "approved"
              ? "fill-success"
              : state === "pending"
                ? "fill-warning"
                : "fill-muted-foreground",
          )}
        />
      </svg>
      <span
        className={cn(
          "pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 font-mono text-xs font-bold",
          selected ? "text-primary-foreground" : "text-foreground",
        )}
      >
        {camera.label}
      </span>
    </button>
  );
}
