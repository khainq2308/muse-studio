import { Link } from "@tanstack/react-router";
import { ArrowUpRight, ListChecks, LoaderCircle, MessageCircleQuestion } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useReferenceImageJobList } from "@/entities/reference-image/api";
import {
  isReferenceImageJobFinished,
  isReferenceImageJobWaiting,
} from "@/entities/reference-image/state";
import { digestQueueTasks, queuePillStatus, type QueueDigestGroup } from "@/entities/task/digest";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { useProjectShots } from "@/entities/shot/api";
import { useRecentProjectTasks } from "@/entities/task/api";
import type { QueueTask } from "@/entities/task/state";
import { shotLabel } from "@/features/shot-board/state";
import { cn } from "@/lib/utils";

const STATE_DOT: Record<string, string> = {
  awaiting_input: "bg-warning",
  queued: "bg-muted-foreground",
  paused: "bg-muted-foreground",
  running: "bg-info",
  failed: "bg-destructive",
  poll_timeout: "bg-destructive",
  succeeded: "bg-success",
};

/**
 * Queue status pill for the project bar and the drawer it opens: the newest task of each shot,
 * grouped by what the operator should do next. Replies and task actions stay on the queue page.
 */
export function QueueControl({ projectId, current }: { projectId: string; current: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const tasksQuery = useRecentProjectTasks(projectId);
  const imageJobs = useReferenceImageJobList(projectId);
  // Image jobs (first frames, Story Bible references) render on the same gateway account, so
  // they count as running work too; one whose model asked a question needs the operator (a
  // batch of first frames waits on it).
  const images = imageJobs.data?.items ?? [];
  const imageQuestions = images.filter(isReferenceImageJobWaiting);
  const imagesRunning =
    images.filter((job) => !isReferenceImageJobFinished(job)).length - imageQuestions.length;
  const frameQuestions = imageQuestions.filter((job) => job.target_kind === "shot_first_frame");
  const videoStatus = queuePillStatus(tasksQuery.data);
  const status = {
    ...videoStatus,
    running: videoStatus.running + imagesRunning,
    needsInput: videoStatus.needsInput + imageQuestions.length,
  };

  const counts = [
    status.needsInput > 0 && t("shell.queue.needsInput", { count: status.needsInput }),
    status.running > 0 && t("shell.queue.running", { count: status.running }),
    status.failed > 0 && t("shell.queue.failed", { count: status.failed }),
  ].filter((part): part is string => Boolean(part));
  // The pill shows the most urgent count; its accessible name lists all of them.
  const statusText = counts[0] ?? t("shell.queue.idle");
  const fullStatus = counts.length > 0 ? counts.join(", ") : statusText;

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger
        data-testid="queue-pill"
        aria-label={t("shell.queue.pillLabel", { status: fullStatus })}
        // The queue page has no stage tab; the pill marks it as the current location.
        aria-current={current ? "page" : undefined}
        className={cn(
          "inline-flex h-9 shrink-0 items-center gap-2 rounded-full border px-3 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
          current && "ring-2 ring-primary/60",
          status.needsInput > 0
            ? "border-warning/40 bg-warning/10 text-warning hover:bg-warning/15"
            : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
        )}
      >
        {status.needsInput > 0 ? (
          <MessageCircleQuestion className="size-4" aria-hidden="true" />
        ) : status.running > 0 ? (
          <LoaderCircle className="size-4 animate-spin text-info" aria-hidden="true" />
        ) : (
          <ListChecks className="size-4" aria-hidden="true" />
        )}
        <span className="hidden md:inline">{statusText}</span>
        {status.failed > 0 && status.needsInput === 0 && status.running > 0 && (
          <span aria-hidden="true" className="size-1.5 rounded-full bg-destructive" />
        )}
      </SheetTrigger>
      <SheetContent closeLabel={t("shell.close")}>
        <SheetHeader>
          <SheetTitle>{t("shell.queue.title")}</SheetTitle>
          <SheetDescription>{t("shell.queue.description")}</SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {imageQuestions.length > 0 && (
            <Link
              to="/projects/$projectId/$module"
              params={{
                projectId,
                module: frameQuestions.length > 0 ? "shot-board" : "script-studio",
              }}
              search={frameQuestions.length > 0 ? { layout: "board" } : { view: "script" }}
              onClick={() => setOpen(false)}
              data-testid="queue-image-questions"
              className="mb-3 flex items-center gap-3 rounded-xl border border-warning/30 bg-warning/10 p-3 text-sm text-foreground transition-colors hover:bg-warning/15 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <MessageCircleQuestion className="size-4 shrink-0 text-warning" aria-hidden="true" />
              <span className="min-w-0">
                <span className="block font-medium">
                  {t("shell.queue.imageQuestions", { count: imageQuestions.length })}
                </span>
                <span className="block text-xs text-muted-foreground">
                  {frameQuestions.length > 0
                    ? t("shell.queue.imageQuestionsOnBoard")
                    : t("shell.queue.imageQuestionsInBible")}
                </span>
              </span>
            </Link>
          )}
          {tasksQuery.isPending ? (
            <p role="status" className="flex items-center gap-2 p-3 text-sm text-muted-foreground">
              <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
              {t("shell.queue.loading")}
            </p>
          ) : tasksQuery.isError ? (
            <div role="alert" className="space-y-3 p-3 text-sm">
              <p className="text-destructive">{t("shell.queue.error")}</p>
              <Button size="sm" variant="outline" onClick={() => void tasksQuery.refetch()}>
                {t("shell.queue.retry")}
              </Button>
            </div>
          ) : (
            <QueueDigestList
              projectId={projectId}
              tasks={tasksQuery.data.items}
              onNavigate={() => setOpen(false)}
            />
          )}
        </div>
        <div className="border-t border-border p-3">
          <Button asChild variant="outline" className="w-full">
            <Link
              to="/projects/$projectId/$module"
              params={{ projectId, module: "queue-monitor" }}
              onClick={() => setOpen(false)}
            >
              {t("shell.queue.openPage")}
              <ArrowUpRight aria-hidden="true" />
            </Link>
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

function QueueDigestList({
  projectId,
  tasks,
  onNavigate,
}: {
  projectId: string;
  tasks: readonly QueueTask[];
  onNavigate: () => void;
}) {
  const { t } = useTranslation();
  const digest = useMemo(() => digestQueueTasks(tasks), [tasks]);
  const shotsQuery = useProjectShots(projectId);
  const shotLabels = useMemo(
    () => new Map((shotsQuery.data ?? []).map((shot) => [shot.id, shotLabel(shot)])),
    [shotsQuery.data],
  );

  const groups: Array<{ key: QueueDigestGroup; tasks: QueueTask[]; total: number }> = [
    { key: "needsInput", tasks: digest.needsInput, total: digest.needsInput.length },
    { key: "active", tasks: digest.active, total: digest.active.length },
    { key: "failed", tasks: digest.failed, total: digest.failed.length },
    { key: "done", tasks: digest.done, total: digest.doneTotal },
  ];

  if (groups.every((group) => group.tasks.length === 0)) {
    return <p className="p-3 text-sm text-muted-foreground">{t("shell.queue.empty")}</p>;
  }

  return (
    <div className="space-y-4">
      {groups
        .filter((group) => group.tasks.length > 0)
        .map((group) => (
          <section key={group.key} aria-labelledby={`queue-group-${group.key}`}>
            <h3
              id={`queue-group-${group.key}`}
              className="flex justify-between px-2 pb-1 font-mono text-xs tracking-wider text-muted-foreground uppercase"
            >
              <span>{t(`shell.queue.groups.${group.key}`)}</span>
              <span>{group.total}</span>
            </h3>
            <ul className="space-y-0.5">
              {group.tasks.map((task) => (
                <li key={task.id}>
                  <QueueDigestRow
                    projectId={projectId}
                    task={task}
                    shotName={task.shot_id ? shotLabels.get(task.shot_id) : undefined}
                    onNavigate={onNavigate}
                  />
                </li>
              ))}
            </ul>
            {group.total > group.tasks.length && (
              <p className="px-2 pt-1 text-xs text-muted-foreground">
                {t("shell.queue.moreHidden", { count: group.total - group.tasks.length })}
              </p>
            )}
          </section>
        ))}
    </div>
  );
}

function QueueDigestRow({
  projectId,
  task,
  shotName,
  onNavigate,
}: {
  projectId: string;
  task: QueueTask;
  shotName: string | undefined;
  onNavigate: () => void;
}) {
  const { t } = useTranslation();
  const title = shotName ?? (task.shot_id ? task.shot_id : t("shell.queue.noShot"));
  const meta = [
    t(`shell.queue.states.${task.state}`, { defaultValue: task.state }),
    task.model_id,
    t("shell.queue.attempt", { attempt: task.attempt_count, max: task.max_attempts }),
  ]
    .filter(Boolean)
    .join(" · ");
  const body = (
    <>
      <span
        aria-hidden="true"
        className={cn("mt-1.5 size-2 shrink-0 rounded-full", STATE_DOT[task.state] ?? "bg-border")}
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-foreground">{title}</span>
        <span className="block truncate font-mono text-xs text-muted-foreground">{meta}</span>
      </span>
    </>
  );
  const rowClass =
    "flex w-full items-start gap-3 rounded-lg px-2 py-2 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

  // Replies need the full question UI of the queue page; other rows open their shot.
  if (task.state === "awaiting_input") {
    return (
      <Link
        to="/projects/$projectId/$module"
        params={{ projectId, module: "queue-monitor" }}
        onClick={onNavigate}
        className={rowClass}
        aria-label={`${title} · ${t("shell.queue.reply")}`}
      >
        {body}
        <span className="self-center text-xs font-medium text-warning">
          {t("shell.queue.reply")}
        </span>
      </Link>
    );
  }
  if (task.shot_id) {
    return (
      <Link
        to="/projects/$projectId/$module"
        params={{ projectId, module: "shot-board" }}
        search={{ shot: task.shot_id }}
        onClick={onNavigate}
        className={rowClass}
        aria-label={`${title} · ${t("shell.queue.openShot")}`}
      >
        {body}
      </Link>
    );
  }
  return <div className={rowClass}>{body}</div>;
}
