import { Flag, LoaderCircle, RefreshCw, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { QueueMonitorLink } from "@/features/shot-board/components/queue-monitor-link";
import { isMockConnection, type Connection } from "@/features/shot-board/state";
import {
  buildContinuityFlagRequest,
  takeLabel,
  type ContinuityFlagRequest,
  type FlagErrorFeedback,
  type ShotTake,
} from "@/features/shot-board/takes";
import { useRegisterOpenOverlay } from "@/lib/stores/open-overlay-store";
import { cn } from "@/lib/utils";

interface ContinuityFlagFormProps {
  projectId: string;
  take: ShotTake;
  shotLabel: string;
  /** Connection chosen in Generation settings; required for "Regenerate now". */
  connection: Connection | undefined;
  modelId: string;
  /** Why regeneration cannot be requested (no connection/model), or null when it can. */
  regenerateDisabledReason: string | null;
  isSubmitting: boolean;
  /** Feedback for the last failed request (400/404/409/422/auth or an unknown outcome). */
  error: FlagErrorFeedback | null;
  onSubmit: (request: ContinuityFlagRequest) => void;
  onCancel: () => void;
  /** Reload the take list, e.g. to check whether a request with an unknown outcome landed. */
  onRefreshTakes: () => void;
}

const controlClass = cn(
  "block w-full rounded-md border border-input bg-background px-3 py-2 text-sm",
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
  "aria-[invalid=true]:border-destructive disabled:cursor-not-allowed disabled:opacity-60",
);

/**
 * Flag a continuity problem on a take with director notes. "Regenerate now" starts a new video
 * generation with the Generation settings connection/model; it may consume provider quota, so
 * it needs a separate confirmation step.
 */
export function ContinuityFlagForm({
  projectId,
  take,
  shotLabel,
  connection,
  modelId,
  regenerateDisabledReason,
  isSubmitting,
  error,
  onSubmit,
  onCancel,
  onRefreshTakes,
}: ContinuityFlagFormProps) {
  const { t } = useTranslation("shot-board");
  const idPrefix = useId();
  const [notes, setNotes] = useState(take.director_notes);
  const [regenerate, setRegenerate] = useState(false);
  const [notesError, setNotesError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  useRegisterOpenOverlay();
  const notesRef = useRef<HTMLTextAreaElement | null>(null);
  const confirmCancelRef = useRef<HTMLButtonElement | null>(null);
  const submitRef = useRef<HTMLButtonElement | null>(null);
  const focusSubmitNext = useRef(false);

  const canRegenerate = !regenerateDisabledReason && Boolean(connection);
  const wantsRegenerate = regenerate && canRegenerate;

  useEffect(() => notesRef.current?.focus(), []);
  useEffect(() => {
    if (confirming) {
      confirmCancelRef.current?.focus();
    } else if (focusSubmitNext.current) {
      focusSubmitNext.current = false;
      submitRef.current?.focus();
    }
  }, [confirming]);

  const leaveConfirm = () => {
    focusSubmitNext.current = true;
    setConfirming(false);
  };

  // If Generation settings change while confirming so regeneration is no longer possible,
  // drop the confirmation rather than sending a different request under its button.
  useEffect(() => {
    if (!confirming || wantsRegenerate) return;
    focusSubmitNext.current = true;
    setConfirming(false);
  }, [confirming, wantsRegenerate]);

  const request = (): ContinuityFlagRequest =>
    buildContinuityFlagRequest({
      take,
      flagged: true,
      directorNotes: notes,
      regenerate:
        wantsRegenerate && connection ? { connectionId: connection.id, modelId } : undefined,
    });

  const submit = () => {
    if (!notes.trim()) {
      setNotesError(t("flagForm.notesRequired"));
      notesRef.current?.focus();
      return;
    }
    setNotesError(null);
    if (wantsRegenerate) {
      setConfirming(true);
      return;
    }
    onSubmit(request());
  };

  const label = takeLabel(take);
  const notesId = `${idPrefix}-notes`;

  return (
    <section
      aria-labelledby={`${idPrefix}-title`}
      data-testid={`continuity-flag-form-${take.id}`}
      className="mt-3 space-y-3 rounded-lg border border-warning/40 bg-warning/5 p-4"
      onKeyDown={(event) => {
        // The confirmation dialog handles its own Escape (and prevents the default).
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.stopPropagation();
        if (confirming) leaveConfirm();
        else onCancel();
      }}
    >
      <div className="flex items-start justify-between gap-3">
        <h5 id={`${idPrefix}-title`} className="font-semibold">
          {t("flagForm.title", { label })}
        </h5>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onCancel}
          disabled={isSubmitting}
          aria-label={t("flagForm.close", { label })}
        >
          <X aria-hidden="true" />
        </Button>
      </div>

      {error && (
        <div
          role="alert"
          data-outcome-unknown={error.outcomeUnknown ? "true" : undefined}
          className="space-y-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
        >
          <p>{error.message}</p>
          {error.outcomeUnknown && (
            <div className="flex flex-wrap items-center gap-3">
              <QueueMonitorLink projectId={projectId} label={t("flagForm.checkQueue")} />
              <Button type="button" size="sm" variant="outline" onClick={onRefreshTakes}>
                <RefreshCw aria-hidden="true" />
                {t("flagForm.refreshTakes")}
              </Button>
            </div>
          )}
        </div>
      )}

      <form
        noValidate
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <div className="space-y-1">
          <label htmlFor={notesId} className="text-sm font-medium">
            {t("flagForm.notes")}
          </label>
          <textarea
            id={notesId}
            ref={notesRef}
            rows={3}
            value={notes}
            disabled={isSubmitting || confirming}
            aria-invalid={notesError ? true : undefined}
            aria-describedby={notesError ? `${notesId}-error` : undefined}
            onChange={(event) => setNotes(event.target.value)}
            className={controlClass}
            placeholder={t("flagForm.notesPlaceholder")}
          />
          {notesError && (
            <p id={`${notesId}-error`} className="text-xs text-destructive">
              {notesError}
            </p>
          )}
        </div>

        <div className="space-y-1">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={wantsRegenerate}
              disabled={!canRegenerate || isSubmitting || confirming}
              onChange={(event) => setRegenerate(event.target.checked)}
              className="size-4 accent-primary"
            />
            {t("flagForm.regenerate")}
          </label>
          <p className="text-xs text-muted-foreground">
            {regenerateDisabledReason ?? t("flagForm.regenerateHint")}
          </p>
        </div>

        {!confirming && (
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" disabled={isSubmitting} ref={submitRef}>
              {isSubmitting ? (
                <LoaderCircle className="animate-spin" aria-hidden="true" />
              ) : (
                <Flag aria-hidden="true" />
              )}
              {isSubmitting
                ? t("saving")
                : wantsRegenerate
                  ? t("flagForm.submitRegen")
                  : t("flagForm.submit")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={onCancel}
              disabled={isSubmitting}
            >
              {t("cancel")}
            </Button>
          </div>
        )}
      </form>

      <Dialog
        open={confirming && wantsRegenerate && Boolean(connection)}
        onOpenChange={(open) => {
          if (!open) leaveConfirm();
        }}
      >
        <DialogContent
          role="alertdialog"
          showCloseButton={false}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            confirmCancelRef.current?.focus();
          }}
          // Focus goes back to the submit button by the effect on `confirming`.
          onCloseAutoFocus={(event) => event.preventDefault()}
          className="border border-warning/40 sm:max-w-md"
        >
          <DialogHeader>
            <DialogTitle className="text-base">
              {t("flagForm.confirmTitle", { take: label, shot: shotLabel })}
            </DialogTitle>
            {connection && (
              <DialogDescription asChild>
                <div className="space-y-1 text-sm text-foreground">
                  <p>
                    {t("confirm.connection")} <span className="font-medium">{connection.name}</span>{" "}
                    ·{" "}
                    {isMockConnection(connection)
                      ? t("confirm.mockCost")
                      : t("confirm.liveCost", { provider: connection.provider_type })}
                  </p>
                  <p>
                    {t("confirm.model")}{" "}
                    <span className="break-all font-medium">{modelId.trim()}</span> ·{" "}
                    {t("flagForm.scopeVideo")}
                  </p>
                  <p className="text-xs text-muted-foreground">{t("flagForm.alwaysNew")}</p>
                </div>
              </DialogDescription>
            )}
          </DialogHeader>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              disabled={isSubmitting}
              onClick={() => {
                if (!wantsRegenerate || !connection) return;
                setConfirming(false);
                onSubmit(request());
              }}
            >
              {t("flagForm.confirm")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              ref={confirmCancelRef}
              onClick={leaveConfirm}
            >
              {t("flagForm.back")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
