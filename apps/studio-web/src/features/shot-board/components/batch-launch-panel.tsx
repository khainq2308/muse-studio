import { AlertTriangle, LoaderCircle, OctagonAlert, Rocket } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { QueueMonitorLink } from "@/features/shot-board/components/queue-monitor-link";
import {
  batchTargetShots,
  buildBatchLaunchRequest,
  isMockConnection,
  shotGenerationLabel,
  shotLabel,
  shotLintBlockers,
  type BatchLaunchRequest,
  type BatchLaunchResult,
  type BatchScope,
  type Connection,
  type ProjectShot,
} from "@/features/shot-board/state";
import i18n from "@/lib/i18n";
import { cn } from "@/lib/utils";

interface BatchLaunchPanelProps {
  projectId: string;
  shots: readonly ProjectShot[];
  sceneIds: readonly string[];
  connection: Connection | undefined;
  modelId: string;
  /** Batch launch renders video only; an image model must not be sent as a video model. */
  taskType: "video" | "image";
  isLaunching: boolean;
  result: BatchLaunchResult | null;
  errorMessage: string | null;
  onLaunch: (request: BatchLaunchRequest) => void;
}

const controlClass = cn(
  "block w-full rounded-md border border-input bg-background px-3 py-2 text-sm",
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
  "disabled:cursor-not-allowed disabled:opacity-60",
);

