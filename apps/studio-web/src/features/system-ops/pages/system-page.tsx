import { Activity, RefreshCw, Search, ShieldAlert, Trash2, Upload } from "lucide-react";
import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { DeleteAssetForm } from "@/features/system-ops/components/delete-asset-form";
import { ConfirmActionDialog } from "@/components/shared/confirm-action-dialog";
import { QueryState } from "@/components/shared/query-state";
import { Button } from "@/components/ui/button";
import {
  useCleanupOrphans,
  useMetricsSummary,
  useRestoreBackupZip,
  useScanOrphans,
  useSystemLogs,
  type BackupRestoreResult,
  type OrphanCleanupResult,
  type OrphanScanResult,
} from "@/features/system-ops/api";
import {
  ActionError,
  OrphanFileList,
  RestoreReport,
  CleanupReport,
} from "@/features/system-ops/components/ops-reports";
import {
  MIN_RETENTION_HOURS,
  MAX_RETENTION_HOURS,
  formatBytes,
  parseRetentionHours,
} from "@/features/system-ops/format";
import { actionErrorMessage, authErrorMessage } from "@/lib/api/errors";
import { formatTime } from "@/lib/i18n/formatters";
import { useSessionStore } from "@/lib/stores/session-store";
import { PageHeader } from "@/components/shared/page-header";

