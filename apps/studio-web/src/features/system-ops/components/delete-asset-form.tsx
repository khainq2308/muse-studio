import { Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmActionDialog } from "@/components/shared/confirm-action-dialog";
import { Button } from "@/components/ui/button";
import { useDeleteAsset } from "@/features/system-ops/api";
import { ActionError } from "@/features/system-ops/components/ops-reports";
import { actionErrorMessage } from "@/lib/api/errors";
import { useSessionStore } from "@/lib/stores/session-store";

/** Delete one asset by its global ID, with an explicit confirmation (forced or not). */
export function DeleteAssetForm() {
  const { t } = useTranslation("system-ops");
  const activeAdminToken = useSessionStore((state) => state.adminToken);
  const deleteAsset = useDeleteAsset();
  const [deleteAssetIdInput, setDeleteAssetIdInput] = useState("");
  const [forceDeleteAsset, setForceDeleteAsset] = useState(false);
  const [confirmDeleteAsset, setConfirmDeleteAsset] = useState(false);
  const idInput = useRef<HTMLInputElement | null>(null);
  const submitButton = useRef<HTMLButtonElement | null>(null);
  const confirmOpen = confirmDeleteAsset && deleteAssetIdInput.trim() !== "";
  const deleteAssetError = deleteAsset.isError
    ? actionErrorMessage(deleteAsset.error, activeAdminToken, t("deleteAsset.action"))
    : null;
  const [deleteAssetStatus, setDeleteAssetStatus] = useState<{
    id: string;
    force: boolean;
  } | null>(null);

  return (
    <form
      aria-label={t("deleteAsset.formAria")}
      className="space-y-2.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (!deleteAssetIdInput.trim() || deleteAsset.isPending) return;
        setDeleteAssetStatus(null);
        // A failure from an earlier attempt must not greet the new confirmation.
        deleteAsset.reset();
        setConfirmDeleteAsset(true);
      }}
    >
      <p className="text-xs text-muted-foreground">{t("deleteAsset.hint")}</p>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <input
          ref={idInput}
          aria-label={t("deleteAsset.idLabel")}
          value={deleteAssetIdInput}
          onChange={(event) => {
            setDeleteAssetIdInput(event.target.value);
            setConfirmDeleteAsset(false);
          }}
          placeholder={t("deleteAsset.idLabel")}
          className="h-9 w-full min-w-0 rounded-lg border border-input bg-background px-3 font-mono text-xs sm:flex-1"
        />
        <label className="flex items-center gap-1.5 text-xs">
          <input
            type="checkbox"
            checked={forceDeleteAsset}
            onChange={(event) => {
              setForceDeleteAsset(event.target.checked);
              setConfirmDeleteAsset(false);
            }}
            className="rounded border-input"
          />
          <span>{t("deleteAsset.force")}</span>
        </label>
        <Button
          ref={submitButton}
          type="submit"
          variant="destructive"
          size="sm"
          disabled={!deleteAssetIdInput.trim() || deleteAsset.isPending || confirmDeleteAsset}
        >
          <Trash2 className="size-3.5" aria-hidden="true" />
          {t("deleteAsset.submit")}
        </Button>
      </div>
      {confirmDeleteAsset && deleteAssetIdInput.trim() && (
        <ConfirmActionDialog
          title={
            forceDeleteAsset
              ? t("deleteAsset.forceConfirmTitle", { id: deleteAssetIdInput.trim() })
              : t("deleteAsset.confirmTitle", { id: deleteAssetIdInput.trim() })
          }
          confirmLabel={
            deleteAsset.isPending
              ? t("deleting")
              : forceDeleteAsset
                ? t("deleteAsset.forceConfirmAction")
                : t("deleteAsset.confirmAction")
          }
          destructive
          isSubmitting={deleteAsset.isPending}
          error={deleteAssetError}
          // The submit button is disabled once the ID is cleared (after a success), so fall back
          // to the ID field rather than dropping focus.
          returnFocusTo={() =>
            submitButton.current && !submitButton.current.disabled
              ? submitButton.current
              : idInput.current
          }
          onConfirm={() => {
            const assetId = deleteAssetIdInput.trim();
            const force = forceDeleteAsset;
            deleteAsset.mutate(
              { assetId, force },
              {
                onSuccess: () => {
                  setDeleteAssetIdInput("");
                  setConfirmDeleteAsset(false);
                  setForceDeleteAsset(false);
                  setDeleteAssetStatus({ id: assetId, force });
                },
              },
            );
          }}
          onCancel={() => setConfirmDeleteAsset(false)}
        >
          {forceDeleteAsset ? <p>{t("deleteAsset.forceBody")}</p> : <p>{t("deleteAsset.body")}</p>}
          <p>{t("deleteAsset.scope")}</p>
        </ConfirmActionDialog>
      )}
      {/* While the confirmation is open the modal shows the error itself. */}
      {deleteAssetError && !confirmOpen && <ActionError message={deleteAssetError} />}
      {deleteAssetStatus && !deleteAsset.isError && (
        <p role="status" className="text-xs text-success">
          {t(deleteAssetStatus.force ? "deleteAsset.forceDeleted" : "deleteAsset.deleted", {
            id: deleteAssetStatus.id,
          })}
        </p>
      )}
    </form>
  );
}
