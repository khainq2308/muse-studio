import { AlertTriangle, Ban, CheckCircle2, LoaderCircle, XCircle } from "lucide-react";
import type { WorkflowRunStatus } from "@/features/workflow-canvas/run-polling";

export function RunStatusIcon({ status }: { status: WorkflowRunStatus }) {
  switch (status) {
    case "succeeded":
      return <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden="true" />;
    case "waiting_approval":
      return <AlertTriangle className="size-4 shrink-0 text-warning" aria-hidden="true" />;
    case "running":
      return (
        <LoaderCircle className="size-4 shrink-0 animate-spin text-primary" aria-hidden="true" />
      );
    case "failed":
      return <XCircle className="size-4 shrink-0 text-destructive" aria-hidden="true" />;
    case "canceled":
      return <Ban className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />;
  }
}
