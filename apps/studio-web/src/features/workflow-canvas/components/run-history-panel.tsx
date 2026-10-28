import { History, LoaderCircle, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { WorkflowRunSummary } from "@/features/workflow-canvas/api";
import { RunStatusIcon } from "@/features/workflow-canvas/components/run-status-icon";
import { formatDateTime } from "@/lib/i18n/formatters";
import { compareNewestFirst } from "@/lib/time";
import { cn } from "@/lib/utils";

interface RunHistoryPanelProps {
  runs: WorkflowRunSummary[] | undefined;
  isPending: boolean;
  /** Load error message, or null. */
  error: string | null;
  pollingStopped: boolean;
  selectedRunId: string | null;
  onSelect: (runId: string) => void;
  onRefresh: () => void;
}

/** Run history of the workflow, newest first, from `GET .../runs`. */
export function RunHistoryPanel({
  runs,
  isPending,
  error,
  pollingStopped,
  selectedRunId,
  onSelect,
  onRefresh,
}: RunHistoryPanelProps) {
  const { t } = useTranslation("workflow-canvas");
  const sorted = [...(runs ?? [])].sort((a, b) => compareNewestFirst(a.created_at, b.created_at));

  return (
    <section aria-label={t("history.ariaLabel")} className="space-y-3 glass rounded-3xl p-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold">
          <History className="size-4 text-primary" aria-hidden="true" />
          {t("history.title")}
        </h3>
        <Button type="button" size="sm" variant="outline" onClick={onRefresh}>
          <RefreshCw className="size-3.5" aria-hidden="true" />
          {t("history.refresh")}
        </Button>
      </div>

      {pollingStopped && (
        <p
          role="status"
          className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-foreground"
        >
          {t("history.pollingStopped")}
        </p>
      )}

      {error ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive"
        >
          <span>{error}</span>
          <Button type="button" size="sm" variant="outline" onClick={onRefresh}>
            {t("retry")}
          </Button>
        </div>
      ) : isPending ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
          {t("history.loading")}
        </p>
      ) : sorted.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("history.empty")}</p>
      ) : (
        <ul className="space-y-1.5" data-testid="workflow-run-history">
          {sorted.map((run) => {
            const selected = run.run_id === selectedRunId;
            const failed = run.node_state_counts.failed ?? 0;
            const succeeded = run.node_state_counts.succeeded ?? 0;
            return (
              <li key={run.run_id}>
                <button
                  type="button"
                  aria-pressed={selected}
                  data-testid={`workflow-run-${run.run_id}`}
                  data-status={run.status}
                  onClick={() => onSelect(run.run_id)}
                  className={cn(
                    "flex w-full items-start gap-2 rounded-lg border px-2.5 py-2 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    selected
                      ? "border-primary bg-primary/5"
                      : "border-border hover:border-primary/40",
                  )}
                >
                  <RunStatusIcon status={run.status} />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-x-1.5">
                      <span className="font-semibold">{t(`runStatuses.${run.status}`)}</span>
                      <span className="text-muted-foreground">
                        · {t(`controls.runModes.${run.run_mode}`)} · v{run.workflow_version}
                      </span>
                    </span>
                    <span className="block text-muted-foreground">
                      {formatDateTime(run.created_at)} ·{" "}
                      {t(`history.executionModes.${run.execution_mode}`)}
                      {run.execution_mode !== "planning_only" &&
                        ` · ${t("history.nodeCounts", { succeeded, failed })}`}
                    </span>
                    <span className="block truncate font-mono text-muted-foreground">
                      {run.run_id}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
