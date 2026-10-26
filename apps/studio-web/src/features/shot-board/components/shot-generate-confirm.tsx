import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { queueTaskStateLabel, type QueueTask } from "@/entities/task/state";
import { QueueMonitorLink } from "@/features/shot-board/components/queue-monitor-link";
import {
  isMockConnection,
  shotLabel,
  type Connection,
  type EnqueuedTask,
  type GenerationTaskType,
  type ProjectShot,
} from "@/features/shot-board/state";

interface ShotGenerateConfirmProps {
  shot: ProjectShot;
  connection: Connection;
  modelId: string;
  taskType: GenerationTaskType;
  isSubmitting: boolean;
  /** A new task after an ended one: sends `force_retry`, so it is never deduplicated. */
  forceRetry?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Modal confirmation before a quota-consuming single-shot enqueue: focus is trapped in it,
 * Cancel has focus, Escape cancels and focus returns to the control that opened it.
 */
export function ShotGenerateConfirm({
  shot,
  connection,
  modelId,
  taskType,
  isSubmitting,
  forceRetry = false,
  onConfirm,
  onCancel,
}: ShotGenerateConfirmProps) {
  const { t } = useTranslation("shot-board");
  const keepButton = useRef<HTMLButtonElement | null>(null);
  // Mirrors dispatch: only a video task drops the shot's references on such a connection.
  const referenceCount = shot.reference_asset_ids.length;
  const referencesNotSent =
    taskType === "video" && referenceCount > 0 && connection.video_references_supported === false;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <DialogContent
        role="alertdialog"
        showCloseButton={false}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          keepButton.current?.focus();
        }}
        className="border border-warning/40 sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle className="text-base">
            {forceRetry
              ? t("generate.titleNew", { type: t(`taskTypes.${taskType}`), shot: shotLabel(shot) })
              : t("generate.title", { type: t(`taskTypes.${taskType}`), shot: shotLabel(shot) })}
          </DialogTitle>
          <DialogDescription asChild>
            <div className="space-y-1 text-sm text-foreground">
              <p>
                {t("confirm.connection")} <span className="font-medium">{connection.name}</span> ·{" "}
                {isMockConnection(connection)
                  ? t("confirm.mockCost")
                  : t("confirm.liveCost", { provider: connection.provider_type })}
              </p>
              <p>
                {t("confirm.model")} <span className="break-all font-medium">{modelId.trim()}</span>{" "}
                · {t("confirm.oneShot")}
              </p>
              {referencesNotSent && (
                <p
                  data-testid="generate-references-not-sent"
                  className="text-xs font-medium text-warning"
                >
                  {t("generate.referencesNotSent", { count: referenceCount })}
                </p>
              )}
              {forceRetry ? (
                <p className="text-xs font-medium text-warning">{t("generate.forceWarning")}</p>
              ) : (
                <p className="text-xs text-muted-foreground">{t("generate.dedupeNote")}</p>
              )}
            </div>
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" onClick={onConfirm} disabled={isSubmitting}>
            {forceRetry ? t("generate.confirmNew") : t("generate.confirm")}
          </Button>
          <Button type="button" size="sm" variant="outline" ref={keepButton} onClick={onCancel}>
            {t("cancel")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface ShotEnqueueResultProps {
  projectId: string;
  /** Snapshot returned by `POST /api/v1/queue/tasks`: only its identity and `created_new` last. */
  task: EnqueuedTask;
  /** The same task as last seen in the polled task list; its state wins over the snapshot. */
  liveTask?: QueueTask;
  onDismiss: () => void;
  /** Offered when the request matched a task that already ended. */
  onRetry?: () => void;
}

/**
 * Result of `POST /api/v1/queue/tasks`, reporting deduplicated requests honestly. It follows the
 * task's current state: a task that succeeded is already shown as a take, so a newly created one
 * dismisses itself; one that failed points to the latest-generation card instead.
 */
export function ShotEnqueueResult({
  projectId,
  task,
  liveTask,
  onDismiss,
  onRetry,
}: ShotEnqueueResultProps) {
  const { t } = useTranslation("shot-board");
  const state = liveTask?.state ?? task.state;
  const stateLabel = queueTaskStateLabel(state);
  const ended = state === "failed" || state === "poll_timeout" || state === "canceled";
  const matchedEndedTask = !task.created_new && ended;
  if (task.created_new && state === "succeeded") return null;
  return (
    <div
      role="status"
      data-testid="shot-enqueue-result"
      className="mt-4 space-y-2 rounded-lg border border-border bg-muted/30 p-3 text-sm"
    >
      {!task.created_new ? (
        <p>
          {t("generate.matched")} <span className="break-all font-medium">{task.id}</span>{" "}
          {t("generate.state", { state: stateLabel })} {t("generate.noNewGeneration")}
        </p>
      ) : ended ? (
        <p>
          {t("generate.endedTask", { type: t(`taskTypes.${task.task_type}`) })}{" "}
          <span className="break-all font-medium">{task.id}</span>{" "}
          {t("generate.state", { state: stateLabel })} {t("generate.seeLatest")}
        </p>
      ) : (
        <p>
          {t("generate.queued", { type: t(`taskTypes.${task.task_type}`) })}{" "}
          <span className="break-all font-medium">{task.id}</span>{" "}
          {t("generate.state", { state: stateLabel })}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        {matchedEndedTask && onRetry && (
          <Button type="button" size="sm" variant="outline" onClick={onRetry}>
            {t("generate.startNew")}
          </Button>
        )}
        <QueueMonitorLink projectId={projectId} />
        <Button type="button" size="sm" variant="ghost" onClick={onDismiss}>
          {t("dismiss")}
        </Button>
      </div>
    </div>
  );
}
