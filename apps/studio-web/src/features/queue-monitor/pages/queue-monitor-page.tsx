import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { MessageCircleQuestionMark, RefreshCw } from "lucide-react";
import { QueryState } from "@/components/shared/query-state";
import { Button } from "@/components/ui/button";
import { useQueueTaskAction, useQueueTaskReply, useQueueTasks } from "@/features/queue-monitor/api";
import { ImageJobList } from "@/features/queue-monitor/components/image-job-list";
import { QueueTaskList } from "@/features/queue-monitor/components/queue-task-list";
import { useReferenceImageJobList } from "@/entities/reference-image/api";
import { useProjectShots } from "@/entities/shot/api";
import { useStoryBible } from "@/entities/story-bible/api";
import { AwaitingInputNotifications } from "@/features/queue-monitor/components/awaiting-input-notifications";
import { useAwaitingInputAlert } from "@/features/queue-monitor/awaiting-input-alert";
import {
  QUEUE_TASKS_PAGE_SIZE,
  QUEUE_TASK_STATES,
  queueTaskStateLabel,
  type QueueTaskAction,
  type QueueTaskFilter,
  type QueueTaskReply,
} from "@/features/queue-monitor/state";
import { queueReplyErrorMessage } from "@/features/queue-monitor/reply-errors";
import { authErrorMessage } from "@/lib/api/errors";
import { useSessionStore } from "@/lib/stores/session-store";

interface QueueMonitorPageProps {
  projectId: string;
}

