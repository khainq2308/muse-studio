import type { CSSProperties, ReactNode } from "react";
import { aspectRatioValue } from "@/lib/media/aspect";
import { cn } from "@/lib/utils";

interface AspectStageProps {
  /** CSS aspect ratio such as "16 / 9" (`MediaAspect.ratio`). */
  ratio: string;
  /**
   * Classes for the bounding box the frame must fit into. The box needs a size that does not
   * depend on its content (for example `h-[min(64dvh,640px)] w-full`, or `flex-1` in a flex
   * column with a definite height), because it is a size container.
   */
  className?: string;
  /** Classes for the frame itself (it is `position: relative`, so overlays can be absolute). */
  stageClassName?: string;
  /** Inline style of the bounding box (for example a CSS variable its height reads). */
  style?: CSSProperties;
  children: ReactNode;
}

/**
 * The largest frame of a given aspect ratio that fits its bounding box, centred. The width is
 * `min(box width, box height * ratio)` and the height follows from `aspect-ratio`, so there is
 * never a definite height competing with the ratio: 9:16, 1:1, 16:9 and 21:9 all fit without
 * bars beyond the exact ratio. Children fill the frame (`size-full`).
 */
export function AspectStage({
  ratio,
  className,
  stageClassName,
  style,
  children,
}: AspectStageProps) {
  const value = aspectRatioValue(ratio);
  return (
    <div
      data-testid="aspect-stage"
      style={style}
      className={cn(
        "flex min-h-0 min-w-0 items-center justify-center [container-type:size]",
        className,
      )}
    >
      <div
        data-testid="aspect-stage-frame"
        className={cn("relative", stageClassName)}
        style={{ aspectRatio: ratio, width: `min(100cqw, calc(100cqh * ${value}))` }}
      >
        {children}
      </div>
    </div>
  );
}
