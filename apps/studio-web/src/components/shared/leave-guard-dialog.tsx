import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface LeaveGuardDialogProps {
  open: boolean;
  /** Defaults to the shared "unsaved changes" copy. */
  title?: string;
  description?: string;
  /** Label of the destructive "discard and continue" button. */
  confirmLabel?: string;
  /** Stay and keep editing (also Escape and outside click). */
  onStay: () => void;
  /** Discard the unsaved work and continue. */
  onLeave: () => void;
}

/**
 * Modal "discard unsaved changes?" confirmation shared by the route guards and in-page switches.
 * It is modal so nothing can be edited while the decision is pending, and Stay has focus.
 */
export function LeaveGuardDialog({
  open,
  title,
  description,
  confirmLabel,
  onStay,
  onLeave,
}: LeaveGuardDialogProps) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onStay();
      }}
    >
      <DialogContent role="alertdialog" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{title ?? t("leaveGuard.title")}</DialogTitle>
          <DialogDescription>{description ?? t("leaveGuard.body")}</DialogDescription>
        </DialogHeader>
        <div className="flex justify-end gap-2">
          <DialogClose asChild>
            <Button type="button" variant="outline" autoFocus>
              {t("actions.cancel")}
            </Button>
          </DialogClose>
          <Button type="button" variant="destructive" onClick={onLeave}>
            {confirmLabel ?? t("leaveGuard.confirm")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