/** Workspace-level operations that are not scoped to one project. */
export function SystemPage() {
  const { t } = useTranslation("system-ops");
  const activeAdminToken = useSessionStore((state) => state.adminToken);
  const metricsQuery = useMetricsSummary();
  const logsQuery = useSystemLogs();

  const restoreBackup = useRestoreBackupZip();
  const scanOrphans = useScanOrphans();
  const cleanupOrphans = useCleanupOrphans();

  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [restoreInputKey, setRestoreInputKey] = useState(0);
  const [confirmRestore, setConfirmRestore] = useState(false);
  const restoreError = restoreBackup.isError
    ? actionErrorMessage(restoreBackup.error, activeAdminToken, t("restore.action"))
    : null;
  const [restoreReport, setRestoreReport] = useState<BackupRestoreResult | null>(null);

  const [retentionInput, setRetentionInput] = useState("24");
  const retentionHours = parseRetentionHours(retentionInput);
  const [confirmCleanupDelete, setConfirmCleanupDelete] = useState(false);
  const [scanResult, setScanResult] = useState<OrphanScanResult | null>(null);
  const [dryRunResult, setDryRunResult] = useState<OrphanCleanupResult | null>(null);
  const [cleanupResult, setCleanupResult] = useState<OrphanCleanupResult | null>(null);
  const cleanupError = cleanupOrphans.isError
    ? actionErrorMessage(cleanupOrphans.error, activeAdminToken, t("orphans.cleanupAction"))
    : null;
  // Real deletion is only offered for the exact retention window the operator previewed.
  const canRunRealCleanup =
    retentionHours !== null &&
    dryRunResult !== null &&
    dryRunResult.retention_hours === retentionHours;

  const metrics = metricsQuery.data;
  const logs = logsQuery.data ?? [];

  return (
    <div data-testid="system-page" className="space-y-6">
      <PageHeader
        title={t("system.title")}
        description={t("system.description")}
        actions={
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                void metricsQuery.refetch();
                void logsQuery.refetch();
              }}
            >
              <RefreshCw className="size-4" aria-hidden="true" />
              {t("refresh")}
            </Button>
          </>
        }
      />

      <QueryState
        isLoading={metricsQuery.isPending}
        isError={metricsQuery.isError}
        isEmpty={!metrics}
        hasData={Boolean(metrics)}
        loadingMessage={t("metrics.loading")}
        errorMessage={authErrorMessage(metricsQuery.error, activeAdminToken, t("metrics.resource"))}
        emptyTitle={t("metrics.emptyTitle")}
        emptyDescription={t("metrics.emptyDescription")}
        onRetry={() => void metricsQuery.refetch()}
      >
        {metrics && (
          <section
            aria-label={t("metrics.ariaLabel")}
            className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
          >
            <div className="rounded-2xl border border-border bg-[var(--glass-strong)] p-4">
              <p className="text-xs font-medium text-muted-foreground">
                {t("metrics.storage.title")}
              </p>
              <p className="mt-1 text-lg font-bold">{formatBytes(metrics.storage.total_bytes)}</p>
              <p className="text-xs text-muted-foreground">
                {t("metrics.storage.files", { count: metrics.storage.file_count })} ·{" "}
                {t("metrics.storage.dbAssets", { count: metrics.assets.total })}
              </p>
            </div>
            <div className="rounded-2xl border border-border bg-[var(--glass-strong)] p-4">
              <p className="text-xs font-medium text-muted-foreground">
                {t("metrics.backups.title")}
              </p>
              <p className="mt-1 text-lg font-bold">
                {t("metrics.backups.archives", { count: metrics.backups.total })}
              </p>
              <p className="text-xs text-muted-foreground">
                {t("metrics.backups.totalSize", { size: formatBytes(metrics.backups.total_bytes) })}
              </p>
            </div>
            <div className="rounded-2xl border border-border bg-[var(--glass-strong)] p-4">
              <p className="text-xs font-medium text-muted-foreground">
                {t("metrics.queue.title")}
              </p>
              <p className="mt-1 text-lg font-bold">
                {t("metrics.queue.active", { count: metrics.queue.depth })} ·{" "}
                {t("metrics.queue.exports", { count: metrics.exports.total })}
              </p>
              <p className="text-xs text-muted-foreground">
                {t("metrics.queue.generationTasks", {
                  count: metrics.queue.generation_tasks_total,
                })}
              </p>
            </div>
            <div className="rounded-2xl border border-border bg-[var(--glass-strong)] p-4">
              <p className="text-xs font-medium text-muted-foreground">
                {t("metrics.runtime.title")}
              </p>
              <p className="mt-1 text-lg font-bold">v{metrics.service.version}</p>
              <p className="text-xs text-muted-foreground">
                {t("metrics.runtime.detail", {
                  environment: metrics.service.environment,
                  uptime: Math.round(metrics.service.uptime_seconds),
                })}
              </p>
            </div>
          </section>
        )}
      </QueryState>

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="space-y-6 lg:col-span-7">
          <section aria-label={t("restore.title")} className="space-y-4 glass rounded-3xl p-5">
            <h3 className="flex min-w-0 items-center gap-2 text-base font-semibold">
              <Upload className="size-4 shrink-0 text-primary" aria-hidden="true" />
              <span>{t("restore.title")}</span>
            </h3>
            <form
              aria-label={t("restore.formAria")}
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                if (!restoreFile || restoreBackup.isPending) return;
                // A failure from an earlier attempt must not greet the new confirmation.
                restoreBackup.reset();
                setConfirmRestore(true);
              }}
            >
              <p className="text-xs text-muted-foreground">{t("restore.hint")}</p>
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <input
                  key={restoreInputKey}
                  type="file"
                  aria-label={t("restore.fileLabel")}
                  accept=".zip,application/zip"
                  onChange={(event) => {
                    setRestoreFile(event.target.files?.[0] ?? null);
                    setConfirmRestore(false);
                  }}
                  className="text-xs text-muted-foreground file:mr-3 file:rounded-md file:border file:border-border file:bg-secondary file:px-2.5 file:py-1.5 file:text-xs file:font-medium file:text-foreground"
                />
                <Button
                  type="submit"
                  size="sm"
                  variant="secondary"
                  disabled={!restoreFile || restoreBackup.isPending || confirmRestore}
                >
                  <Upload className="size-3.5" aria-hidden="true" />
                  {restoreBackup.isPending ? t("restore.restoring") : t("restore.submit")}
                </Button>
              </div>
              {confirmRestore && restoreFile && (
                <ConfirmActionDialog
                  title={t("restore.confirmTitle", { filename: restoreFile.name })}
                  confirmLabel={
                    restoreBackup.isPending ? t("restore.restoring") : t("restore.confirmAction")
                  }
                  isSubmitting={restoreBackup.isPending}
                  error={restoreError}
                  onConfirm={() =>
                    restoreBackup.mutate(
                      { file: restoreFile },
                      {
                        onSuccess: (restored) => {
                          setRestoreReport(restored);
                          setRestoreFile(null);
                          setConfirmRestore(false);
                          setRestoreInputKey((key) => key + 1);
                        },
                      },
                    )
                  }
                  onCancel={() => setConfirmRestore(false)}
                >
                  <p>{t("restore.confirmBody")}</p>
                </ConfirmActionDialog>
              )}
              {/* While the confirmation is open the modal shows the error itself. */}
              {restoreError && !(confirmRestore && restoreFile) && (
                <ActionError message={restoreError} />
              )}
              {restoreReport && <RestoreReport restored={restoreReport} />}
            </form>
          </section>

          <section aria-label={t("orphans.ariaLabel")} className="space-y-4 glass rounded-3xl p-5">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-2 text-base font-semibold">
                <ShieldAlert className="size-4 text-warning" aria-hidden="true" />
                {t("orphans.title")}
              </h3>
            </div>
            <p className="text-xs text-muted-foreground">{t("orphans.description")}</p>

            <label className="block space-y-1 text-xs font-medium">
              <span>{t("orphans.retentionLabel")}</span>
              <input
                type="number"
                min={MIN_RETENTION_HOURS}
                max={MAX_RETENTION_HOURS}
                step="any"
                value={retentionInput}
                aria-invalid={retentionHours === null}
                onChange={(event) => {
                  setRetentionInput(event.target.value);
                  // A dry-run preview is only valid for the retention window it was run with.
                  setDryRunResult(null);
                  setConfirmCleanupDelete(false);
                }}
                className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm"
              />
            </label>
            {retentionHours === null && (
              <p role="alert" className="text-xs text-destructive">
                {t("orphans.retentionError", {
                  min: MIN_RETENTION_HOURS,
                  max: MAX_RETENTION_HOURS,
                })}
              </p>
            )}

            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={scanOrphans.isPending || retentionHours === null}
                onClick={() => {
                  if (retentionHours === null) return;
                  scanOrphans.mutate(
                    { retentionHours },
                    { onSuccess: (res) => setScanResult(res) },
                  );
                }}
              >
                <Search className="size-3.5" aria-hidden="true" />
                {t("orphans.scan")}
              </Button>

              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={cleanupOrphans.isPending || retentionHours === null}
                onClick={() => {
                  if (retentionHours === null) return;
                  setConfirmCleanupDelete(false);
                  cleanupOrphans.mutate(
                    { dryRun: true, retentionHours },
                    { onSuccess: (res) => setDryRunResult(res) },
                  );
                }}
              >
                {t("orphans.dryRun")}
              </Button>
            </div>

            <div className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3">
              <p className="text-xs">
                {canRunRealCleanup
                  ? t("orphans.realCleanupReady", {
                      count: dryRunResult.scanned_orphans,
                      hours: retentionHours,
                    })
                  : t("orphans.realCleanupBlocked")}
              </p>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={!canRunRealCleanup || cleanupOrphans.isPending || confirmCleanupDelete}
                onClick={() => {
                  // A failed dry-run or earlier attempt must not greet the new confirmation.
                  cleanupOrphans.reset();
                  setConfirmCleanupDelete(true);
                }}
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                {t("orphans.delete")}
              </Button>
              {confirmCleanupDelete && canRunRealCleanup && (
                <ConfirmActionDialog
                  title={t("orphans.confirmTitle", { hours: retentionHours })}
                  confirmLabel={
                    cleanupOrphans.isPending ? t("deleting") : t("orphans.confirmAction")
                  }
                  destructive
                  isSubmitting={cleanupOrphans.isPending}
                  error={cleanupError}
                  onConfirm={() =>
                    cleanupOrphans.mutate(
                      { dryRun: false, retentionHours },
                      {
                        onSuccess: (res) => {
                          setCleanupResult(res);
                          setDryRunResult(null);
                          setConfirmCleanupDelete(false);
                        },
                      },
                    )
                  }
                  onCancel={() => setConfirmCleanupDelete(false)}
                >
                  <p>
                    <Trans
                      t={t}
                      i18nKey="orphans.confirmBody"
                      values={{ hours: retentionHours }}
                      components={{ code: <code className="font-mono" /> }}
                    />
                  </p>
                </ConfirmActionDialog>
              )}
            </div>

            {scanOrphans.isError && (
              <ActionError
                message={actionErrorMessage(
                  scanOrphans.error,
                  activeAdminToken,
                  t("orphans.scanAction"),
                )}
              />
            )}
            {/* While the confirmation is open the modal shows the error itself. */}
            {cleanupError && !(confirmCleanupDelete && canRunRealCleanup) && (
              <ActionError message={cleanupError} />
            )}

            {scanResult && (
              <div className="rounded-lg border border-border bg-secondary/40 p-3 text-xs">
                <p className="font-semibold">
                  {t("orphans.scanResult", {
                    count: scanResult.count,
                    size: formatBytes(scanResult.total_bytes),
                    hours: scanResult.retention_hours,
                  })}
                </p>
                <OrphanFileList orphans={scanResult.orphans} />
              </div>
            )}

            {dryRunResult && <CleanupReport result={dryRunResult} />}
            {cleanupResult && <CleanupReport result={cleanupResult} />}
          </section>

          <section aria-label={t("deleteAsset.title")} className="space-y-4 glass rounded-3xl p-5">
            <h3 className="flex min-w-0 items-center gap-2 text-base font-semibold">
              <Trash2 className="size-4 shrink-0 text-destructive" aria-hidden="true" />
              <span>{t("deleteAsset.title")}</span>
            </h3>
            <DeleteAssetForm />
          </section>
        </div>

        <div className="space-y-6 lg:col-span-5">
          <section aria-label={t("logs.ariaLabel")} className="space-y-3 glass rounded-3xl p-5">
            <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
              <h3 className="flex min-w-0 items-center gap-2 text-base font-semibold">
                <Activity className="size-4 shrink-0 text-primary" aria-hidden="true" />
                <span>{t("logs.title", { count: logs.length })}</span>
              </h3>
            </div>

            <QueryState
              isLoading={logsQuery.isPending}
              isError={logsQuery.isError}
              isEmpty={logs.length === 0}
              hasData={logs.length > 0}
              loadingMessage={t("logs.loading")}
              errorMessage={authErrorMessage(logsQuery.error, activeAdminToken, t("logs.resource"))}
              emptyTitle={t("logs.emptyTitle")}
              emptyDescription={t("logs.emptyDescription")}
              onRetry={() => void logsQuery.refetch()}
            >
              <ul className="max-h-72 space-y-2 overflow-y-auto pr-1 text-xs">
                {logs.map((log) => (
                  <li
                    key={log.id}
                    className="rounded-lg border border-border bg-background px-3 py-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-primary">{log.event}</span>
                      <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-xs">
                        {log.level}
                      </span>
                    </div>
                    <p className="mt-1 font-mono text-xs text-muted-foreground">
                      corr: {log.correlation_id}
                      {log.created_at ? ` · ${formatTime(log.created_at)}` : ""}
                    </p>
                  </li>
                ))}
              </ul>
            </QueryState>
          </section>
        </div>
      </div>
    </div>
  );
}

export default SystemPage;
