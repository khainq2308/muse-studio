import { LoaderCircle, Video } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  isReferenceImageJobFinished,
  isReferenceImageJobWaiting,
  type ReferenceImageJob,
} from "@/entities/reference-image/state";
import { SetAssetImage } from "@/features/set-design/components/set-asset-image";
import { viewState, type SetCameraOut } from "@/features/set-design/set-utils";
import { cn } from "@/lib/utils";

interface ViewStripProps {
  cameras: readonly SetCameraOut[];
  viewJobs: ReadonlyMap<string, ReferenceImageJob>;
  selectedCameraId?: string;
  onSelect: (cameraId: string) => void;
  className?: string;
}

/** The set sheet: each camera's view of the empty set, with its approval and render state. */
export function ViewStrip({
  cameras,
  viewJobs,
  selectedCameraId,
  onSelect,
  className,
}: ViewStripProps) {
  const { t } = useTranslation("set-design");
  if (cameras.length === 0) {
    return (
      <div className={cn("px-3 py-2 text-xs text-muted-foreground", className)}>
        {t("strip.empty")}
      </div>
    );
  }
  return (
    <ul
      aria-label={t("strip.label")}
      data-testid="view-strip"
      className={cn("flex gap-2 overflow-x-auto px-3 py-2", className)}
    >
      {cameras.map((camera) => {
        const job = viewJobs.get(camera.id);
        // A view whose image model asked a question waits for an answer, not for the render.
        const asking = isReferenceImageJobWaiting(job);
        const rendering = Boolean(job && !isReferenceImageJobFinished(job)) && !asking;
        const state = viewState(camera);
        const selected = camera.id === selectedCameraId;
        return (
          <li key={camera.id} className="shrink-0">
            <button
              type="button"
              aria-pressed={selected}
              onClick={() => onSelect(camera.id)}
              className={cn(
                "group flex w-40 flex-col gap-1 rounded-xl border p-1.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                selected ? "border-primary bg-primary/10" : "border-border hover:bg-accent",
              )}
            >
              <span className="relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-lg bg-media-well">
                <SetAssetImage
                  assetId={camera.view_asset_id}
                  alt={t("camera.viewAlt", { label: camera.label })}
                  className="size-full object-cover"
                  compact
                  empty={<Video className="size-4 text-muted-foreground" aria-hidden="true" />}
                />
                {rendering && (
                  <span className="absolute inset-0 flex items-center justify-center bg-background/60">
                    <LoaderCircle className="size-4 animate-spin text-info" aria-hidden="true" />
                  </span>
                )}
              </span>
              <span className="flex items-center justify-between gap-1 px-0.5 text-xs">
                <span className="font-mono font-semibold text-foreground">{camera.label}</span>
                <span
                  className={cn(
                    asking
                      ? "text-warning"
                      : rendering
                        ? "text-info"
                        : state === "approved"
                          ? "text-success"
                          : state === "pending"
                            ? "text-warning"
                            : "text-muted-foreground",
                  )}
                >
                  {asking
                    ? t("strip.asking")
                    : rendering
                      ? t("strip.rendering")
                      : t(`camera.state.${state}`)}
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
