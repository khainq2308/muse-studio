import { Map as MapIcon } from "lucide-react";
import type { LocationCamera } from "@/entities/story-bible/set-target";
import { useAssetMedia } from "@/lib/media/use-asset-media";
import { useObjectUrl } from "@/lib/media/use-object-url";
import { cn } from "@/lib/utils";

const PLAN_MAX_BYTES = 20 * 1024 * 1024;
const BEARINGS: Record<string, number> = {
  north: 0,
  north_east: 45,
  east: 90,
  south_east: 135,
  south: 180,
  south_west: 225,
  west: 270,
  north_west: 315,
};

/**
 * A small floor plan (north at the top) with a location's cameras, one of them highlighted. For
 * places that show which camera a shot is taken from; the plan itself is edited on the set stage.
 */
export function SetPlanThumbnail({
  planAssetId,
  cameras,
  highlightId,
  label,
  className,
}: {
  planAssetId: string | null;
  cameras: readonly LocationCamera[];
  highlightId?: string;
  /** Accessible name of the thumbnail. */
  label: string;
  className?: string;
}) {
  const query = useAssetMedia(planAssetId, PLAN_MAX_BYTES, {
    enabled: Boolean(planAssetId),
    gcTime: 60_000,
  });
  const url = useObjectUrl(query.data);
  const placed = cameras.filter((c) => c.x !== null && c.y !== null);

  return (
    <figure
      role="img"
      aria-label={label}
      className={cn(
        "relative overflow-hidden rounded-lg border border-border bg-media-well",
        !url && "aspect-video",
        className,
      )}
    >
      {url ? (
        <img src={url} alt="" className="block h-auto w-full" draggable={false} />
      ) : (
        <span className="flex size-full items-center justify-center text-muted-foreground">
          <MapIcon className="size-4" aria-hidden="true" />
        </span>
      )}
      {(url || !planAssetId || query.isError) &&
        placed.map((camera) => {
          const on = camera.id === highlightId;
          return (
            <span
              key={camera.id}
              aria-hidden="true"
              style={{ left: `${camera.x! * 100}%`, top: `${camera.y! * 100}%` }}
              className="absolute size-8 -translate-x-1/2 -translate-y-1/2"
            >
              <svg viewBox="-16 -16 32 32" className="size-full overflow-visible">
                <g transform={`rotate(${BEARINGS[camera.facing] ?? 0})`}>
                  <path
                    d="M0 0 L-8 -14 A16 16 0 0 1 8 -14 Z"
                    className={on ? "fill-primary/60" : "fill-foreground/25"}
                  />
                </g>
                <circle
                  r="5"
                  className={cn(
                    "stroke-1",
                    on ? "fill-primary stroke-primary-foreground" : "fill-card stroke-foreground",
                  )}
                />
              </svg>
            </span>
          );
        })}
    </figure>
  );
}
