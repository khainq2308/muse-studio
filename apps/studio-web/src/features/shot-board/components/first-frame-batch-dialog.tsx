import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ImagePlus, LoaderCircle, TriangleAlert } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useConnections } from "@/entities/connection/api";
import { DEFAULT_IMAGE_MODEL, isReferenceImageJobFinished } from "@/entities/reference-image/state";
import { useFirstFrameJobs, useStartFirstFrameBatch } from "@/features/shot-board/api";
import type { ProjectShot } from "@/features/shot-board/state";
import { actionErrorMessage } from "@/lib/api/errors";
import { queryKeys } from "@/lib/api/queryKeys";
import { useSessionStore } from "@/lib/stores/session-store";

interface FirstFrameBatchDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  shots: readonly ProjectShot[];
  /** The connection chosen in the generation settings, preselected when it can render images. */
  preferredConnectionId: string;
}

const fieldClass =
  "block w-full rounded-lg border border-input bg-background px-3 py-2 text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

function isChained(shot: ProjectShot): boolean {
  return shot.continuity_mode === "frame_chain" && Boolean(shot.previous_shot_id);
}

/**
 * Generates the first frame of many shots (ADR-020): counts what will be rendered, confirms the
 * image cost, then follows the batch the worker renders one image at a time. Stays mounted while
 * closed, so reopening it shows the progress of the batch it started.
 */
