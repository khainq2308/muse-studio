import { ImageIcon, LoaderCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { TakeMedia } from "@/components/shared/take-media";
import {
  isReferenceImageJobFinished,
  type ReferenceImageJob,
} from "@/entities/reference-image/state";
import type { ProjectShot } from "@/entities/shot/api";
import type { StoryBibleEntity } from "@/entities/story-bible/api";
import { setJobTarget } from "@/entities/story-bible/set-target";
import { cn } from "@/lib/utils";

const FRAME_MAX_BYTES = 20 * 1024 * 1024;

/** Recent finished jobs shown under the running ones. */
const RECENT_FINISHED = 12;

interface ImageJobListProps {
  jobs: readonly ReferenceImageJob[];
  shots: ReadonlyMap<string, ProjectShot>;
  /** Story Bible entries by entry id (the target of a reference job). */
  entries: ReadonlyMap<string, StoryBibleEntity>;
}

/**
 * Image jobs of the project (shot first frames, Story Bible references), named by what they are
 * for. They share the gateway account with videos, so they belong in the queue. Running jobs
 * first, then the most recent finished ones; answers to a declined image are given where the
 * image is used (Storyboard, Story Bible).
 */
export function ImageJobList({ jobs, shots, entries }: ImageJobListProps) {
  const { t } = useTranslation("queue-monitor");
  const active = jobs.filter((job) => !isReferenceImageJobFinished(job));
  // Finished jobs: only the newest per target, so repeated retries of one shot show once.
  // Keyed by kind too: a location's floor plan and its reference images share the entry id.
  const targetKey = (job: ReferenceImageJob) => `${job.target_kind}:${job.target_id}`;
  const seen = new Set(active.map(targetKey));
  const finished = jobs
    .filter((job) => isReferenceImageJobFinished(job))
    .filter((job) => (seen.has(targetKey(job)) ? false : (seen.add(targetKey(job)), true)))
    .slice(0, RECENT_FINISHED);
  const rows = [...active, ...finished];
  if (rows.length === 0) {
    return <p className="px-1 text-sm text-muted-foreground">{t("images.empty")}</p>;
  }
  return (
    <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3" data-testid="image-job-list">
      {rows.map((job) => {
        const shot = job.target_kind === "shot_first_frame" ? shots.get(job.target_id) : undefined;
        const entry =
          job.target_kind === "bible_entry" || job.target_kind === "set_plan"
            ? entries.get(job.target_id)
            : undefined;
        const camera =
          job.target_kind === "set_view" ? setJobTarget(job, [...entries.values()]) : undefined;
        const name = shot
          ? t("task.shotTitle", { number: shot.sequence_index, title: shot.title || shot.id })
          : (entry?.display_name ?? camera?.entry.display_name ?? job.target_id);
        const kind =
          job.target_kind === "shot_first_frame"
            ? t("images.firstFrame")
            : job.target_kind === "set_plan"
              ? t("images.setPlan")
              : job.target_kind === "set_view"
                ? t("images.setView", { label: camera?.cameraLabel ?? "" })
                : t("images.reference");
        const running = !isReferenceImageJobFinished(job);
        // A failed first frame on a shot that still has one (usually a failed regeneration) did
        // not break the shot: the frame it has is kept. Say both, and show that frame.
        const keptFrame =
          !running && job.state !== "succeeded" && Boolean(shot?.first_frame_asset_id);
        const thumbnail = job.result_asset_id ?? (keptFrame ? shot?.first_frame_asset_id : null);
        const state = keptFrame
          ? t("images.failedKeptFrame")
          : job.stale
            ? t("images.stale")
            : running
              ? job.state === "awaiting_input"
                ? t("images.asking")
                : job.state === "running"
                  ? t("images.running")
                  : t("images.queued")
              : job.state === "succeeded"
                ? t("images.succeeded")
                : job.question
                  ? t("images.declined")
                  : t("images.failed");
        return (
          <li
            key={job.id}
            className="flex min-w-0 items-center gap-3 rounded-xl border border-border bg-[var(--glass-strong)] p-2"
          >
            <span className="relative flex h-12 w-20 shrink-0 items-center justify-center overflow-hidden rounded-md bg-media-well">
              {thumbnail ? (
                <TakeMedia
                  assetId={thumbnail}
                  label={name}
                  maxBytes={FRAME_MAX_BYTES}
                  variant="cover"
                />
              ) : running ? (
                <LoaderCircle
                  className={cn(
                    "size-4 text-muted-foreground",
                    job.state === "running" && "animate-spin text-info",
                  )}
                  aria-hidden="true"
                />
              ) : (
                <ImageIcon className="size-4 text-muted-foreground" aria-hidden="true" />
              )}
            </span>
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium" title={name}>
                {name}
              </span>
              <span className="block truncate text-xs text-muted-foreground">
                {kind}
                {" · "}
                <span
                  className={cn(
                    keptFrame && "text-warning",
                    !keptFrame && job.state === "failed" && "text-destructive",
                    !keptFrame && job.question && "text-warning",
                    job.state === "succeeded" && "text-success",
                  )}
                  title={job.error_message ?? undefined}
                >
                  {state}
                </span>
              </span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
