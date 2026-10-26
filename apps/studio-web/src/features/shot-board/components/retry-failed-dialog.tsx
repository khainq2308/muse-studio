import { LoaderCircle, RotateCcw } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { QueueMonitorLink } from "@/features/shot-board/components/queue-monitor-link";
import {
  isMockConnection,
  retryFailedBlockedReason,
  retryFailedFeedback,
  shotLabel,
  type Connection,
  type GenerationTaskType,
  type ProjectShot,
  type RetryFailedResult,
} from "@/features/shot-board/state";

interface RetryFailedDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  /** Every shot of the project, to name the refused ones. */
  shots: readonly ProjectShot[];
  /** Shots whose last generation failed (`generation_state: "failed"`). */
  failedShots: readonly ProjectShot[];
  /** The connection every failed shot is retried on; undefined until one is chosen. */
  connection: Connection | undefined;
  /** The model requested for every retried shot (generation settings); sent with the connection. */
  modelId: string;
  /** Retry-failed only produces video; any other output blocks the confirmation. */
  taskType: GenerationTaskType;
  isRetrying: boolean;
  result: RetryFailedResult | null;
  error: unknown;
  onConfirm: () => void;
}

/**
 * Confirmation, progress and outcome of "Retry failed shots". Retrying creates new tasks that
 * may spend provider quota, so nothing is sent before the user confirms; the dialog names the
 * provider (live or mock), the connection, the model that will be requested for every shot and
 * how many shots will be retried. The outcome shows what the
 * backend reports: how many tasks it enqueued (it has no skipped/blocked counts).
 */
export function RetryFailedDialog({
  open,
  onOpenChange,
  projectId,
  shots,
  failedShots,
  connection,
  modelId,
  taskType,
  isRetrying,
  result,
  error,
  onConfirm,
}: RetryFailedDialogProps) {
  const { t } = useTranslation("shot-board");
  const cancelButton = useRef<HTMLButtonElement | null>(null);
  // The failed count when the user confirmed: the live count drops once the shots refresh.
  const [requestedCount, setRequestedCount] = useState(0);

  const feedback = error ? retryFailedFeedback(error) : null;
  const shotsById = new Map(shots.map((shot) => [shot.id, shot]));
  const count = failedShots.length;
  const blockedReason = retryFailedBlockedReason({ connection, modelId, taskType });
  const trimmedModel = modelId.trim();
  const canConfirm = blockedReason === null && count > 0 && !isRetrying;
  const showResult = result !== null && !isRetrying && !error;

  const confirm = () => {
    if (!canConfirm) return;
    setRequestedCount(count);
    onConfirm();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        role="alertdialog"
        showCloseButton={false}
        data-testid="retry-failed-dialog"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancelButton.current?.focus();
        }}
        className="border border-warning/40 sm:max-w-lg"
      >
        {showResult ? (
          <>
            <DialogHeader>
              <DialogTitle className="text-base">{t("retryFailed.resultTitle")}</DialogTitle>
              <DialogDescription className="sr-only">{t("retryFailed.quota")}</DialogDescription>
            </DialogHeader>
            <div data-testid="retry-failed-result" className="space-y-2 text-sm">
              <p role="status" className="font-medium">
                {result.retried_count > 0
                  ? t("retryFailed.summary", { count: result.retried_count })
                  : t("retryFailed.none")}
              </p>
              {requestedCount > result.retried_count && result.retried_count > 0 && (
                <p className="text-muted-foreground">
                  {t("retryFailed.notRetried", { count: requestedCount - result.retried_count })}
                </p>
              )}
              {result.retried_count > 0 && (
                <QueueMonitorLink projectId={projectId} label={t("batchResult.follow")} />
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                ref={cancelButton}
                onClick={() => onOpenChange(false)}
              >
                {t("retryFailed.close")}
              </Button>
            </div>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="text-base">{t("retryFailed.title", { count })}</DialogTitle>
              <DialogDescription asChild>
                <div className="space-y-1 text-sm text-foreground">
                  {connection ? (
                    <p>
                      {t("confirm.connection")}{" "}
                      <span className="font-medium">{connection.name}</span> ·{" "}
                      {isMockConnection(connection)
                        ? t("confirm.mockCost")
                        : t("confirm.liveCost", { provider: connection.provider_type })}
                    </p>
                  ) : (
                    <p>{t("retryFailed.noConnection")}</p>
                  )}
                  {connection && trimmedModel && (
                    <p data-testid="retry-failed-model">
                      {t("retryFailed.model")} <span className="font-medium">{trimmedModel}</span> ·{" "}
                      {t("retryFailed.modelNote")}
                    </p>
                  )}
                  {connection && blockedReason === "notVideo" && (
                    <p className="text-destructive">{t("retryFailed.notVideo")}</p>
                  )}
                  {connection && blockedReason === "noModel" && (
                    <p className="text-destructive">{t("retryFailed.noModel")}</p>
                  )}
                  <p data-testid="retry-failed-quota" className="font-medium text-warning">
                    {t("retryFailed.quota")}
                  </p>
                </div>
              </DialogDescription>
            </DialogHeader>
            {feedback && (
              <div
                role="alert"
                className="space-y-1 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
              >
                <p className="break-words">{feedback.message}</p>
                {feedback.shotErrors.length > 0 && (
                  <ul className="list-inside list-disc">
                    {feedback.shotErrors.map((item) => {
                      const shot = shotsById.get(item.shotId);
                      return (
                        <li key={item.shotId} className="break-words">
                          <span className="font-medium">
                            {shot ? shotLabel(shot) : item.shotId}
                          </span>
                          : {item.message}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" onClick={confirm} disabled={!canConfirm}>
                {isRetrying ? (
                  <LoaderCircle className="animate-spin" aria-hidden="true" />
                ) : (
                  <RotateCcw aria-hidden="true" />
                )}
                {isRetrying ? t("retryFailed.retrying") : t("retryFailed.confirm")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                ref={cancelButton}
                onClick={() => onOpenChange(false)}
              >
                {t("retryFailed.cancel")}
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
