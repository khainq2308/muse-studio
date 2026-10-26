import { Link } from "@tanstack/react-router";
import { AlertCircle, ArrowRight, Clapperboard, LoaderCircle, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { TakeMedia } from "@/components/shared/take-media";
import { Button } from "@/components/ui/button";
import type { Project } from "@/entities/project/api";
import {
  POSTER_MAX_BYTES,
  nextStepCopy,
  type NextStep,
  type ProjectProgress,
} from "@/features/workspace-overview/progress";
import { cn } from "@/lib/utils";

export type ProgressState =
  | { status: "loading" }
  | { status: "error"; message: string; onRetry: () => void }
  | {
      status: "ready";
      progress: ProjectProgress;
      nextStep: NextStep;
      /** Frame standing for the project, or null when no shot has a selected take yet. */
      posterAssetId: string | null;
    };

/**
 * Link to where a next step is done. Shot stage steps deep-link to the exact shot (and tab)
 * that needs attention.
 */
export function NextStepLink({
  projectId,
  step,
  className,
  children,
}: {
  projectId: string;
  step: NextStep;
  className: string;
  children: React.ReactNode;
}) {
  if (step.kind === "fix_connection") {
    // Connections are workspace-level, not a project module.
    return (
      <Link to="/connections" className={className}>
        {children}
      </Link>
    );
  }
  if (step.kind === "resolve_blocked" || step.kind === "pick_takes") {
    return (
      <Link
        to="/projects/$projectId/$module"
        params={{ projectId, module: step.module }}
        search={{ shot: step.shotId, tab: step.kind === "resolve_blocked" ? step.tab : undefined }}
        className={className}
      >
        {children}
      </Link>
    );
  }
  return (
    <Link
      to="/projects/$projectId/$module"
      params={{ projectId, module: step.module }}
      className={className}
    >
      {children}
    </Link>
  );
}

/**
 * One project as a poster: its frame, format and shot progress, and the next action. Progress
 * comes from `GET /projects/{id}/shots`; there is no project summary endpoint.
 */
export function ProjectProgressCard({
  project,
  state,
}: {
  project: Project;
  state: ProgressState;
}) {
  const { t } = useTranslation("workspace-overview");
  const ready = state.status === "ready" ? state : null;

  return (
    <li
      aria-label={project.name}
      className="relative isolate flex min-h-72 min-w-0 flex-col justify-end overflow-hidden rounded-2xl border border-border bg-[var(--media-well)] text-white"
    >
      {ready?.posterAssetId ? (
        <TakeMedia
          assetId={ready.posterAssetId}
          label=""
          maxBytes={POSTER_MAX_BYTES}
          variant="cover"
        />
      ) : (
        <Clapperboard
          className="absolute top-1/3 left-1/2 size-10 -translate-x-1/2 text-white/25"
          aria-hidden="true"
        />
      )}
      <div
        className="absolute inset-0 bg-linear-to-b from-transparent via-black/30 to-black/90"
        aria-hidden="true"
      />

      <div className="relative space-y-2 p-4">
        <Link
          to="/projects/$projectId/$module"
          params={{ projectId: project.id, module: "shot-board" }}
          className="block truncate text-base font-semibold hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          {project.name}
        </Link>
        <p className="font-mono text-xs text-white/70">
          {project.aspect_ratio} · {project.fps} fps
          {ready && ` · ${t("projects.shots", { count: ready.progress.total })}`}
          {ready &&
            ready.progress.total > 0 &&
            ` · ${t("projects.withTake", {
              withTake: ready.progress.withTake,
              total: ready.progress.total,
            })}`}
        </p>

        {state.status === "loading" && (
          <p role="status" className="flex items-center gap-2 text-xs text-white/70">
            <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
            {t("checkingProgress")}
          </p>
        )}

        {state.status === "error" && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <p className="flex items-start gap-1.5 text-white/80">
              <AlertCircle
                className="mt-0.5 size-3.5 shrink-0 text-destructive"
                aria-hidden="true"
              />
              {state.message}
            </p>
            <Button
              variant="outline"
              size="sm"
              className="h-8 rounded-full border-white/25 bg-white/10 text-white hover:bg-white/20"
              aria-label={t("retryProgress", { name: project.name })}
              onClick={state.onRetry}
            >
              <RefreshCw aria-hidden="true" />
              {t("common:actions.retry", { defaultValue: "Retry" })}
            </Button>
          </div>
        )}

        {ready && (
          <>
            {ready.progress.total > 0 && (
              <div
                role="progressbar"
                aria-label={t("shotsProgress", {
                  withTake: ready.progress.withTake,
                  total: ready.progress.total,
                })}
                aria-valuemin={0}
                aria-valuemax={ready.progress.total}
                aria-valuenow={ready.progress.withTake}
                className="h-1 overflow-hidden rounded-full bg-white/20"
              >
                <div
                  className="h-full rounded-full bg-white"
                  style={{ width: `${(ready.progress.withTake / ready.progress.total) * 100}%` }}
                />
              </div>
            )}
            <div className="flex items-end justify-between gap-2 pt-1">
              <p
                className={cn(
                  "min-w-0 text-xs",
                  ready.nextStep.kind === "resolve_blocked" ||
                    ready.nextStep.kind === "check_failed" ||
                    ready.nextStep.kind === "fix_connection"
                    ? "text-destructive"
                    : "text-white/80",
                )}
              >
                {nextStepCopy(ready.nextStep).title}
              </p>
              <NextStepLink
                projectId={project.id}
                step={ready.nextStep}
                className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full bg-white/15 px-3 text-xs font-medium text-white backdrop-blur hover:bg-white/25 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                {nextStepCopy(ready.nextStep).action}
                <ArrowRight className="size-3.5" aria-hidden="true" />
              </NextStepLink>
            </div>
          </>
        )}
      </div>
    </li>
  );
}
