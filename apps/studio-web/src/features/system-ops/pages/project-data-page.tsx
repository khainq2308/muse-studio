import {
  Activity,
  Archive,
  Database,
  Download,
  FileUp,
  LoaderCircle,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { ConfirmActionDialog } from "@/components/shared/confirm-action-dialog";
import { QueryState } from "@/components/shared/query-state";
import { Button } from "@/components/ui/button";
import {
  useCreateProjectBackup,
  useDeleteBackup,
  useDownloadBackup,
  useProjectBackups,
  useSystemLogs,
  useUploadProjectAsset,
  type BackupItem,
  type UploadedAssetItem,
} from "@/features/system-ops/api";
import { ActionError } from "@/features/system-ops/components/ops-reports";
import { formatBytes } from "@/features/system-ops/format";
import { actionErrorMessage, authErrorMessage } from "@/lib/api/errors";
import { formatDateTime, formatTime } from "@/lib/i18n/formatters";
import { useSessionStore } from "@/lib/stores/session-store";

interface ProjectDataPageProps {
  projectId: string;
}

/** Backups and media assets of one project; workspace-wide maintenance lives on the System page. */
export function ProjectDataPage({ projectId }: ProjectDataPageProps) {
  const { t } = useTranslation("system-ops");
  const activeAdminToken = useSessionStore((state) => state.adminToken);
  const backupsQuery = useProjectBackups(projectId);
  const logsQuery = useSystemLogs(projectId);

  const createBackup = useCreateProjectBackup(projectId);
  const downloadBackup = useDownloadBackup(projectId);
  const deleteBackup = useDeleteBackup(projectId);
  const uploadAsset = useUploadProjectAsset(projectId);

  const [pendingDeleteBackup, setPendingDeleteBackup] = useState<BackupItem | null>(null);

  const [assetFile, setAssetFile] = useState<File | null>(null);
  const [assetInputKey, setAssetInputKey] = useState(0);
  const [assetType, setAssetType] = useState("reference");
  const [isLockedReference, setIsLockedReference] = useState(false);
  const [recentUploadedAssets, setRecentUploadedAssets] = useState<UploadedAssetItem[]>([]);

  const deleteBackupError = deleteBackup.isError
    ? actionErrorMessage(
        deleteBackup.error,
        activeAdminToken,
        t("projectData.backups.deleteAction"),
      )
    : null;

  const backups = backupsQuery.data ?? [];
  const logs = logsQuery.data ?? [];

  return (
    <div data-testid="project-data-page" data-project-id={projectId} className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h3 className="text-lg font-semibold tracking-tight">{t("projectData.title")}</h3>
          <p className="mt-1 text-sm text-muted-foreground">{t("projectData.description")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              void backupsQuery.refetch();
              void logsQuery.refetch();
            }}
          >
            <RefreshCw className="size-4" aria-hidden="true" />
            {t("refresh")}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={createBackup.isPending}
            onClick={() => createBackup.mutate()}
          >
            {createBackup.isPending ? (
              <>
                <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
                {t("projectData.creatingBackup")}
              </>
            ) : (
              <>
                <Archive className="size-4" aria-hidden="true" />
                {t("projectData.createBackup")}
              </>
            )}
          </Button>
        </div>
      </div>

      <div className="grid gap-6 xl:grid-cols-2">
        <section
          aria-label={t("projectData.backups.ariaLabel")}
          className="space-y-4 glass rounded-3xl p-5"
        >
          <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
            <h4 className="flex min-w-0 items-center gap-2 text-base font-semibold">
              <Archive className="size-4 shrink-0 text-primary" aria-hidden="true" />
              <span>{t("projectData.backups.title", { count: backups.length })}</span>
            </h4>
          </div>

          {createBackup.isError && (
            <p role="alert" className="text-xs text-destructive">
              {actionErrorMessage(
                createBackup.error,
                activeAdminToken,
                t("projectData.createBackupAction"),
              )}
            </p>
          )}

          <QueryState
            isLoading={backupsQuery.isPending}
            isError={backupsQuery.isError}
            isEmpty={backups.length === 0}
            hasData={backups.length > 0}
            loadingMessage={t("projectData.backups.loading")}
            errorMessage={authErrorMessage(
              backupsQuery.error,
              activeAdminToken,
              t("projectData.backups.resource"),
            )}
            emptyTitle={t("projectData.backups.emptyTitle")}
            emptyDescription={t("projectData.backups.emptyDescription")}
            onRetry={() => void backupsQuery.refetch()}
          >
            <ul className="space-y-2.5">
              {backups.map((backup) => (
                <li
                  key={backup.id}
                  className="flex flex-col justify-between gap-3 rounded-2xl border border-border bg-[var(--glass-strong)] p-3.5 sm:flex-row sm:items-center"
                >
                  <div className="min-w-0 space-y-1">
                    <p className="truncate font-mono text-xs font-semibold text-foreground">
                      {backup.filename}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {formatBytes(backup.size_bytes)} · {formatDateTime(backup.created_at)} ·
                      sha256: <span className="font-mono">{backup.sha256.slice(0, 12)}…</span>
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={downloadBackup.isPending}
                      onClick={() =>
                        downloadBackup.mutate({
                          backupId: backup.id,
                          filename: backup.filename,
                        })
                      }
                    >
                      <Download className="size-3.5" aria-hidden="true" />
                      {t("projectData.backups.download")}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={deleteBackup.isPending}
                      aria-label={t("projectData.backups.deleteAria", {
                        filename: backup.filename,
                      })}
                      onClick={() => {
                        // A failure from an earlier attempt must not greet the new confirmation.
                        deleteBackup.reset();
                        setPendingDeleteBackup(backup);
                      }}
                    >
                      <Trash2 className="size-3.5 text-destructive" aria-hidden="true" />
                      {t("projectData.backups.delete")}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          </QueryState>

          {pendingDeleteBackup && (
            <ConfirmActionDialog
              title={t("projectData.backups.confirmTitle", {
                filename: pendingDeleteBackup.filename,
              })}
              confirmLabel={
                deleteBackup.isPending ? t("deleting") : t("projectData.backups.confirmAction")
              }
              destructive
              isSubmitting={deleteBackup.isPending}
              error={deleteBackupError}
              onConfirm={() =>
                deleteBackup.mutate(pendingDeleteBackup.id, {
                  onSuccess: () => setPendingDeleteBackup(null),
                })
              }
              onCancel={() => setPendingDeleteBackup(null)}
            >
              <p>
                <Trans
                  t={t}
                  i18nKey="projectData.backups.confirmBody"
                  values={{ filename: pendingDeleteBackup.filename }}
                  components={{ mono: <span className="font-mono" /> }}
                />
              </p>
            </ConfirmActionDialog>
          )}
          {downloadBackup.isError && (
            <ActionError
              message={actionErrorMessage(
                downloadBackup.error,
                activeAdminToken,
                t("projectData.backups.downloadAction"),
              )}
            />
          )}
          {/* While the confirmation is open the modal shows the error itself. */}
          {deleteBackupError && !pendingDeleteBackup && <ActionError message={deleteBackupError} />}
        </section>

        <section
          aria-label={t("projectData.assets.ariaLabel")}
          className="space-y-4 glass rounded-3xl p-5"
        >
          <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
            <h4 className="flex min-w-0 items-center gap-2 text-base font-semibold">
              <Database className="size-4 shrink-0 text-primary" aria-hidden="true" />
              <span>{t("projectData.assets.title")}</span>
            </h4>
          </div>

          <form
            aria-label={t("projectData.assets.formAria")}
            className="space-y-3 rounded-2xl border border-border bg-[var(--glass-strong)] p-3.5"
            onSubmit={(event) => {
              event.preventDefault();
              if (!assetFile || uploadAsset.isPending) return;
              uploadAsset.mutate(
                { file: assetFile, assetType, isLockedReference },
                {
                  onSuccess: (created) => {
                    setRecentUploadedAssets((prev) => [created, ...prev]);
                    setAssetFile(null);
                    setAssetInputKey((key) => key + 1);
                  },
                },
              );
            }}
          >
            <p className="text-xs font-semibold">{t("projectData.assets.formTitle")}</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-xs font-medium">
                <span>{t("projectData.assets.type")}</span>
                <select
                  value={assetType}
                  onChange={(event) => setAssetType(event.target.value)}
                  className="h-9 w-full rounded-lg border border-input bg-background px-2.5 text-sm"
                >
                  <option value="reference">{t("projectData.assets.types.reference")}</option>
                  <option value="audio">{t("projectData.assets.types.audio")}</option>
                  <option value="video">{t("projectData.assets.types.video")}</option>
                </select>
              </label>
              <label className="flex items-center gap-2 pt-5 text-xs">
                <input
                  type="checkbox"
                  checked={isLockedReference}
                  onChange={(event) => setIsLockedReference(event.target.checked)}
                  className="rounded border-input"
                />
                <span>{t("projectData.assets.lockReference")}</span>
              </label>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <input
                key={assetInputKey}
                type="file"
                aria-label={t("projectData.assets.file")}
                onChange={(event) => setAssetFile(event.target.files?.[0] ?? null)}
                className="text-xs text-muted-foreground file:mr-3 file:rounded-md file:border file:border-border file:bg-card file:px-2.5 file:py-1.5 file:text-xs file:font-medium"
              />
              <Button type="submit" size="sm" disabled={!assetFile || uploadAsset.isPending}>
                <FileUp className="size-3.5" aria-hidden="true" />
                {uploadAsset.isPending
                  ? t("projectData.assets.uploading")
                  : t("projectData.assets.upload")}
              </Button>
            </div>
            {uploadAsset.isError && (
              <ActionError
                message={actionErrorMessage(
                  uploadAsset.error,
                  activeAdminToken,
                  t("projectData.assets.uploadAction"),
                )}
              />
            )}
          </form>

          {recentUploadedAssets.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-muted-foreground">
                {t("projectData.assets.recent")}
              </p>
              <ul className="space-y-1.5 text-xs">
                {recentUploadedAssets.map((asset) => (
                  <li
                    key={asset.id}
                    className="flex items-center justify-between rounded-lg border border-border bg-background px-3 py-2"
                  >
                    <span className="truncate font-mono">
                      {asset.filename} ({asset.id})
                    </span>
                    <span className="text-muted-foreground">{formatBytes(asset.size_bytes)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      </div>

      <section
        aria-label={t("projectData.logs.ariaLabel")}
        className="space-y-3 glass rounded-3xl p-5"
      >
        <h4 className="flex min-w-0 items-center gap-2 text-base font-semibold">
          <Activity className="size-4 shrink-0 text-primary" aria-hidden="true" />
          <span>{t("projectData.logs.title", { count: logs.length })}</span>
        </h4>
        <QueryState
          isLoading={logsQuery.isPending}
          isError={logsQuery.isError}
          isEmpty={logs.length === 0}
          hasData={logs.length > 0}
          loadingMessage={t("projectData.logs.loading")}
          errorMessage={authErrorMessage(
            logsQuery.error,
            activeAdminToken,
            t("projectData.logs.resource"),
          )}
          emptyTitle={t("projectData.logs.emptyTitle")}
          emptyDescription={t("projectData.logs.emptyDescription")}
          onRetry={() => void logsQuery.refetch()}
        >
          <ul className="max-h-72 space-y-2 overflow-y-auto pr-1 text-xs">
            {logs.map((log) => (
              <li key={log.id} className="rounded-lg border border-border bg-background px-3 py-2">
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
  );
}

export default ProjectDataPage;
