import { CheckCircle2, ImagePlus, LoaderCircle, TriangleAlert } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmActionDialog } from "@/components/shared/confirm-action-dialog";
import {
  LiveQuestionReply,
  ProviderQuestionReply,
} from "@/components/shared/provider-question-reply";
import { Button } from "@/components/ui/button";
import {
  isReferenceImageJobFinished,
  isReferenceImageJobRetrying,
  isReferenceImageJobWaiting,
  type ReferenceImageJob,
} from "@/entities/reference-image/state";

export interface ImageGenerationConnection {
  id: string;
  name: string;
}

interface ImageGenerationControlProps {
  projectId: string;
  buttonLabel: string;
  confirmTitle: string;
  /** What will be rendered and where the image goes; shown in the confirmation. */
  summary: ReactNode;
  /** Connections that can render images; `undefined` while they load. */
  connections: readonly ImageGenerationConnection[] | undefined;
  preferredConnectionId?: string;
  defaultModel: string;
  /** Why the action is unavailable (shown instead of enabling the button). */
  disabledReason?: string | null;
  isStarting: boolean;
  startError?: string | null;
  job: ReferenceImageJob | undefined;
  onStart: (connectionId: string, modelId: string) => void;
  /**
   * Retry a job that failed because the image model asked a question: with the operator's
   * note (`null` = same prompt). Without it the question is shown as an error only.
   */
  onRetry?: (job: ReferenceImageJob, note: string | null) => void;
  /** Shown under a failure, e.g. that the image the target already has is kept. */
  failureNote?: string | null;
}

const fieldClass =
  "block w-full rounded-lg border border-input bg-background px-3 py-2 text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

/**
 * Button + quota confirmation + live status for one generated image (a Story Bible reference
 * or a shot first frame, ADR-020). The caller owns the request and the job query.
 */
export function ImageGenerationControl({
  projectId,
  buttonLabel,
  confirmTitle,
  summary,
  connections,
  preferredConnectionId,
  defaultModel,
  disabledReason,
  isStarting,
  startError,
  job,
  onStart,
  onRetry,
  failureNote,
}: ImageGenerationControlProps) {
  const { t } = useTranslation();
  const idPrefix = useId();
  const [open, setOpen] = useState(false);
  const [connectionId, setConnectionId] = useState("");
  const [modelId, setModelId] = useState(defaultModel);
  /** Job id shown when the user confirmed (`null` = none); `undefined` = not waiting. */
  const [confirmedOver, setConfirmedOver] = useState<string | null | undefined>(undefined);

  const options = connections ?? [];
  const selected =
    (options.some((c) => c.id === connectionId) && connectionId) ||
    (options.some((c) => c.id === preferredConnectionId) && preferredConnectionId) ||
    options[0]?.id ||
    "";
  const running = Boolean(job && !isReferenceImageJobFinished(job));
  const noConnection = connections !== undefined && options.length === 0;
  const blockedReason = disabledReason || (noConnection ? t("imageGeneration.noConnection") : null);

  // Close the confirmation once a new job was accepted; on an error it stays open with the
  // message. Keyed on the job, not on isStarting: a fast response can skip the pending render.
  useEffect(() => {
    if (confirmedOver === undefined || !job || job.id === confirmedOver) return;
    setOpen(false);
    setConfirmedOver(undefined);
  }, [confirmedOver, job]);

  return (
    <div className="space-y-1.5" data-testid="image-generation-control">
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={Boolean(blockedReason) || running || isStarting || connections === undefined}
        onClick={() => setOpen(true)}
      >
        {running ? (
          <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
        ) : (
          <ImagePlus className="size-3.5" aria-hidden="true" />
        )}
        {buttonLabel}
      </Button>
      {blockedReason && <p className="text-xs text-muted-foreground">{blockedReason}</p>}
      <JobStatus
        projectId={projectId}
        job={job}
        busy={isStarting}
        onRetry={onRetry}
        failureNote={failureNote}
      />

      {open && (
        <ConfirmActionDialog
          title={confirmTitle}
          confirmLabel={t("imageGeneration.confirm")}
          isSubmitting={isStarting}
          error={startError ?? undefined}
          onConfirm={() => {
            setConfirmedOver(job?.id ?? null);
            onStart(selected, modelId.trim() || defaultModel);
          }}
          onCancel={() => setOpen(false)}
        >
          <div className="space-y-3 text-sm">
            <div className="text-muted-foreground">{summary}</div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor={`${idPrefix}-conn`} className="text-xs font-medium">
                  {t("imageGeneration.connection")}
                </label>
                <select
                  id={`${idPrefix}-conn`}
                  className={fieldClass}
                  value={selected}
                  disabled={isStarting}
                  onChange={(event) => setConnectionId(event.target.value)}
                >
                  {options.map((connection) => (
                    <option key={connection.id} value={connection.id}>
                      {connection.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <label htmlFor={`${idPrefix}-model`} className="text-xs font-medium">
                  {t("imageGeneration.model")}
                </label>
                <input
                  id={`${idPrefix}-model`}
                  className={fieldClass}
                  value={modelId}
                  maxLength={128}
                  disabled={isStarting}
                  onChange={(event) => setModelId(event.target.value)}
                />
              </div>
            </div>
            <p className="flex items-start gap-2 rounded-md border border-border bg-secondary p-2.5 text-xs">
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden="true" />
              {t("imageGeneration.cost")}
            </p>
          </div>
        </ConfirmActionDialog>
      )}
    </div>
  );
}

function JobStatus({
  projectId,
  job,
  busy,
  onRetry,
  failureNote,
}: {
  projectId: string;
  job: ReferenceImageJob | undefined;
  busy: boolean;
  onRetry?: (job: ReferenceImageJob, note: string | null) => void;
  failureNote?: string | null;
}) {
  const { t } = useTranslation();
  if (!job) return null;
  if (isReferenceImageJobWaiting(job)) {
    return <LiveQuestionReply projectId={projectId} job={job} />;
  }
  if (job.state === "failed" && job.question && onRetry) {
    return (
      <ProviderQuestionReply
        text={job.question.text}
        options={job.question.options}
        busy={busy}
        onAnswer={(answer) => onRetry(job, "choice" in answer ? answer.choice : answer.text)}
        onSecondary={() => onRetry(job, null)}
      />
    );
  }
  if (job.state === "failed") {
    return (
      <div role="alert" className="space-y-0.5 text-xs">
        <p className="flex items-start gap-1.5 text-destructive">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          {t("imageGeneration.failed", { message: job.error_message ?? "" })}
        </p>
        {failureNote && <p className="pl-5 text-muted-foreground">{failureNote}</p>}
      </div>
    );
  }
  if (job.state === "succeeded") {
    return (
      <p role="status" className="flex items-center gap-1.5 text-xs text-success">
        <CheckCircle2 className="size-3.5" aria-hidden="true" />
        {t("imageGeneration.succeeded")}
      </p>
    );
  }
  if (isReferenceImageJobRetrying(job)) {
    return (
      <div role="status" className="space-y-1 text-xs text-muted-foreground">
        <p className="flex items-center gap-1.5">
          <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
          {t("imageGeneration.retryingAfterQuestion")}
        </p>
        <p className="line-clamp-3 pl-5">{job.question?.text}</p>
      </div>
    );
  }
  if (job.stale) {
    return (
      <p role="alert" className="flex items-start gap-1.5 text-xs text-warning">
        <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
        {t("imageGeneration.stale")}
      </p>
    );
  }
  return (
    <p role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
      {t("imageGeneration.running")}
    </p>
  );
}
