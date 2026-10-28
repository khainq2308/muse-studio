import { LoaderCircle, MessageCircleQuestion } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { FramePending } from "@/features/shot-board/first-frame-activity";
import { cn } from "@/lib/utils";

/**
 * Covers a shot thumbnail while its first frame is rendered (sweeping light + spinner) or waits
 * in a batch (dimmed, "queued"). Motion stops under prefers-reduced-motion.
 */
export function FramePendingOverlay({
  state,
  compact = false,
}: {
  state: FramePending;
  compact?: boolean;
}) {
  const { t } = useTranslation("shot-board");
  const label = t(`framePending.${state}`);
  return (
    <span
      role="status"
      aria-label={label}
      data-testid="frame-pending"
      data-state={state}
      className={cn(
        "absolute inset-0 z-[1] flex flex-col items-center justify-center gap-1.5 overflow-hidden text-white",
        state === "running" ? "bg-black/45" : "bg-black/60",
      )}
    >
      {state === "running" && (
        <span
          aria-hidden="true"
          className="frame-sweep pointer-events-none absolute inset-0 bg-[linear-gradient(110deg,transparent_25%,rgb(255_255_255/0.16)_50%,transparent_75%)] bg-[length:250%_100%] motion-reduce:hidden"
        />
      )}
      {state === "asking" ? (
        <MessageCircleQuestion
          aria-hidden="true"
          className={cn(compact ? "size-4" : "size-5", "text-warning")}
        />
      ) : (
        <LoaderCircle
          aria-hidden="true"
          className={cn(
            compact ? "size-4" : "size-5",
            state === "running" ? "animate-spin motion-reduce:animate-none" : "opacity-60",
          )}
        />
      )}
      {!compact && <span className="text-xs font-medium">{label}</span>}
    </span>
  );
}
