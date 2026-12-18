import type { StoryBibleEntity } from "@/entities/story-bible/api";
import { locationSet, shotCamera } from "@/entities/story-bible/set-target";
import { CheckCircle2, ImagePlus, LoaderCircle, RotateCcw, TriangleAlert } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import {
  LiveQuestionReply,
  ProviderQuestionReply,
} from "@/components/shared/provider-question-reply";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useConnections } from "@/entities/connection/api";
import { useStartShotFirstFrameImage } from "@/entities/reference-image/api";
import {
  isReferenceImageJobRetrying,
  DEFAULT_IMAGE_MODEL,
  withDirectorNote,
  type ReferenceImageJob,
} from "@/entities/reference-image/state";
import { useStartFirstFrameBatch } from "@/features/shot-board/api";
import type { FirstFrameBatchProgress } from "@/features/shot-board/first-frame-activity";
import type { ProjectShot } from "@/features/shot-board/state";
import { ApiError } from "@/lib/api/client";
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
  /** The newest batch as the server reports it (survives a reload). */
  batch: FirstFrameBatchProgress | null;
  /** The jobs list could not be refreshed. */
  progressError: boolean;
  onRefreshProgress: () => void;
  /** Story Bible entries by code, to say which shots lack a set camera. */
  entities?: ReadonlyMap<string, StoryBibleEntity>;
  /** Shots picked on the storyboard: the batch covers only these. */
  selectedShotIds?: readonly string[];
  /** Called once the server started a batch from this dialog (not for a retry). */
  onStarted?: () => void;
}

const fieldClass =
  "block w-full rounded-lg border border-input bg-background px-3 py-2 text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

function isChained(shot: ProjectShot): boolean {
  return shot.continuity_mode === "frame_chain" && Boolean(shot.previous_shot_id);
}

/**
 * Generates the first frame of many shots (ADR-020): counts what will be rendered, confirms the
 * image cost, then shows the newest batch the worker renders one image at a time. The progress
 * comes from the server, so it is still there after closing the dialog or reloading the page.
 */
