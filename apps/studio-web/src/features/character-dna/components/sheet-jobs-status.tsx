import type { TFunction } from "i18next";
import { CheckCircle2, LoaderCircle, TriangleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";
import { LiveQuestionReply } from "@/components/shared/provider-question-reply";
import {
  isReferenceImageJobFinished,
  isReferenceImageJobWaiting,
  type ReferenceImageJob,
} from "@/entities/reference-image/state";
import { cn } from "@/lib/utils";

/** A finished sheet job stays listed this long, so its outcome is seen, then drops out. */
const RECENT_MS = 15 * 60 * 1000;

function sheetLabel(job: ReferenceImageJob, t: TFunction<"character-dna">): string {
  switch (job.sheet?.kind) {
    case "canonical":
      return t("references.canonical");
    case "face_sheet":
      return t("references.faceSheet");
    case "turnaround":
      return t("references.turnaround");
    case "prop_sheet":
      return t("references.propSheet");
    default:
      return job.id;
  }
}

/**
 * Progress of the character's sheet jobs, as the server reports it: in flight, waiting for the
 * operator's answer, failed, stale (worker gone), or done (the image joined the references as a
 * candidate). Finished jobs are listed for a while, then drop out.
 */
export function SheetJobsStatus({
  projectId,
  jobs,
  className,
}: {
  projectId: string;
  jobs: readonly ReferenceImageJob[];
  className?: string;
}) {
  const { t } = useTranslation("character-dna");
  const now = Date.now();
  const shown = jobs.filter((job) => {
    if (!isReferenceImageJobFinished(job)) return true;
    const at = Date.parse(job.finished_at ?? job.created_at);
    return Number.isFinite(at) && now - at < RECENT_MS;
  });
  if (shown.length === 0) return null;

  return (
    <ul
      aria-label={t("sheetJobs.title")}
      data-testid="sheet-jobs-status"
      className={cn("space-y-1.5 text-xs", className)}
    >
      {shown.map((job) => (
        <li key={job.id} className="space-y-1">
          <SheetJobLine job={job} label={sheetLabel(job, t)} />
          {isReferenceImageJobWaiting(job) && <LiveQuestionReply projectId={projectId} job={job} />}
        </li>
      ))}
    </ul>
  );
}

function SheetJobLine({ job, label }: { job: ReferenceImageJob; label: string }) {
  const { t } = useTranslation("character-dna");
  if (job.state === "succeeded") {
    return (
      <p role="status" className="flex items-center gap-1.5 text-success">
        <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
        {t("sheetJobs.succeeded", { label })}
      </p>
    );
  }
  if (job.state === "failed") {
    return (
      <p role="alert" className="flex items-start gap-1.5 text-destructive">
        <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        {t("sheetJobs.failed", { label, message: job.error_message ?? "" })}
      </p>
    );
  }
  if (job.stale) {
    return (
      <p role="alert" className="flex items-start gap-1.5 text-warning">
        <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        {t("sheetJobs.stale", { label })}
      </p>
    );
  }
  if (isReferenceImageJobWaiting(job)) {
    return (
      <p role="status" className="flex items-center gap-1.5 text-warning">
        <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
        {t("sheetJobs.waiting", { label })}
      </p>
    );
  }
  return (
    <p role="status" className="flex items-center gap-1.5 text-muted-foreground">
      <LoaderCircle className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
      {t("sheetJobs.running", { label })}
    </p>
  );
}
