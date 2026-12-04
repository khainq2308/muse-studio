import { TriangleAlert } from "lucide-react";
import { actionErrorMessage } from "@/lib/api/errors";
import { useSessionStore } from "@/lib/stores/session-store";
import { cn } from "@/lib/utils";

/**
 * Why a Character DNA action failed (the backend's message, or an auth/timeout explanation).
 * Renders nothing while there is no error.
 */
export function DnaActionError({
  error,
  action,
  className,
}: {
  error: unknown;
  /** What was attempted, as a verb phrase ("save the DNA fields"). */
  action: string;
  className?: string;
}) {
  const adminToken = useSessionStore((state) => state.adminToken);
  if (!error) return null;
  return (
    <p role="alert" className={cn("flex items-start gap-1.5 text-xs text-destructive", className)}>
      <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span>{actionErrorMessage(error, adminToken, action)}</span>
    </p>
  );
}