export function BatchLaunchPanel({
  projectId,
  shots,
  sceneIds,
  connection,
  modelId,
  taskType,
  isLaunching,
  result,
  errorMessage,
  onLaunch,
}: BatchLaunchPanelProps) {
  const { t } = useTranslation("shot-board");
  const idPrefix = useId();
  const [sceneId, setSceneId] = useState("");
  const [runAll, setRunAll] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [runAllAcknowledged, setRunAllAcknowledged] = useState(false);
  const keepButton = useRef<HTMLButtonElement | null>(null);
  const launchButton = useRef<HTMLButtonElement | null>(null);
  const wasConfirming = useRef(false);

  const scope: BatchScope = sceneId ? { kind: "scene", sceneId } : { kind: "project" };
  const targetCount = batchTargetShots(shots, scope).length;
  const trimmedModel = modelId.trim();
  const blockedReason = !connection
    ? t("batch.noConnection")
    : taskType !== "video"
      ? t("batch.notVideo")
      : !trimmedModel
        ? t("batch.noModel")
        : targetCount === 0
          ? t("batch.noShots")
          : null;

  useEffect(() => {
    if (confirming) keepButton.current?.focus();
    else if (wasConfirming.current) launchButton.current?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);

  const closeConfirmation = () => {
    setConfirming(false);
    setRunAllAcknowledged(false);
  };

  const confirmLaunch = () => {
    if (!connection || blockedReason || (runAll && !runAllAcknowledged)) return;
    onLaunch(
      buildBatchLaunchRequest({
        connectionId: connection.id,
        modelId: trimmedModel,
        scope,
        onlyChanged: !runAll,
      }),
    );
    closeConfirmation();
  };

  return (
    <section
      aria-labelledby={`${idPrefix}-heading`}
      data-testid="batch-launch-panel"
      className="space-y-4 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h3 id={`${idPrefix}-heading`} className="font-semibold">
            {t("batch.title")}
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">{t("batch.description")}</p>
        </div>
        <QueueMonitorLink projectId={projectId} label={t("batch.trackProgress")} />
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-1">
          <label htmlFor={`${idPrefix}-scope`} className="text-sm font-medium">
            {t("batch.scope")}
          </label>
          <select
            id={`${idPrefix}-scope`}
            value={sceneId}
            disabled={isLaunching || confirming}
            onChange={(event) => setSceneId(event.target.value)}
            className={controlClass}
          >
            <option value="">{t("batch.allShots", { count: shots.length })}</option>
            {sceneIds.map((id) => (
              <option key={id} value={id}>
                {t("batch.sceneOption", {
                  scene: id,
                  count: batchTargetShots(shots, { kind: "scene", sceneId: id }).length,
                })}
              </option>
            ))}
          </select>
        </div>
        <div className="flex items-start gap-2 pt-1 md:pt-7">
          <input
            id={`${idPrefix}-run-all`}
            type="checkbox"
            checked={runAll}
            disabled={isLaunching || confirming}
            onChange={(event) => setRunAll(event.target.checked)}
            className="mt-0.5 size-4 accent-primary"
          />
          <label htmlFor={`${idPrefix}-run-all`} className="text-sm">
            <span className="font-medium">{t("batch.runAll")}</span>
            <span className="block text-xs text-muted-foreground">{t("batch.runAllHint")}</span>
          </label>
        </div>
      </div>

      {blockedReason && <p className="text-sm text-muted-foreground">{blockedReason}</p>}

      {!confirming && (
        <Button
          type="button"
          ref={launchButton}
          disabled={Boolean(blockedReason) || isLaunching}
          aria-haspopup="dialog"
          onClick={() => setConfirming(true)}
        >
          {isLaunching ? (
            <LoaderCircle className="animate-spin" aria-hidden="true" />
          ) : (
            <Rocket aria-hidden="true" />
          )}
          {isLaunching ? t("batch.launching") : t("batch.launch")}
        </Button>
      )}

      {confirming && connection && (
        <div
          role="alertdialog"
          aria-labelledby={`${idPrefix}-confirm-title`}
          aria-describedby={`${idPrefix}-confirm-body`}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            closeConfirmation();
          }}
          className="space-y-3 rounded-lg border border-warning/40 bg-warning/5 p-4"
        >
          <p id={`${idPrefix}-confirm-title`} className="font-semibold">
            {t("batch.confirmTitle", { count: targetCount })}
          </p>
          <div id={`${idPrefix}-confirm-body`} className="space-y-1 text-sm">
            <p>
              {t("confirm.connection")} <span className="font-medium">{connection.name}</span> ·{" "}
              {isMockConnection(connection)
                ? t("confirm.mockCost")
                : t("confirm.liveCost", { provider: connection.provider_type })}
            </p>
            <p>
              {t("confirm.model")} <span className="break-all font-medium">{trimmedModel}</span> ·{" "}
              {t("batch.scopeLabel")}{" "}
              {scope.kind === "scene"
                ? t("batch.scopeScene", { scene: scope.sceneId })
                : t("batch.scopeAll")}
            </p>
            <p>{runAll ? t("batch.runAllNote", { count: targetCount }) : t("batch.skipNote")}</p>
          </div>
          {runAll && (
            <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3">
              <input
                id={`${idPrefix}-run-all-ack`}
                type="checkbox"
                checked={runAllAcknowledged}
                onChange={(event) => setRunAllAcknowledged(event.target.checked)}
                className="mt-0.5 size-4 accent-primary"
              />
              <label htmlFor={`${idPrefix}-run-all-ack`} className="text-sm">
                {t("batch.acknowledge", { count: targetCount })}
              </label>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              onClick={confirmLaunch}
              disabled={isLaunching || (runAll && !runAllAcknowledged)}
            >
              {t("batch.confirm")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              ref={keepButton}
              onClick={closeConfirmation}
            >
              {t("batch.keepEditing")}
            </Button>
          </div>
        </div>
      )}

      {errorMessage && (
        <p
          role="alert"
          className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
        >
          {errorMessage}
        </p>
      )}

      {result && <BatchLaunchResultView result={result} shots={shots} projectId={projectId} />}
    </section>
  );
}

function blockedShotReason(shot: ProjectShot | undefined): string {
  if (!shot) return i18n.t("shot-board:batchResult.shotNotFound");
  const blockers = shotLintBlockers(shot.lint_report);
  if (blockers.length > 0) {
    return blockers
      .map((issue) =>
        i18n.t("shot-board:batchResult.lintBlocker", { code: issue.code, message: issue.message }),
      )
      .join("; ");
  }
  if (
    shot.generation_state === "blocked_reference" ||
    shot.generation_state === "blocked_upstream_frame"
  ) {
    return shotGenerationLabel(shot.generation_state);
  }
  return i18n.t("shot-board:batchResult.noReason", {
    state: shotGenerationLabel(shot.generation_state),
  });
}

interface BatchLaunchResultViewProps {
  result: BatchLaunchResult;
  shots: readonly ProjectShot[];
  projectId: string;
}

export function BatchLaunchResultView({ result, shots, projectId }: BatchLaunchResultViewProps) {
  const { t } = useTranslation("shot-board");
  const shotsById = new Map(shots.map((shot) => [shot.id, shot]));
  const describeShot = (shotId: string) => {
    const shot = shotsById.get(shotId);
    return shot ? shotLabel(shot) : shotId;
  };
  const warnings = result.warnings ?? [];

  return (
    <section
      aria-label={t("batchResult.region")}
      data-testid="batch-launch-result"
      className="space-y-3 border-t border-border pt-4"
    >
      <p role="status" className="text-sm font-medium break-words">
        {t("batchResult.summary", {
          id: result.batch_id,
          queued: result.enqueued_count,
          skipped: result.skipped_unchanged_count,
          blocked: result.blocked_count,
          count: result.total_shots,
        })}
      </p>

      {warnings.map((warning, index) => (
        <div
          key={`${warning.code}:${index}`}
          data-testid="batch-warning"
          data-code={warning.code}
          className="space-y-2 rounded-md border border-warning/40 bg-warning/5 p-3 text-sm"
        >
          <p className="flex items-center gap-2 font-semibold text-warning">
            <AlertTriangle className="size-4" aria-hidden="true" />
            {warning.code === "frame_chain_continuity_not_guaranteed"
              ? t("batchResult.frameChainWarning")
              : warning.code}
          </p>
          <p className="break-words">{warning.message}</p>
          {warning.shot_ids.length > 0 && (
            <div>
              <p className="text-xs text-muted-foreground">{t("batchResult.affected")}</p>
              <ul className="mt-1 list-inside list-disc text-sm">
                {warning.shot_ids.map((shotId) => (
                  <li key={shotId} className="break-all">
                    {describeShot(shotId)}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      ))}

      {result.blocked_shot_ids.length > 0 && (
        <div
          data-testid="batch-blocked-shots"
          className="space-y-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm"
        >
          <p className="flex items-center gap-2 font-semibold text-destructive">
            <OctagonAlert className="size-4" aria-hidden="true" />
            {t("batchResult.blockedShots")}
          </p>
          <ul className="space-y-1">
            {result.blocked_shot_ids.map((shotId) => (
              <li key={shotId} className="break-words">
                <span className="font-medium">{describeShot(shotId)}</span>:{" "}
                {blockedShotReason(shotsById.get(shotId))}
              </li>
            ))}
          </ul>
        </div>
      )}

      {result.skipped_shot_ids.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {t("batchResult.skipped")} {result.skipped_shot_ids.map(describeShot).join(", ")}
        </p>
      )}

      <QueueMonitorLink projectId={projectId} label={t("batchResult.follow")} />
    </section>
  );
}
