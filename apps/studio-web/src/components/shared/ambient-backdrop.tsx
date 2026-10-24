import { cn } from "@/lib/utils";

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
        className="absolute inset-[-15%] size-[130%] max-w-none scale-110 object-cover opacity-(--ambient-opacity) blur-[90px] saturate-150 transition-opacity duration-700"
      />
    </div>
  );
}
