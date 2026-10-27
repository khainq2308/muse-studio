import { useAssetMedia } from "@/lib/media/use-asset-media";
import { useObjectUrl } from "@/lib/media/use-object-url";
import { cn } from "@/lib/utils";

/** Same limit as the frame thumbnails, so the glow reuses their cached download. */
const FRAME_MAX_BYTES = 20 * 1024 * 1024;

interface AmbientBackdropProps {
  /** Frame to sample the glow from (an asset object URL); nothing renders without one. */
  src?: string | null;
  className?: string;
}

/**
 * Soft light spill from the current frame behind floating panels. The image is decorative,
 * scaled past the container and heavily blurred so only its colours remain; strength comes
 * from the theme's `--ambient-opacity`. Place it as the first child of a `relative isolate`
 * stage: `isolate` creates the stacking context that keeps the `-z-10` layer above the
 * stage's own background.
 */
export function AmbientBackdrop({ src, className }: AmbientBackdropProps) {
  if (!src) return null;
  return (
    <div
      aria-hidden="true"
      data-testid="ambient-backdrop"
      className={cn("pointer-events-none absolute inset-0 -z-10 overflow-hidden", className)}
    >
      <img
        src={src}
        alt=""
        draggable={false}
        className="absolute inset-[-15%] size-[130%] max-w-none scale-110 object-cover opacity-(--ambient-opacity) blur-[80px] saturate-[1.8] transition-opacity duration-700"
      />
    </div>
  );
}

/**
 * Stage-wide glow from one frame asset (the open shot, the selected clip, the film's poster).
 * It reads the same cached frame as the thumbnails on the page, so it adds no download of its
 * own. Fixed to the viewport (so it never widens the page) and faded towards the bottom, so it
 * reads as light spilling from above rather than a tinted block. The parent must be
 * `relative isolate`.
 */
export function FrameAmbient({ assetId }: { assetId: string | null | undefined }) {
  const query = useAssetMedia(assetId ?? null, FRAME_MAX_BYTES, {
    enabled: Boolean(assetId),
    gcTime: 30_000,
  });
  const url = useObjectUrl(query.data?.type.startsWith("image/") ? query.data : undefined);
  return (
    <AmbientBackdrop
      src={url}
      className="fixed inset-0 [mask-image:radial-gradient(130%_90%_at_50%_0%,black_35%,transparent)]"
    />
  );
}