export function FirstFrameBatchDialog({
  open,
  onOpenChange,
  projectId,
  shots: allShots,
  preferredConnectionId,
  batch,
  progressError,
  onRefreshProgress,
  entities,
  selectedShotIds,
  onStarted,
}: FirstFrameBatchDialogProps) {
  const picked = selectedShotIds && selectedShotIds.length > 0 ? selectedShotIds : null;
  const shots = useMemo(() => {
    if (!picked) return allShots;
    const ids = new Set(picked);
    return allShots.filter((shot) => ids.has(shot.id));
  }, [allShots, picked]);
  const { t } = useTranslation("shot-board");
  const idPrefix = useId();
  const adminToken = useSessionStore((state) => state.adminToken);
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  // Answers to a declined image start a single job for that shot.
  const answer = useStartShotFirstFrameImage(projectId);
  const [answeredJobIds, setAnsweredJobIds] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (!answer.data) return;
    void queryClient.invalidateQueries({
      queryKey: queryKeys.referenceImageJobs(sessionVersion, projectId, "shot_first_frame"),
    });
  }, [answer.data, projectId, queryClient, sessionVersion]);
  const reply = (job: ReferenceImageJob, note: string | null) => {
    setAnsweredJobIds((current) => new Set(current).add(job.id));
    answer.mutate(job.target_id, {
      connection_id: job.connection_id,
      model_id: job.model_id,
      prompt: note ? withDirectorNote(job.prompt, note) : null,
    });
  };
  const connections = useConnections();
  const start = useStartFirstFrameBatch(projectId);
  const [connectionId, setConnectionId] = useState("");
  const [modelId, setModelId] = useState(DEFAULT_IMAGE_MODEL);
  const [regenerateExisting, setRegenerateExisting] = useState(false);
  /** A finished batch the user put aside with "New batch". */
  const [dismissedBatchId, setDismissedBatchId] = useState<string | null>(null);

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

  // Opened for picked shots, a finished batch from before is not what the user asked about: show
  // only a running batch or the one started from this dialog.
  // Opened again for other picked shots, the dialog starts over instead of showing the batch it
  // started for the previous pick.
  const pickKey = picked ? picked.join(",") : "";
  const { reset: resetStart } = start;
  const lastPickKey = useRef(pickKey);
  useEffect(() => {
    if (!open || pickKey === lastPickKey.current) return;
    lastPickKey.current = pickKey;
    resetStart();
  }, [open, pickKey, resetStart]);
  // A batch started with "Create" (not a retry of failed images) reports back once.
  const startedFromDialog = useRef(false);
  const startedBatchId = start.data?.batch_id ?? null;
  useEffect(() => {
    if (!startedBatchId || !startedFromDialog.current) return;
    startedFromDialog.current = false;
    onStarted?.();
  }, [startedBatchId, onStarted]);
  const shown =
    batch &&
    (batch.active > 0 ||
      batch.id === start.data?.batch_id ||
      (!picked && batch.id !== dismissedBatchId))
      ? batch
      : null;
  const running = Boolean(shown && shown.active > 0);
  const skipped = start.data && start.data.batch_id === shown?.id ? start.data.skipped : [];
  const nothingToDo = start.data && start.data.batch_id === null ? start.data.skipped : null;
  // Shots about to be drawn whose set camera will not help: none chosen although the location has
  // cameras, or a camera whose view is not approved (only its sentence is sent). A note, not a block.
  const setNotes = useMemo(() => {
    let withoutCamera = 0;
    let unapproved = 0;
    for (const shot of shots) {
      if (isChained(shot) || (shot.first_frame_asset_id && !regenerateExisting)) continue;
      const set = locationSet(entities?.get(shot.location_code.trim()));
      if (set.cameras.length === 0) continue;
      const camera = shotCamera(shot, set);
      if (!camera) withoutCamera += 1;
      else if (!camera.viewApproved) unapproved += 1;
    }
    return { withoutCamera, unapproved };
  }, [entities, regenerateExisting, shots]);
  const shotTitle = (shotId: string) => allShots.find((s) => s.id === shotId)?.title ?? shotId;

  // A retry of failed images keeps the choice its batch was started with.
  const skippedReview = useRef(false);
  const begin = (skipLogicReview = false) => {
    skippedReview.current = skipLogicReview;
    start.mutate({
      connection_id: selectedConnection,
      model_id: modelId.trim() || DEFAULT_IMAGE_MODEL,
      only_missing: !regenerateExisting,
      skip_logic_review: skipLogicReview,
      ...(picked ? { shot_ids: [...picked] } : {}),
    });
    startedFromDialog.current = true;
  };
  // Production gate: the server refuses first frames until the script's logic review is current
  // and free of blockers; the operator may still draw them on purpose.
  const reviewGate =
    start.error instanceof ApiError && start.error.category?.startsWith("logic_review_")
      ? start.error
      : null;

  // Only the shots whose image failed or stalled, got no newer job since and still have no first
  // frame; each retry spends one image generation per shot. A shot that got a frame another way
  // (drawn elsewhere and attached, or kept from before a "regenerate" batch) is never redrawn
  // from here: replacing a frame is a per-shot decision. The server skips them too.
  const hasFrame = (shotId: string) =>
    Boolean(allShots.find((shot) => shot.id === shotId)?.first_frame_asset_id);
  const retryJobs = shown ? shown.retryable.filter((job) => !hasFrame(job.target_id)) : [];
  const keptFrames = shown ? shown.retryable.length - retryJobs.length : 0;
  const retryFailed = () => {
    if (!shown || retryJobs.length === 0) return;
    start.mutate({
      connection_id: shown.jobs[0]?.connection_id ?? selectedConnection,
      model_id: shown.jobs[0]?.model_id ?? (modelId.trim() || DEFAULT_IMAGE_MODEL),
      shot_ids: retryJobs.map((job) => job.target_id),
      only_missing: true,
      skip_logic_review: skippedReview.current,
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
        {picked && !shown && (
          <p data-testid="first-frame-batch-selection" className="text-sm font-medium">
            {t("firstFrameBatch.selection", { count: picked.length })}
          </p>
        )}

        {!shown ? (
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
            {(setNotes.withoutCamera > 0 || setNotes.unapproved > 0) && (
              <ul
                data-testid="first-frame-batch-set-notes"
                className="space-y-1 rounded-md border border-border bg-secondary/60 p-2.5 text-xs text-muted-foreground"
              >
                {setNotes.withoutCamera > 0 && (
                  <li>{t("firstFrameBatch.withoutCamera", { count: setNotes.withoutCamera })}</li>
                )}
                {setNotes.unapproved > 0 && (
                  <li>{t("firstFrameBatch.unapprovedView", { count: setNotes.unapproved })}</li>
                )}
              </ul>
            )}
            {nothingToDo && (
              <p role="status" className="text-xs text-muted-foreground">
                {t("firstFrameBatch.nothingToDo", { count: nothingToDo.length })}
              </p>
            )}
            {reviewGate ? (
              <div
                role="alert"
                data-testid="first-frame-logic-gate"
                className="space-y-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs"
              >
                <p className="font-medium">{t("firstFrameBatch.logicGate.title")}</p>
                <p className="text-muted-foreground">{reviewGate.message}</p>
                <div className="flex flex-wrap gap-2">
                  <Link
                    to="/projects/$projectId/$module"
                    params={{ projectId, module: "script-studio" }}
                    search={{ view: "script" }}
                    className="inline-flex h-8 items-center rounded-lg border border-border px-3 font-medium hover:bg-accent focus-ring"
                  >
                    {t("firstFrameBatch.logicGate.open")}
                  </Link>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={start.isPending}
                    onClick={() => begin(true)}
                  >
                    {t("firstFrameBatch.logicGate.drawAnyway")}
                  </Button>
                </div>
              </div>
            ) : (
              start.error && (
                <p role="alert" className="text-xs text-destructive">
                  {actionErrorMessage(start.error, adminToken, t("firstFrameBatch.action"))}
                </p>
              )
            )}
            <div className="flex justify-end">
              <Button
                type="button"
                disabled={toRender === 0 || !selectedConnection || start.isPending}
                onClick={() => begin()}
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
                done: shown.done,
                total: shown.jobs.length,
                failed: shown.failed.length,
              })}
            </p>
            {skipped.length > 0 && (
              <p className="text-xs text-muted-foreground">
                {t("firstFrameBatch.skipped", {
                  chained: skipped.filter((s) => s.reason === "chained").length,
                  withFrame: skipped.filter((s) => s.reason === "has_first_frame").length,
                  running: skipped.filter((s) => s.reason === "job_running").length,
                })}
              </p>
            )}
            {shown.stale > 0 && (
              <p role="alert" className="text-xs text-warning">
                {t("firstFrameBatch.stale", { count: shown.stale })}
              </p>
            )}
            {progressError && (
              <p role="alert" className="text-xs text-destructive">
                {t("firstFrameBatch.pollFailed")}{" "}
                <Button type="button" size="sm" variant="ghost" onClick={onRefreshProgress}>
                  {t("firstFrameBatch.refresh")}
                </Button>
              </p>
            )}
            {shown.jobs.some(isReferenceImageJobRetrying) && (
              <ul className="space-y-1.5 text-xs" data-testid="first-frame-batch-retrying">
                {shown.jobs.filter(isReferenceImageJobRetrying).map((job) => (
                  <li key={job.id} className="space-y-0.5">
                    <p className="font-medium">
                      {shotTitle(job.target_id)} · {t("firstFrameBatch.retrying")}
                    </p>
                    <p className="line-clamp-3 text-muted-foreground">{job.question?.text}</p>
                  </li>
                ))}
              </ul>
            )}
            {shown.waiting.length > 0 && (
              <ul className="space-y-2 text-xs" data-testid="first-frame-batch-waiting">
                {shown.waiting.map((job) => (
                  <li key={job.id} className="space-y-1.5">
                    <p className="font-medium">
                      {shotTitle(job.target_id)} · {t("firstFrameBatch.asking")}
                    </p>
                    <LiveQuestionReply projectId={projectId} job={job} />
                  </li>
                ))}
              </ul>
            )}
            {shown.failed.length + shown.stalled.length > 0 && (
              <ul className="space-y-1 text-xs" data-testid="first-frame-batch-failed">
                {[...shown.failed, ...shown.stalled].map((job) => (
                  <li key={job.id} className="space-y-1.5">
                    {job.question &&
                    !answeredJobIds.has(job.id) &&
                    !shots.find((shot) => shot.id === job.target_id)?.first_frame_asset_id ? (
                      <>
                        <p className="font-medium">
                          {shotTitle(job.target_id)} · {t("firstFrameBatch.declined")}
                        </p>
                        <ProviderQuestionReply
                          text={job.question.text}
                          options={job.question.options}
                          busy={answer.isPending}
                          onAnswer={(value) =>
                            reply(job, "choice" in value ? value.choice : value.text)
                          }
                          onSecondary={() => reply(job, null)}
                        />
                      </>
                    ) : (
                      <p className="text-destructive">
                        <span className="font-medium">{shotTitle(job.target_id)}</span>:{" "}
                        {answeredJobIds.has(job.id)
                          ? t("firstFrameBatch.answered")
                          : job.error_message || (job.stale ? t("firstFrameBatch.staleJob") : "")}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {!running && keptFrames > 0 && (
              <p className="text-xs text-muted-foreground" data-testid="first-frame-batch-kept">
                {t("firstFrameBatch.retryKeepsFrames", { count: keptFrames })}
              </p>
            )}
            {!running && (
              <div className="flex flex-wrap justify-end gap-2">
                {retryJobs.length > 0 && (
                  <Button
                    type="button"
                    disabled={start.isPending || !selectedConnection}
                    onClick={retryFailed}
                  >
                    {start.isPending ? (
                      <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <RotateCcw className="size-4" aria-hidden="true" />
                    )}
                    {t("firstFrameBatch.retryFailed", { count: retryJobs.length })}
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setDismissedBatchId(shown.id);
                    start.reset();
                  }}
                >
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
