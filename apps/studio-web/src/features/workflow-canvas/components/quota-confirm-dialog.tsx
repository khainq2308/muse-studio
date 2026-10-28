import { AlertTriangle, Coins } from "lucide-react";
import { useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { WorkflowPreflightResponse } from "@/features/workflow-canvas/api";
import { exceedsShotCap } from "@/features/workflow-canvas/workflow-model";
import { cn } from "@/lib/utils";

interface QuotaConfirmDialogProps {
  preflight: WorkflowPreflightResponse;
  forceRerun: boolean;
  /** The previous confirmation was rejected as stale and this is a fresh preflight. */
  stale: boolean;
  isSubmitting: boolean;
  error?: ReactNode;
  /** Gets focus when the dialog closes (the run button may be disabled meanwhile). */
  returnFocusTo?: () => HTMLElement | null;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Quota confirmation for a non-dry run (FRONTEND_ARCHITECTURE section 5.4, ADR-017): lists every
 * spending node from the preflight with provider (mock = no provider cost), connection, model,
 * scene and shot count, plus the per-run shot cap. Modal; focus returns to the run button.
 */
export function QuotaConfirmDialog({
  preflight,
  forceRerun,
  stale,
  isSubmitting,
  error,
  returnFocusTo,
  onConfirm,
  onCancel,
}: QuotaConfirmDialogProps) {
  const { t } = useTranslation("workflow-canvas");
  const { t: tc } = useTranslation();
  const cancelButton = useRef<HTMLButtonElement | null>(null);
  const spending = preflight.spending_nodes;
  const blockedByCap = spending.some(exceedsShotCap);
  const cap = spending[0]?.shot_cap;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !isSubmitting) onCancel();
      }}
    >
      <DialogContent
        role="alertdialog"
        showCloseButton={false}
        data-testid="workflow-quota-dialog"
        onEscapeKeyDown={(event) => {
          if (isSubmitting) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (isSubmitting) event.preventDefault();
        }}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancelButton.current?.focus();
        }}
        onCloseAutoFocus={(event) => {
          const target = returnFocusTo?.();
          if (!target) return;
          event.preventDefault();
          target.focus();
        }}
        className="border border-warning/40 sm:max-w-xl"
      >
        <DialogHeader>
          <DialogTitle className="text-sm font-semibold">
            {t("quota.title", { mode: preflight.run_mode })}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {t("quota.intro", { count: preflight.execution_plan_order.length })}
          </DialogDescription>
        </DialogHeader>

        {stale && (
          <p
            role="status"
            className="rounded-md border border-warning/40 bg-warning/10 p-2.5 text-xs text-foreground"
          >
            {t("quota.stale")}
          </p>
        )}

        {spending.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t("quota.noSpending")}</p>
        ) : (
          <>
            <p
              className={cn(
                "flex items-start gap-2 rounded-md border p-2.5 text-xs",
                preflight.spends_quota
                  ? "border-warning/40 bg-warning/10 text-foreground"
                  : "border-border bg-secondary text-foreground",
              )}
            >
              <Coins className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden="true" />
              {preflight.spends_quota ? t("quota.mayUseQuota") : t("quota.mockOnly")}
            </p>
            <ul className="space-y-2" aria-label={t("quota.listLabel")}>
              {spending.map((node) => (
                <li
                  key={node.node_id}
                  data-testid={`quota-node-${node.node_id}`}
                  className="rounded-lg border border-border p-2.5 text-xs"
                >
                  <p className="font-mono font-semibold">
                    {t("quota.nodeHeading", { node: node.node_id, type: node.node_type })}
                  </p>
                  <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
                    <dt className="text-muted-foreground">{t("quota.provider")}</dt>
                    <dd>
                      <span className="font-mono">{node.provider_type}</span>{" "}
                      <span
                        className={cn(
                          "rounded border px-1.5 py-px",
                          node.live
                            ? "border-warning/40 bg-warning/10 text-warning"
                            : "border-border bg-secondary text-muted-foreground",
                        )}
                      >
                        {node.live ? t("quota.live") : t("quota.mock")}
                      </span>
                    </dd>
                    <dt className="text-muted-foreground">{t("quota.connection")}</dt>
                    <dd>{node.connection_name}</dd>
                    <dt className="text-muted-foreground">{t("quota.model")}</dt>
                    <dd className="font-mono break-all">{node.model_id}</dd>
                    <dt className="text-muted-foreground">{t("quota.scene")}</dt>
                    <dd className="font-mono">{node.scene_id ?? t("quota.allScenes")}</dd>
                    <dt className="text-muted-foreground">{t("quota.shots")}</dt>
                    <dd>
                      {t("quota.shotCount", { count: node.shot_count })}{" "}
                      <span className="text-muted-foreground">
                        {node.only_changed ? t("quota.onlyChanged") : t("quota.allShots")}
                      </span>
                    </dd>
                  </dl>
                  {node.shot_count > node.shot_cap && (
                    <p
                      role={exceedsShotCap(node) ? "alert" : undefined}
                      className="mt-1.5 flex items-start gap-1.5 text-warning"
                    >
                      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                      {t("quota.overCap", {
                        node: node.node_id,
                        count: node.shot_count,
                        cap: node.shot_cap,
                      })}
                    </p>
                  )}
                </li>
              ))}
            </ul>
            {cap !== undefined && (
              <p className="text-xs text-muted-foreground">{t("quota.cap", { cap })}</p>
            )}
          </>
        )}

        {forceRerun && <p className="text-xs text-muted-foreground">{t("quota.forceRerun")}</p>}

        {error && (
          <div
            role="alert"
            className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive"
          >
            {error}
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            onClick={onConfirm}
            disabled={isSubmitting || blockedByCap}
          >
            {isSubmitting ? t("quota.starting") : t("quota.confirm")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            ref={cancelButton}
            onClick={onCancel}
            disabled={isSubmitting}
          >
            {tc("actions.cancel")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
