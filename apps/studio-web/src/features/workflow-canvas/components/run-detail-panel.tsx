import { Ban, LoaderCircle, ShieldCheck } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { WorkflowRunDetail } from "@/features/workflow-canvas/api";
import { RunStatusIcon } from "@/features/workflow-canvas/components/run-status-icon";
import { formatDateTime } from "@/lib/i18n/formatters";

interface RunDetailPanelProps {
  run: WorkflowRunDetail | undefined;
  isPending: boolean;
  error: string | null;
  onRetry: () => void;
  /** Version of the graph shown on the canvas, to flag a run of an older version. */
  currentVersion: number;
  approvalDisabled: boolean;
  onReviewGate: (nodeId: string) => void;
  cancelDisabled: boolean;
  onCancel: () => void;
  /** Outcome of the last cancel request (shown neutrally, including "already finished"). */
  notice?: ReactNode;
}

/** The selected run: status, timing, failures, waiting gates, plan order and cancel. */
export function RunDetailPanel({
  run,
  isPending,
  error,
  onRetry,
  currentVersion,
  approvalDisabled,
  onReviewGate,
  cancelDisabled,
  onCancel,
  notice,
}: RunDetailPanelProps) {
  const { t } = useTranslation("workflow-canvas");

  if (error) {
    return (
      <section aria-label={t("run.ariaLabel")} className="space-y-3 glass rounded-3xl p-4">
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive"
        >
          <span>{error}</span>
          <Button type="button" size="sm" variant="outline" onClick={onRetry}>
            {t("retry")}
          </Button>
        </div>
      </section>
    );
  }
  if (isPending || !run) {
    return (
      <section aria-label={t("run.ariaLabel")} className="glass rounded-3xl p-4">
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
          {t("run.loading")}
        </p>
      </section>
    );
  }

  const failed = run.node_executions.filter((item) => item.state === "failed");
  const waitingGates = run.node_executions
    .filter((item) => item.state === "waiting_approval")
    .map((item) => item.node_id);
  const cancellable = run.status === "running" || run.status === "waiting_approval";

  return (
    <section
      aria-label={t("run.ariaLabel")}
      data-testid="workflow-run-detail"
      data-status={run.status}
      className="space-y-3 glass rounded-3xl p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold">
          <RunStatusIcon status={run.status} />
          {t("run.title")}
        </h3>
        <span className="rounded-full border border-border bg-secondary px-2 py-0.5 text-xs font-medium">
          {t(`history.executionModes.${run.execution_mode}`)}
        </span>
      </div>

      <dl className="grid grid-cols-2 gap-2 text-xs">
        <div>
          <dt className="text-muted-foreground">{t("run.runId")}</dt>
          <dd className="truncate font-mono">{run.run_id}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">{t("run.status")}</dt>
          <dd className="font-semibold">{t(`runStatuses.${run.status}`)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">{t("run.mode")}</dt>
          <dd>
            {t(`controls.runModes.${run.run_mode}`)} · v{run.workflow_version}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">{t("run.created")}</dt>
          <dd>{formatDateTime(run.created_at)}</dd>
        </div>
        {run.finished_at && (
          <div>
            <dt className="text-muted-foreground">{t("run.finished")}</dt>
            <dd>{formatDateTime(run.finished_at)}</dd>
          </div>
        )}
      </dl>

      {run.workflow_version !== currentVersion && (
        <p className="text-xs text-muted-foreground">
          {t("run.otherVersion", { version: run.workflow_version, current: currentVersion })}
        </p>
      )}
      {run.execution_mode === "planning_only" && (
        <p className="text-xs text-muted-foreground">{t("run.planningOnly")}</p>
      )}
      {run.status === "running" && (
        <p className="text-xs text-muted-foreground">{t("run.runningHint")}</p>
      )}

      {run.status === "failed" && (
        <div
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive"
        >
          <p className="font-semibold">{t("run.failed")}</p>
          {failed.length > 0 ? (
            <ul className="mt-1 space-y-0.5">
              {failed.map((item) => (
                <li key={item.node_id}>
                  <span className="font-mono">{item.node_id}</span>
                  {item.error_category && ` [${item.error_category}]`}
                  {item.logs.length > 0 && `: ${item.logs[item.logs.length - 1]}`}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1">{run.error_message ?? t("run.failedUnknown")}</p>
          )}
        </div>
      )}
      {run.status === "canceled" && (
        <p className="rounded-lg border border-border bg-secondary px-3 py-2 text-xs">
          {run.error_message ?? t("runStatuses.canceled")}
        </p>
      )}

      {waitingGates.length > 0 && (
        <div className="space-y-1.5 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs">
          <p className="font-medium">{t("run.waiting")}</p>
          {waitingGates.map((nodeId) => (
            <Button
              key={nodeId}
              type="button"
              size="sm"
              variant="outline"
              disabled={approvalDisabled}
              onClick={() => onReviewGate(nodeId)}
            >
              <ShieldCheck className="size-3.5" aria-hidden="true" />
              {t("run.reviewGate", { id: nodeId })}
            </Button>
          ))}
        </div>
      )}

      {notice && (
        <p role="status" className="rounded-lg border border-border bg-secondary px-3 py-2 text-xs">
          {notice}
        </p>
      )}

      {cancellable && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={cancelDisabled}
          onClick={onCancel}
        >
          <Ban className="size-3.5" aria-hidden="true" />
          {t("run.cancel")}
        </Button>
      )}

      <div>
        <p className="text-xs font-medium text-muted-foreground">{t("run.planOrder")}</p>
        <ol className="mt-1.5 flex flex-wrap gap-1.5">
          {run.execution_plan_order.map((nodeId, idx) => (
            <li
              key={nodeId}
              className="rounded border border-border bg-secondary px-2 py-0.5 font-mono text-xs"
            >
              {idx + 1}. {nodeId}
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
