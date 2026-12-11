import { Check, RotateCcw, RotateCw, Trash2, Undo2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmActionDialog } from "@/components/shared/confirm-action-dialog";
import { Button } from "@/components/ui/button";
import { SetAssetImage } from "@/features/set-design/components/set-asset-image";
import {
  HEIGHTS,
  LENSES,
  SIDES,
  viewState,
  type SetCameraOut,
  type SetCameraUpdateIn,
} from "@/features/set-design/set-utils";
import { cn } from "@/lib/utils";

const fieldClass =
  "block w-full rounded-lg border border-input bg-background px-2 py-1.5 text-xs focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60";

interface CameraInspectorProps {
  camera: SetCameraOut;
  hasPlan: boolean;
  busy: boolean;
  error: string | null;
  onUpdate: (body: SetCameraUpdateIn) => void;
  onTurn: (steps: number) => void;
  onDelete: () => void;
  deleting: boolean;
  deleteError: string | null;
  /** The view's generate control (button, quota confirmation, job status). */
  viewControl: ReactNode;
}

/** One camera: where it stands, how it looks, its view of the empty set and its approval. */
export function CameraInspector({
  camera,
  hasPlan,
  busy,
  error,
  onUpdate,
  onTurn,
  onDelete,
  deleting,
  deleteError,
  viewControl,
}: CameraInspectorProps) {
  const { t } = useTranslation("set-design");
  const [label, setLabel] = useState(camera.label);
  const [position, setPosition] = useState(camera.position);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const state = viewState(camera);
  const textChanged = label.trim() !== camera.label || position.trim() !== camera.position;

  return (
    <div className="flex h-full flex-col overflow-y-auto" data-testid="camera-inspector">
      <div className="space-y-3 border-b border-border p-3">
        <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-media-well">
          <SetAssetImage
            assetId={camera.view_asset_id}
            alt={t("camera.viewAlt", { label: camera.label })}
            className="size-full object-cover"
            empty={
              <span className="flex size-full items-center justify-center p-4 text-center text-xs text-muted-foreground">
                {hasPlan ? t("camera.noView") : t("camera.noViewNoPlan")}
              </span>
            }
          />
          <span
            className={cn(
              "absolute top-2 left-2 rounded-full px-2 py-0.5 text-xs font-medium",
              state === "approved"
                ? "bg-success/90 text-background"
                : state === "pending"
                  ? "bg-warning/90 text-background"
                  : "bg-background/80 text-muted-foreground",
            )}
          >
            {t(`camera.state.${state}`)}
          </span>
        </div>
        <div className="flex flex-wrap items-start justify-between gap-2">
          {viewControl}
          {camera.view_asset_id &&
            (camera.view_approved ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => onUpdate({ view_approved: false })}
              >
                <Undo2 className="size-3.5" aria-hidden="true" />
                {t("camera.unapprove")}
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={() => onUpdate({ view_approved: true })}
                data-testid="approve-view"
              >
                <Check className="size-3.5" aria-hidden="true" />
                {t("camera.approve")}
              </Button>
            ))}
        </div>
        {state === "pending" && (
          <p className="text-xs text-muted-foreground">{t("camera.approveHint")}</p>
        )}
      </div>

      <div className="space-y-3 p-3">
        <div className="grid grid-cols-2 gap-2">
          <label className="space-y-1 text-xs font-medium">
            {t("camera.label")}
            <input
              className={fieldClass}
              value={label}
              maxLength={16}
              disabled={busy}
              onChange={(event) => setLabel(event.target.value)}
            />
          </label>
          <div className="space-y-1 text-xs font-medium">
            <span id={`facing-${camera.id}`}>{t("camera.facing")}</span>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="icon"
                variant="outline"
                className="size-8"
                aria-label={t("camera.turnLeft")}
                onClick={() => onTurn(-1)}
              >
                <RotateCcw className="size-3.5" aria-hidden="true" />
              </Button>
              <select
                aria-labelledby={`facing-${camera.id}`}
                className={fieldClass}
                value={camera.facing}
                onChange={(event) =>
                  onUpdate({ facing: event.target.value as SetCameraOut["facing"] })
                }
              >
                {SIDES.map((side) => (
                  <option key={side} value={side}>
                    {t(`compass.long.${side}`)}
                  </option>
                ))}
              </select>
              <Button
                type="button"
                size="icon"
                variant="outline"
                className="size-8"
                aria-label={t("camera.turnRight")}
                onClick={() => onTurn(1)}
              >
                <RotateCw className="size-3.5" aria-hidden="true" />
              </Button>
            </div>
          </div>
          <label className="space-y-1 text-xs font-medium">
            {t("camera.height")}
            <select
              className={fieldClass}
              value={camera.height}
              onChange={(event) =>
                onUpdate({ height: event.target.value as SetCameraOut["height"] })
              }
            >
              {HEIGHTS.map((height) => (
                <option key={height} value={height}>
                  {t(`camera.heights.${height}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs font-medium">
            {t("camera.lens")}
            <select
              className={fieldClass}
              value={camera.lens}
              onChange={(event) => onUpdate({ lens: event.target.value as SetCameraOut["lens"] })}
            >
              {LENSES.map((lens) => (
                <option key={lens} value={lens}>
                  {t(`camera.lenses.${lens}`)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="block space-y-1 text-xs font-medium">
          {t("camera.position")}
          <input
            className={fieldClass}
            value={position}
            maxLength={200}
            disabled={busy}
            placeholder={t("camera.positionPlaceholder")}
            onChange={(event) => setPosition(event.target.value)}
          />
        </label>
        {textChanged && (
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setLabel(camera.label);
                setPosition(camera.position);
              }}
            >
              {t("camera.cancel")}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={busy || !label.trim()}
              onClick={() => onUpdate({ label: label.trim(), position: position.trim() })}
            >
              {t("camera.save")}
            </Button>
          </div>
        )}
        <p className="text-xs text-muted-foreground">{t("camera.moveUnapproves")}</p>
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}

        <details className="rounded-lg border border-border bg-secondary/40 p-2 text-xs">
          <summary className="cursor-pointer font-medium">{t("camera.sentence")}</summary>
          <p className="mt-2 leading-relaxed text-muted-foreground" data-testid="camera-sentence">
            {camera.sentence}
          </p>
        </details>

        <div className="flex items-center justify-between border-t border-border pt-3 text-xs text-muted-foreground">
          <span>{t("camera.shots", { count: camera.shot_count })}</span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="text-destructive hover:text-destructive"
            onClick={() => setConfirmDelete(true)}
          >
            <Trash2 className="size-3.5" aria-hidden="true" />
            {t("camera.delete")}
          </Button>
        </div>
      </div>

      {confirmDelete && (
        <ConfirmActionDialog
          title={t("camera.deleteTitle", { label: camera.label })}
          confirmLabel={t("camera.delete")}
          destructive
          isSubmitting={deleting}
          error={deleteError ?? undefined}
          onConfirm={onDelete}
          onCancel={() => setConfirmDelete(false)}
        >
          <p className="text-sm text-muted-foreground">
            {t("camera.deleteBody", { count: camera.shot_count })}
          </p>
        </ConfirmActionDialog>
      )}
    </div>
  );
}
