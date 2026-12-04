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
import { cn } from "@/lib/utils";

interface ConfirmActionDialogProps {
  title: string;
  children?: ReactNode;
  confirmLabel: string;
  isSubmitting?: boolean;
  /** Destructive styling for irreversible actions (delete, cleanup, force). */
  destructive?: boolean;
  /**
   * Why the confirmed action failed. Shown inside the dialog: the modal overlay hides the page
   * behind it, so an error rendered there would never be seen. The dialog stays open so the
   * user can retry or cancel.
   */
  error?: ReactNode;
  /**
   * Element that gets focus when the dialog closes. Default: the element that opened it. Pass
   * this when the opener may be disabled or gone by then (a submit button that is disabled for
   * the whole confirmation, or after a success clears its input), so focus is not lost.
   */
  returnFocusTo?: () => HTMLElement | null;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Modal confirmation for irreversible or quota-consuming actions. It is rendered while the
 * decision is pending: focus is trapped in it, Cancel has focus, Escape cancels, and focus
 * returns to the element that opened it.
 * While `isSubmitting`, Escape, Cancel and an outside click are ignored so the dialog cannot be
 * dismissed mid-mutation (the outcome would be invisible).
 */
export function ConfirmActionDialog({
  title,
  children,
  confirmLabel,
  isSubmitting = false,
  destructive = false,
  error,
  returnFocusTo,
  onConfirm,
  onCancel,
}: ConfirmActionDialogProps) {
  const { t } = useTranslation();
  const cancelButton = useRef<HTMLButtonElement | null>(null);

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
        aria-describedby={children ? undefined : ""}
        onEscapeKeyDown={(event) => {
          if (isSubmitting) event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          const target = returnFocusTo?.();
          if (!target) return;
          event.preventDefault();
          target.focus();
        }}
        onInteractOutside={(event) => {
          if (isSubmitting) event.preventDefault();
        }}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          cancelButton.current?.focus();
        }}
        className={cn("border", destructive ? "border-destructive/40" : "border-warning/40")}
      >
        <DialogHeader>
          <DialogTitle className="text-sm font-semibold">{title}</DialogTitle>
          {children && (
            <DialogDescription asChild>
              <div className="space-y-1 text-xs">{children}</div>
            </DialogDescription>
          )}
        </DialogHeader>
        {error && (
          <div
            role="alert"
            className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive"
          >
            {error}
          </div>
        )}
        {/* Same order as every other dialog (leave guard, sheet, batch): cancel, then the action, right-aligned. */}
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            ref={cancelButton}
            onClick={onCancel}
            disabled={isSubmitting}
          >
            {t("actions.cancel")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant={destructive ? "destructive" : "default"}
            onClick={onConfirm}
            disabled={isSubmitting}
          >
            {confirmLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