export function QueueMonitorPage({ projectId }: QueueMonitorPageProps) {
  const { t } = useTranslation("queue-monitor");
  const [stateFilter, setStateFilter] = useState<QueueTaskFilter>("all");
  const [pageState, setPageState] = useState({ scope: projectId + ":all", offset: 0 });
  const scope = projectId + ":" + stateFilter;
  const offset = pageState.scope === scope ? pageState.offset : 0;
  const activeAdminToken = useSessionStore((state) => state.adminToken);
  const tasksQuery = useQueueTasks(projectId, stateFilter, offset);
  const shotsQuery = useProjectShots(projectId);
  const storyBible = useStoryBible(projectId);
  const imageJobs = useReferenceImageJobList(projectId);
  const shotsById = useMemo(
    () => new Map((shotsQuery.data ?? []).map((shot) => [shot.id, shot])),
    [shotsQuery.data],
  );
  const entriesById = useMemo(
    () => new Map((storyBible.data ?? []).map((entry) => [entry.id, entry])),
    [storyBible.data],
  );
  const actionMutation = useQueueTaskAction(projectId, tasksQuery.resetPollingWindow);
  const replyMutation = useQueueTaskReply(projectId, tasksQuery.resetPollingWindow);
  const [replyError, setReplyError] = useState<{
    taskId: string;
    message: string;
    sessionVersion: number;
    projectId: string;
  } | null>(null);
  const tasks = tasksQuery.data?.items ?? [];
  const total = tasksQuery.data?.total ?? 0;
  const summary = tasksQuery.data?.summary;
  const isPageOutOfRange = Boolean(tasksQuery.data && offset >= total && offset > 0);
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const { reset: resetAction } = actionMutation;
  const { pendingTaskIds: pendingActionTaskIds } = actionMutation;
  const { pendingTaskIds: pendingReplyTaskIds } = replyMutation;
  const pendingTaskIds = useMemo<ReadonlySet<string>>(
    () => new Set([...pendingActionTaskIds, ...pendingReplyTaskIds]),
    [pendingActionTaskIds, pendingReplyTaskIds],
  );
  // Project-wide, independent of the filter and page being viewed.
  const awaitingInputCount = summary?.awaiting_input_tasks ?? 0;
  useAwaitingInputAlert(projectId, summary?.awaiting_input_tasks);

  // A new session must not show an action error (or pending state) from the previous one.
  const actionSessionVersion = useRef(sessionVersion);
  useEffect(() => {
    if (actionSessionVersion.current === sessionVersion) return;
    actionSessionVersion.current = sessionVersion;
    resetAction();
  }, [resetAction, sessionVersion]);

  useEffect(() => {
    if (!tasksQuery.data || !isPageOutOfRange) return;
    const lastValidOffset =
      total === 0 ? 0 : Math.floor((total - 1) / QUEUE_TASKS_PAGE_SIZE) * QUEUE_TASKS_PAGE_SIZE;
    setPageState({ scope, offset: lastValidOffset });
  }, [isPageOutOfRange, scope, tasksQuery.data, total]);

  const clearFeedback = () => {
    actionMutation.reset();
    setReplyError(null);
  };

  const setPageOffset = (nextOffset: number) => {
    clearFeedback();
    setPageState({ scope, offset: Math.max(0, nextOffset) });
  };

  const handleAction = (taskId: string, action: QueueTaskAction) => {
    actionMutation.mutate({ taskId, action });
  };

  const handleReply = (taskId: string, reply: QueueTaskReply, onSuccess: () => void) => {
    setReplyError(null);
    const startedSession = sessionVersion;
    replyMutation.mutate(
      { taskId, reply },
      {
        onSuccess,
        onError: (error) =>
          setReplyError({
            taskId,
            message: queueReplyErrorMessage(error),
            sessionVersion: startedSession,
            projectId,
          }),
      },
    );
  };

  // A reply error from a previous admin session or another project must not leak into this view.
  const visibleReplyError =
    replyError && replyError.sessionVersion === sessionVersion && replyError.projectId === projectId
      ? replyError
      : null;
  // Show the reply error next to its question while it is still visible; otherwise (for
  // example after a 409 the task moved on) show it at page level so it is not lost.
  const replyErrorInline = Boolean(
    visibleReplyError &&
    tasks.some(
      (task) =>
        task.id === visibleReplyError.taskId &&
        task.state === "awaiting_input" &&
        task.pending_input,
    ),
  );
  const refreshQueue = () => {
    clearFeedback();
    tasksQuery.resetPollingWindow();
    // Cancel a slow or hung in-flight request instead of waiting behind it.
    void tasksQuery.refetch({ cancelRefetch: true });
  };

  const actionError =
    actionMutation.error instanceof Error
      ? actionMutation.error.message
      : actionMutation.error
        ? t("actionErrorFallback")
        : null;

  return (
    <section
      data-testid="queue-monitor-page"
      data-project-id={projectId}
      aria-labelledby="queue-monitor-heading"
      className="space-y-4"
    >
      <div className="flex flex-wrap items-end justify-between gap-3 px-1 pt-2">
        <div className="min-w-0">
          <h1
            id="queue-monitor-heading"
            className="text-3xl font-semibold tracking-tight sm:text-4xl"
          >
            {t("title")}
          </h1>
          <p className="mt-1 max-w-prose text-sm text-muted-foreground">{t("description")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <AwaitingInputNotifications />
          <Button
            type="button"
            variant="outline"
            className="rounded-full"
            onClick={refreshQueue}
            aria-busy={tasksQuery.isFetching}
          >
            <RefreshCw
              className={cn("size-4", tasksQuery.isFetching && "animate-spin")}
              aria-hidden="true"
            />
            {t("refresh")}
          </Button>
        </div>
      </div>

      {actionError && (
        <div
          role="alert"
          className={cn(
            "rounded-lg border border-destructive/30 bg-destructive/5 p-4",
            "text-sm text-destructive",
          )}
        >
          {t("actionError", { message: actionError })}
        </div>
      )}

      {visibleReplyError && !replyErrorInline && (
        <div
          role="alert"
          className={cn(
            "rounded-lg border border-destructive/30 bg-destructive/5 p-4",
            "text-sm text-destructive",
          )}
        >
          {t("replyErrorBefore")}
          <span className="break-all font-medium">{visibleReplyError.taskId}</span>
          {t("replyErrorAfter", { message: visibleReplyError.message })}
        </div>
      )}

      {awaitingInputCount > 0 && (
        <div
          role="status"
          data-testid="queue-awaiting-input-banner"
          className={cn(
            "flex flex-col gap-3 rounded-2xl border border-warning/50 bg-warning/10 p-4",
            "text-sm sm:flex-row sm:items-center sm:justify-between",
          )}
        >
          <p className="flex items-center gap-2 font-medium">
            <MessageCircleQuestionMark className="size-4 text-warning" aria-hidden="true" />
            {t("awaitingBanner", { count: awaitingInputCount })}
          </p>
          {stateFilter !== "awaiting_input" && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                clearFeedback();
                setStateFilter("awaiting_input");
                setPageState({ scope: projectId + ":awaiting_input", offset: 0 });
              }}
            >
              {t("showAwaitingOnly")}
            </Button>
          )}
        </div>
      )}

      <section aria-label={t("tasks.label")} className="glass space-y-3 rounded-3xl p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-3 px-1">
          <h2 className="text-lg font-semibold tracking-tight">{t("tasks.heading")}</h2>
          <span className="text-xs text-muted-foreground">{t("tasks.autoRefresh")}</span>
        </div>
        <div className="grid gap-3 sm:grid-cols-3" role="group" aria-label={t("summary.label")}>
          <article className="glass rounded-2xl p-4">
            <p className="font-mono text-xs tracking-wider text-muted-foreground uppercase">
              {t("summary.total")}
            </p>
            <p className="mt-1 text-2xl font-semibold tabular-nums">{summary?.total_tasks ?? 0}</p>
          </article>
          <article className="glass rounded-2xl p-4">
            <p className="font-mono text-xs tracking-wider text-muted-foreground uppercase">
              {t("summary.active")}
            </p>
            <p className="mt-1 text-2xl font-semibold tabular-nums">{summary?.active_tasks ?? 0}</p>
          </article>
          <article className="glass rounded-2xl p-4">
            <p className="font-mono text-xs tracking-wider text-muted-foreground uppercase">
              {t("summary.failed")}
            </p>
            <p className="mt-1 text-2xl font-semibold tabular-nums">{summary?.failed_tasks ?? 0}</p>
          </article>
        </div>
        <div className="flex flex-col gap-2 sm:max-w-xs">
          <label htmlFor="queue-state-filter" className="text-sm font-medium">
            {t("filter.label")}
          </label>
          <select
            id="queue-state-filter"
            value={stateFilter}
            onChange={(event) => {
              const nextFilter = event.target.value as QueueTaskFilter;
              clearFeedback();
              setStateFilter(nextFilter);
              setPageState({ scope: projectId + ":" + nextFilter, offset: 0 });
            }}
            className={cn(
              "h-9 rounded-full border border-border bg-[var(--glass-strong)] px-3.5 text-sm",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            )}
          >
            <option value="all">{t("filter.all")}</option>
            {QUEUE_TASK_STATES.map((state) => (
              <option key={state} value={state}>
                {queueTaskStateLabel(state)}
              </option>
            ))}
          </select>
        </div>
        <QueryState
          isLoading={tasksQuery.isPending || isPageOutOfRange}
          isError={tasksQuery.isError}
          hasData={Boolean(tasksQuery.data)}
          isEmpty={tasks.length === 0 && !isPageOutOfRange}
          loadingMessage={t("tasks.loading")}
          errorMessage={authErrorMessage(tasksQuery.error, activeAdminToken, t("tasks.resource"))}
          emptyTitle={stateFilter === "all" ? t("tasks.emptyTitle") : t("tasks.emptyFilteredTitle")}
          emptyDescription={
            stateFilter === "all"
              ? t("tasks.emptyDescription")
              : t("tasks.emptyFilteredDescription")
          }
          onRetry={refreshQueue}
        >
          <QueueTaskList
            // A new admin session or project starts without pending confirmations.
            key={`${projectId}:${sessionVersion}`}
            tasks={tasks}
            busyTaskIds={pendingTaskIds}
            onAction={handleAction}
            replyError={replyErrorInline ? visibleReplyError : null}
            onReply={handleReply}
            shots={shotsById}
          />
        </QueryState>

        {tasksQuery.data && !isPageOutOfRange && (total > QUEUE_TASKS_PAGE_SIZE || offset > 0) && (
          <nav
            aria-label={t("pagination.label")}
            className="flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between"
          >
            <p role="status" className="text-sm text-muted-foreground">
              {t("pagination.status", {
                from: total === 0 ? 0 : offset + 1,
                to: offset + tasks.length,
                total,
              })}
            </p>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={offset === 0}
                onClick={() => setPageOffset(offset - QUEUE_TASKS_PAGE_SIZE)}
              >
                {t("pagination.previous")}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!tasksQuery.data.has_more}
                onClick={() => setPageOffset(offset + QUEUE_TASKS_PAGE_SIZE)}
              >
                {t("pagination.next")}
              </Button>
            </div>
          </nav>
        )}
      </section>

      {Array.isArray(imageJobs.data?.items) && imageJobs.data.items.length > 0 && (
        <section aria-label={t("images.heading")} className="glass space-y-3 rounded-3xl p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-3 px-1">
            <h2 className="text-lg font-semibold tracking-tight">{t("images.heading")}</h2>
            <span className="text-xs text-muted-foreground">{t("images.hint")}</span>
          </div>
          <ImageJobList jobs={imageJobs.data.items} shots={shotsById} entries={entriesById} />
        </section>
      )}
    </section>
  );
}

export default QueueMonitorPage;