export function FirstFrameBatchDialog({
  open,
  onOpenChange,
  projectId,
  shots,
  preferredConnectionId,
}: FirstFrameBatchDialogProps) {
  const { t } = useTranslation("shot-board");
  const idPrefix = useId();
  const queryClient = useQueryClient();
  const adminToken = useSessionStore((state) => state.adminToken);
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const connections = useConnections();
  const start = useStartFirstFrameBatch(projectId);
  const [connectionId, setConnectionId] = useState("");
  const [modelId, setModelId] = useState(DEFAULT_IMAGE_MODEL);
  const [regenerateExisting, setRegenerateExisting] = useState(false);

  const imageConnections = useMemo(
    () => (connections.data ?? []).filter((c) => c.provider_type === "muse2api" && c.enabled),
    [connections.data],
  );
  const selectedConnection =
    (imageConnections.some((c) => c.id === connectionId) && connectionId) ||
    (imageConnections.some((c) => c.id === preferredConnectionId) && preferredConnectionId) ||
    imageConnections[0]?.id ||
    "";

  const counts = useMemo(() => {
    const chained = shots.filter(isChained).length;
    const withFrame = shots.filter((s) => !isChained(s) && s.first_frame_asset_id).length;
    return { chained, withFrame, missing: shots.length - chained - withFrame };
  }, [shots]);
  const toRender = counts.missing + (regenerateExisting ? counts.withFrame : 0);

  const batch = start.data;
  const batchIds = useMemo(() => new Set(batch?.jobs.map((job) => job.id) ?? []), [batch]);
  const jobsQuery = useFirstFrameJobs(projectId, batchIds.size > 0);
  const batchJobs = useMemo(() => {
    const latest = new Map((jobsQuery.data?.items ?? []).map((job) => [job.id, job]));
    return (batch?.jobs ?? []).map((job) => latest.get(job.id) ?? job);
  }, [batch, jobsQuery.data]);
  const progress = useMemo(
    () => ({
      done: batchJobs.filter((job) => job.state === "succeeded").length,
      failed: batchJobs.filter((job) => job.state === "failed"),
      stale: batchJobs.filter(
        (job) => job.stale && (job.state === "queued" || job.state === "running"),
      ).length,
      active: batchJobs.filter((job) => !isReferenceImageJobFinished(job)).length,
    }),
    [batchJobs],
  );
  const running = batchIds.size > 0 && progress.active > 0;
  const shotTitle = (shotId: string) => shots.find((s) => s.id === shotId)?.title ?? shotId;

  // Refresh the shots each time another first frame lands, so thumbnails follow the batch.
  const seenDone = useRef(0);
  useEffect(() => {
    if (progress.done === seenDone.current) return;
    seenDone.current = progress.done;
    void queryClient.invalidateQueries({
      queryKey: queryKeys.projectShots(sessionVersion, projectId),
    });
  }, [progress.done, projectId, queryClient, sessionVersion]);

  const begin = () => {
    seenDone.current = 0;
    start.mutate({
      connection_id: selectedConnection,
      model_id: modelId.trim() || DEFAULT_IMAGE_MODEL,
      only_missing: !regenerateExisting,
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl"
        data-testid="first-frame-batch"
      >
        <DialogTitle className="flex items-center gap-2">
          <ImagePlus className="size-4 text-primary" aria-hidden="true" />
          {t("firstFrameBatch.title")}
        </DialogTitle>
        <DialogDescription className="text-xs">{t("firstFrameBatch.intro")}</DialogDescription>

        {!batch ? (
          <div className="space-y-4 text-sm">
            <ul className="grid gap-1.5 text-xs" data-testid="first-frame-batch-counts">
              <li>{t("firstFrameBatch.countMissing", { count: counts.missing })}</li>
              <li className="text-muted-foreground">
                {t("firstFrameBatch.countWithFrame", { count: counts.withFrame })}
              </li>
              <li className="text-muted-foreground">
                {t("firstFrameBatch.countChained", { count: counts.chained })}
              </li>
            </ul>
            {counts.withFrame > 0 && (
              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={regenerateExisting}
                  disabled={start.isPending}
                  onChange={(event) => setRegenerateExisting(event.target.checked)}
                />
                {t("firstFrameBatch.regenerateExisting", { count: counts.withFrame })}
              </label>
            )}
            {connections.isSuccess && imageConnections.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t("firstFrameBatch.noConnection")}</p>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor={`${idPrefix}-conn`} className="text-xs font-medium">
                    {t("firstFrameBatch.connection")}
                  </label>
                  <select
                    id={`${idPrefix}-conn`}
                    className={fieldClass}
                    value={selectedConnection}
                    disabled={!connections.isSuccess || start.isPending}
                    onChange={(event) => setConnectionId(event.target.value)}
                  >
                    {imageConnections.map((connection) => (
                      <option key={connection.id} value={connection.id}>
                        {connection.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="space-y-1">
                  <label htmlFor={`${idPrefix}-model`} className="text-xs font-medium">
                    {t("firstFrameBatch.model")}
                  </label>
                  <input
                    id={`${idPrefix}-model`}
                    className={fieldClass}
                    value={modelId}
                    maxLength={128}
                    disabled={start.isPending}
                    onChange={(event) => setModelId(event.target.value)}
                  />
                </div>
              </div>
            )}
            <p className="flex items-start gap-2 rounded-md border border-border bg-secondary p-2.5 text-xs">
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden="true" />
              {t("firstFrameBatch.cost", { count: toRender })}
            </p>
            {start.error && (
              <p role="alert" className="text-xs text-destructive">
                {actionErrorMessage(start.error, adminToken, t("firstFrameBatch.action"))}
              </p>
            )}
            <div className="flex justify-end">
              <Button
                type="button"
                disabled={toRender === 0 || !selectedConnection || start.isPending}
                onClick={begin}
              >
                {start.isPending ? (
                  <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                ) : (
                  <ImagePlus className="size-4" aria-hidden="true" />
                )}
                {t("firstFrameBatch.start", { count: toRender })}
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3 text-sm" data-testid="first-frame-batch-progress">
            <p role="status" className="flex items-center gap-2">
              {running ? (
                <LoaderCircle className="size-4 animate-spin text-primary" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="size-4 text-success" aria-hidden="true" />
              )}
              {t("firstFrameBatch.progress", {
                done: progress.done,
                total: batchJobs.length,
                failed: progress.failed.length,
              })}
            </p>
            {batch.skipped.length > 0 && (
              <p className="text-xs text-muted-foreground">
                {t("firstFrameBatch.skipped", {
                  chained: batch.skipped.filter((s) => s.reason === "chained").length,
                  withFrame: batch.skipped.filter((s) => s.reason === "has_first_frame").length,
                  running: batch.skipped.filter((s) => s.reason === "job_running").length,
                })}
              </p>
            )}
            {progress.stale > 0 && (
              <p role="alert" className="text-xs text-warning">
                {t("firstFrameBatch.stale", { count: progress.stale })}
              </p>
            )}
            {jobsQuery.isError && (
              <p role="alert" className="text-xs text-destructive">
                {t("firstFrameBatch.pollFailed")}{" "}
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => void jobsQuery.refetch()}
                >
                  {t("firstFrameBatch.refresh")}
                </Button>
              </p>
            )}
            {progress.failed.length > 0 && (
              <ul className="space-y-1 text-xs" data-testid="first-frame-batch-failed">
                {progress.failed.map((job) => (
                  <li key={job.id} className="text-destructive">
                    <span className="font-medium">{shotTitle(job.target_id)}</span>:{" "}
                    {job.error_message}
                  </li>
                ))}
              </ul>
            )}
            {!running && (
              <div className="flex justify-end">
                <Button type="button" variant="outline" onClick={() => start.reset()}>
                  {t("firstFrameBatch.newBatch")}
                </Button>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
