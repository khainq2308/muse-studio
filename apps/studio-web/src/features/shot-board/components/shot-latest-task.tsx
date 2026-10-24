import { RotateCcw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { queueTaskStateLabel, queueTaskStateTone, type QueueTask } from "@/entities/task/state";
import { QueueMonitorLink } from "@/features/shot-board/components/queue-monitor-link";
import { cn } from "@/lib/utils";

/** Terminal states a user can recover from by starting a new task. */
const RETRYABLE_END_STATES = new Set(["failed", "poll_timeout", "canceled"]);

interface ShotLatestTaskProps {
  projectId: string;
  task: QueueTask;
  /** Null when a new attempt can be started; otherwise why it cannot (e.g. no generation setup). */
  retryDisabledReason: string | null;
  onRetry: () => void;
}

/** The shot's most recent generation task: where it stands and, if it ended badly, why. */
export function ShotLatestTask({
  projectId,
  task,
  retryDisabledReason,
  onRetry,
}: ShotLatestTaskProps) {
  const { t } = useTranslation("shot-board");
  const ended = RETRYABLE_END_STATES.has(task.state);
  return (
    <div
      data-testid="shot-latest-task"
      className={cn(
        "space-y-2 rounded-lg border p-3 text-sm",
        task.state === "failed" || task.state === "poll_timeout"
          ? "border-destructive/30 bg-destructive/5"
          : task.state === "awaiting_input"
            ? "border-warning/40 bg-warning/5"
            : "border-border bg-muted/30",
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{t("latestTask.title")}</span>
        <span
          className={cn(
            "rounded-full px-2 py-0.5 text-xs font-medium",
            queueTaskStateTone(task.state),
          )}
        >
          {queueTaskStateLabel(task.state)}
        </span>
        <span className="text-xs text-muted-foreground">
          {task.task_type} · <span className="break-all font-mono">{task.model_id}</span>{" "}
          {t("latestTask.on")} <span className="break-all font-mono">{task.connection_id}</span> ·{" "}
          {t("latestTask.tries", { attempt: task.attempt_count, max: task.max_attempts })} ·{" "}
          <span className="break-all font-mono">{task.id}</span>
        </span>
      </div>

      {task.state === "awaiting_input" && (
        <p className="text-warning">{t("latestTask.awaiting")}</p>
      )}
      {(task.state === "failed" || task.state === "poll_timeout") && (
        <p className="text-destructive" data-testid="shot-latest-task-error">
          {task.error_message_redacted || t("latestTask.noErrorDetails")}
          {task.error_category ? ` (${task.error_category})` : ""}
        </p>
      )}
      {(task.state === "failed" || task.state === "poll_timeout") && !task.retryable && (
        <p className="text-xs text-muted-foreground">{t("latestTask.permanent")}</p>
      )}
      {ended && <p className="text-xs text-muted-foreground">{t("latestTask.dedupeHint")}</p>}

      <div className="flex flex-wrap items-center gap-3">
        {ended && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={retryDisabledReason !== null}
            title={retryDisabledReason ?? undefined}
            aria-haspopup="dialog"
            onClick={onRetry}
          >
            <RotateCcw className="size-4" aria-hidden="true" />
            {t("latestTask.startNew")}
          </Button>
        )}
        <QueueMonitorLink projectId={projectId} />
      </div>
      {ended && retryDisabledReason && (
        <p className="text-xs text-muted-foreground">{retryDisabledReason}</p>
      )}
    </div>
  );
}
