import { Link } from "@tanstack/react-router";
import { AlertCircle, ArrowRight, LoaderCircle, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { AmbientBackdrop } from "@/components/shared/ambient-backdrop";
import { Button } from "@/components/ui/button";
import type { ProjectListItem } from "@/entities/project/api";
import {
  NextStepLink,
  type ProgressState,
} from "@/features/workspace-overview/components/project-progress-card";
import { POSTER_MAX_BYTES, nextStepCopy } from "@/features/workspace-overview/progress";
import { formatDateTime, formatRelativeTime } from "@/lib/i18n/formatters";
import { useAssetMedia } from "@/lib/media/use-asset-media";
import { useObjectUrl } from "@/lib/media/use-object-url";

interface OverviewHeroProps {
  project: ProjectListItem;
  state: ProgressState;
  /** Scenes in the project, once its shots loaded. */
  sceneCount: number | null;
  /** Items in the project's "Needs you" list, once every source loaded. */
  attentionCount: number | null;
  /** Queued or running tasks, from the same queue read as the list; null while unknown. */
  generating: number | null;
}

function usePoster(assetId: string | null) {
  const poster = useAssetMedia(assetId, POSTER_MAX_BYTES, {
    enabled: Boolean(assetId),
    gcTime: 30_000,
  });
  return useObjectUrl(poster.data?.type.startsWith("image/") ? poster.data : undefined);
}

/**
 * Light from the hero poster behind the whole page. Render it as the first child of the page's
 * `relative isolate` container; it shares the hero's cached frame, so it downloads nothing.
 */
export function OverviewAmbient({ assetId }: { assetId: string | null }) {
  const url = usePoster(assetId);
  return (
    <AmbientBackdrop
      src={url}
      className="fixed inset-0 [mask-image:radial-gradient(120%_75%_at_50%_0%,black,transparent)]"
    />
  );
}

/**
 * The project to continue (most recently updated), on its own poster frame: format, size,
 * the next step as the primary action, and the counts behind it.
 */
export function OverviewHero({
  project,
  state,
  sceneCount,
  attentionCount,
  generating,
}: OverviewHeroProps) {
  const { t } = useTranslation("workspace-overview");
  const ready = state.status === "ready" ? state : null;
  const posterUrl = usePoster(ready?.posterAssetId ?? null);

  return (
    <section
      aria-labelledby="overview-hero-heading"
      data-testid="overview-hero"
      className="relative isolate overflow-hidden rounded-3xl border border-border bg-[var(--media-well)] text-white"
    >
      {posterUrl && (
        <img
          src={posterUrl}
          alt=""
          aria-hidden="true"
          draggable={false}
          className="absolute inset-0 -z-10 size-full object-cover"
        />
      )}
      <div
        className="absolute inset-0 -z-10 bg-linear-to-r from-black/85 via-black/55 to-black/10"
        aria-hidden="true"
      />

      <div className="flex min-h-80 flex-col justify-end gap-6 p-6 sm:p-10 lg:min-h-[26rem] lg:flex-row lg:items-end lg:justify-between">
        <div className="max-w-2xl min-w-0">
          <p className="font-mono text-xs tracking-widest text-white/60 uppercase">
            <time
              dateTime={project.last_activity_at}
              title={formatDateTime(project.last_activity_at)}
            >
              {t("hero.eyebrow", { time: formatRelativeTime(project.last_activity_at) })}
            </time>
          </p>
          <h2
            id="overview-hero-heading"
            className="mt-2 text-4xl font-semibold tracking-tight break-words sm:text-6xl"
          >
            {project.name}
          </h2>
          <p className="mt-3 text-sm text-white/75 sm:text-base">
            {ready && sceneCount !== null && ready.progress.total > 0
              ? t("hero.summary", {
                  aspect: project.aspect_ratio,
                  fps: project.fps,
                  scenes: sceneCount,
                  shots: ready.progress.total,
                })
              : t("hero.format", { aspect: project.aspect_ratio, fps: project.fps })}{" "}
            {ready && t("hero.nextStep", { step: nextStepCopy(ready.nextStep).title })}
          </p>

          {state.status === "loading" && (
            <p role="status" className="mt-5 flex items-center gap-2 text-sm text-white/70">
              <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
              {t("checkingProgress")}
            </p>
          )}
          {state.status === "error" && (
            <div role="alert" className="mt-5 flex flex-wrap items-center gap-3 text-sm">
              <p className="flex items-start gap-2 text-white/80">
                <AlertCircle
                  className="mt-0.5 size-4 shrink-0 text-destructive"
                  aria-hidden="true"
                />
                {state.message}
              </p>
              <Button
                variant="outline"
                size="sm"
                className="rounded-full border-white/25 bg-white/10 text-white hover:bg-white/20"
                aria-label={t("retryProgress", { name: project.name })}
                onClick={state.onRetry}
              >
                <RefreshCw aria-hidden="true" />
                {t("common:actions.retry", { defaultValue: "Retry" })}
              </Button>
            </div>
          )}
          {ready && (
            <div className="mt-6 flex flex-wrap gap-2.5">
              <NextStepLink
                projectId={project.id}
                step={ready.nextStep}
                className="inline-flex h-10 items-center gap-2 rounded-full bg-white px-5 text-sm font-semibold text-zinc-950 hover:bg-white/90 focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-black focus-visible:outline-none"
              >
                {nextStepCopy(ready.nextStep).action}
                <ArrowRight className="size-4" aria-hidden="true" />
              </NextStepLink>
              {ready.progress.total > 0 && (
                <Link
                  to="/projects/$projectId/$module"
                  params={{ projectId: project.id, module: "shot-board" }}
                  search={{ layout: "board" }}
                  className="inline-flex h-10 items-center rounded-full border border-white/25 bg-white/10 px-5 text-sm font-medium text-white backdrop-blur hover:bg-white/20 focus-visible:ring-2 focus-visible:ring-white focus-visible:outline-none"
                >
                  {t("hero.openStoryboard")}
                </Link>
              )}
            </div>
          )}
        </div>

        {ready && ready.progress.total > 0 && (
          <dl className="grid shrink-0 grid-cols-3 gap-2.5">
            <HeroStat label={t("hero.stats.withTake")}>
              {ready.progress.withTake}
              <span className="text-sm font-normal text-white/60">
                {" "}
                {t("hero.stats.ofShots", { total: ready.progress.total })}
              </span>
            </HeroStat>
            <HeroStat label={t("hero.stats.generating")}>{generating ?? "—"}</HeroStat>
            <HeroStat label={t("hero.stats.needsYou")}>{attentionCount ?? "—"}</HeroStat>
          </dl>
        )}
      </div>
    </section>
  );
}

function HeroStat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 rounded-2xl border border-white/15 bg-black/40 px-3 py-3 backdrop-blur-md sm:px-4 lg:min-w-32">
      <dt className="font-mono text-xs tracking-wider break-words text-white/60 uppercase">
        {label}
      </dt>
      <dd className="mt-1 text-2xl font-semibold tabular-nums">{children}</dd>
    </div>
  );
}
