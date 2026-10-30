import { zodResolver } from "@hookform/resolvers/zod";
import {
  ArrowLeftRight,
  Link2,
  LoaderCircle,
  Save,
  Smile,
  Sun,
  TriangleAlert,
  X,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef } from "react";
import { useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { ShotLintReport } from "@/features/shot-board/components/shot-lint-report";
import {
  SHOT_APPROVAL_STATES,
  SHOT_CONTINUITY_MODES,
  SHOT_LIMITS,
  buildShotUpdate,
  previousShotCandidates,
  shotApprovalLabel,
  shotContinuityLabel,
  shotEditDefaults,
  shotGenerationLabel,
  shotLabel,
  type ProjectShot,
  type ShotEditField,
  type ShotEditValues,
  type ShotReview,
  type ShotUpdate,
} from "@/features/shot-board/state";
import { isPredecessorOutOfOrder, predecessorOrderWarning } from "@/features/shot-board/takes";
import i18n from "@/lib/i18n";
import { useRegisterOpenOverlay } from "@/lib/stores/open-overlay-store";
import { cn } from "@/lib/utils";

/**
 * Text fields may stay empty only if they were already empty: the backend rejects a blank
 * value when it is sent, and unchanged fields are never sent.
 */
type EditableTextField = "action" | "shotSize" | "cameraMotion" | "composition";

function editableText(original: string, maxChars: number, field: EditableTextField) {
  return z
    .string()
    .max(maxChars, i18n.t(`shot-board:validation.${field}MaxChars`, { max: maxChars }))
    .refine(
      (value) => value.trim().length > 0 || original.trim().length === 0,
      i18n.t(`shot-board:validation.${field}NotBlank`),
    );
}

/** Action boundaries may be cleared: empty values stay out of the prompt (ADR-010). */
function boundaryText(field: "actionStart" | "actionEnd") {
  return z
    .string()
    .max(
      SHOT_LIMITS.actionBoundaryMaxChars,
      i18n.t(`shot-board:validation.${field}MaxChars`, { max: SHOT_LIMITS.actionBoundaryMaxChars }),
    );
}

function notesText(
  field: "audioNotes" | "negative" | "emotion" | "lighting" | "continuityState" | "screenDirection",
) {
  return z
    .string()
    .max(
      SHOT_LIMITS.notesMaxChars,
      i18n.t(`shot-board:validation.${field}MaxChars`, { max: SHOT_LIMITS.notesMaxChars }),
    );
}

function shotEditSchema(shot: ProjectShot) {
  return z.object({
    action: editableText(shot.action, SHOT_LIMITS.actionMaxChars, "action"),
    action_start: boundaryText("actionStart"),
    action_end: boundaryText("actionEnd"),
    duration_seconds: z
      .number({ error: i18n.t("shot-board:validation.durationInvalid") })
      .refine(Number.isFinite, i18n.t("shot-board:validation.durationInvalid"))
      .gt(0, i18n.t("shot-board:validation.durationGtZero"))
      .max(
        SHOT_LIMITS.maxDurationSeconds,
        i18n.t("shot-board:validation.durationMax", { max: SHOT_LIMITS.maxDurationSeconds }),
      ),
    shot_size: editableText(shot.shot_size, SHOT_LIMITS.shotSizeMaxChars, "shotSize"),
    camera_motion: editableText(
      shot.camera_motion,
      SHOT_LIMITS.cameraMotionMaxChars,
      "cameraMotion",
    ),
    composition: editableText(shot.composition, SHOT_LIMITS.compositionMaxChars, "composition"),
    continuity_mode: z.enum(SHOT_CONTINUITY_MODES),
    previous_shot_id: z.string(),
    approval_state: z.enum(SHOT_APPROVAL_STATES),
    subject_codes: z
      .array(z.string())
      .max(
        SHOT_LIMITS.maxSubjects,
        i18n.t("shot-board:validation.subjectsMax", { max: SHOT_LIMITS.maxSubjects }),
      ),
    audio_notes: notesText("audioNotes"),
    emotion: notesText("emotion"),
    lighting: notesText("lighting"),
    continuity_state: notesText("continuityState"),
    screen_direction: notesText("screenDirection"),
    shot_negative_prompt: notesText("negative"),
  }) satisfies z.ZodType<ShotEditValues>;
}

/** A Story Bible character the shot can include. */
export interface ShotCharacterOption {
  code: string;
  name: string;
}

interface ShotEditPanelProps {
  shot: ProjectShot;
  /** Story Bible characters, offered as the shot's subjects. */
  characters?: readonly ShotCharacterOption[];
  /** All shots of the project, used for the previous-shot choices. */
  shots: readonly ProjectShot[];
  isSaving: boolean;
  /** Server field errors from the last failed save (422/409 mapped to fields). */
  fieldErrors: Partial<Record<ShotEditField, string>>;
  formError: string | null;
  /** Response of the last successful save of this shot. */
  review: ShotReview | null;
  onSave: (update: ShotUpdate) => void;
  onClose: () => void;
  /** Reports whether the form has unsaved edits (false again when it closes). */
  onDirtyChange?: (dirty: boolean) => void;
  /** Field focused when the editor opens (the lint shortcut opens on the action start). */
  focusField?: ShotEditFocusField;
  /** Changing it focuses `focusField` again while the editor is already open. */
  focusRequest?: number;
}

export type ShotEditFocusField = "action" | "action_start";

const inputClass = cn(
  "block w-full rounded-md border border-input bg-background px-3 py-2 text-sm",
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
  "aria-[invalid=true]:border-destructive disabled:cursor-not-allowed disabled:opacity-60",
);

export function ShotEditPanel({
  shot,
  characters = [],
  shots,
  isSaving,
  fieldErrors,
  formError,
  review,
  onSave,
  onClose,
  onDirtyChange,
  focusField = "action",
  focusRequest = 0,
}: ShotEditPanelProps) {
  const { t, i18n: i18nInstance } = useTranslation("shot-board");
  // Rebuilt on a language change so validation messages follow the UI language.
  const schema = useMemo(
    () => shotEditSchema(shot),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shot, i18nInstance.language],
  );
  const headingId = useId();
  const idPrefix = useId();
  const form = useForm<ShotEditValues>({
    resolver: zodResolver(schema),
    defaultValues: shotEditDefaults(shot),
    mode: "onSubmit",
  });
  const {
    register,
    handleSubmit,
    setError,
    setFocus,
    watch,
    formState: { errors, isDirty },
  } = form;

  useEffect(() => {
    setFocus(focusField);
  }, [setFocus, focusField, focusRequest]);

  // The open editor is something a global shortcut must not close the workspace under.
  useRegisterOpenOverlay();
  const dirtyCallback = useRef(onDirtyChange);
  dirtyCallback.current = onDirtyChange;
  useEffect(() => {
    dirtyCallback.current?.(isDirty);
  }, [isDirty]);
  useEffect(() => () => dirtyCallback.current?.(false), []);

  // After a successful save the submitted values become the new baseline.
  const { reset, getValues } = form;
  useEffect(() => {
    if (review) reset(getValues());
  }, [review, reset, getValues]);

  useEffect(() => {
    for (const [field, message] of Object.entries(fieldErrors) as Array<[ShotEditField, string]>) {
      setError(field, { type: "server", message });
    }
  }, [fieldErrors, setError]);

  const candidates = previousShotCandidates(shot, shots);
  // The handoff lint compares this shot's start with the end of the shot right before it in
  // the same scene, so show that end next to the start field.
  const handoffPrevious = shots.find(
    (candidate) =>
      candidate.scene_id === shot.scene_id && candidate.sequence_index === shot.sequence_index - 1,
  );
  const continuityMode = watch("continuity_mode");
  const subjects = watch("subject_codes");
  // Codes on the shot that the Story Bible does not list stay visible, so saving keeps them.
  const subjectOptions = [
    ...characters,
    ...subjects
      .filter((code) => !characters.some((character) => character.code === code))
      .map((code) => ({ code, name: code })),
  ];
  const toggleSubject = (code: string) => {
    const next = subjects.includes(code)
      ? subjects.filter((value) => value !== code)
      : [...subjects, code];
    form.setValue("subject_codes", next, { shouldDirty: true });
  };
  const previousShotId = watch("previous_shot_id");
  const chosenPrevious = previousShotId
    ? shots.find((candidate) => candidate.id === previousShotId)
    : undefined;
  const predecessorOutOfOrder = isPredecessorOutOfOrder(shot, chosenPrevious);
  const continuityChanged =
    continuityMode !== shot.continuity_mode || (previousShotId || null) !== shot.previous_shot_id;

  const fieldId = (field: ShotEditField) => `${idPrefix}-${field}`;
  const errorId = (field: ShotEditField) => `${idPrefix}-${field}-error`;
  const fieldProps = (field: ShotEditField) => ({
    id: fieldId(field),
    "aria-invalid": errors[field] ? true : undefined,
    "aria-describedby": errors[field] ? errorId(field) : undefined,
    disabled: isSaving,
  });
  const fieldError = (field: ShotEditField) =>
    errors[field]?.message ? (
      <p id={errorId(field)} className="text-xs text-destructive">
        {errors[field]?.message}
      </p>
    ) : null;

  const submit = handleSubmit((values) => {
    const update = buildShotUpdate(shot, values);
    if (Object.keys(update).length === 0) return;
    onSave(update);
  });

  return (
    <section
      aria-labelledby={headingId}
      data-testid={`shot-edit-panel-${shot.id}`}
      className="mt-4 rounded-lg border border-primary/40 bg-background/60 p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h4 id={headingId} className="font-semibold">
            {t("edit.title", { label: shotLabel(shot) })}
          </h4>
          <p className="mt-1 text-xs text-muted-foreground">{t("edit.hint")}</p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onClose}
          aria-label={t("edit.closeNamed", { label: shotLabel(shot) })}
        >
          <X aria-hidden="true" />
          {t("edit.close")}
        </Button>
      </div>

      {formError && (
        <p
          role="alert"
          className="mt-3 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
        >
          {formError}
        </p>
      )}

      <form className="mt-4 grid gap-4 md:grid-cols-2" onSubmit={submit} noValidate>
        <div className="space-y-1 md:col-span-2">
          <label htmlFor={fieldId("action")} className="text-sm font-medium">
            {t("edit.action")}
          </label>
          <textarea
            rows={3}
            maxLength={SHOT_LIMITS.actionMaxChars}
            className={inputClass}
            {...fieldProps("action")}
            {...register("action")}
          />
          {fieldError("action")}
        </div>

        <div className="space-y-1">
          <label htmlFor={fieldId("action_start")} className="text-sm font-medium">
            {t("edit.actionStart")}
          </label>
          <textarea
            rows={2}
            maxLength={SHOT_LIMITS.actionBoundaryMaxChars}
            className={inputClass}
            {...fieldProps("action_start")}
            {...register("action_start")}
          />
          {fieldError("action_start")}
          {handoffPrevious && (
            <p data-testid="edit-previous-action-end" className="text-xs text-muted-foreground">
              {t("edit.previousActionEnd", {
                label: shotLabel(handoffPrevious),
                value: handoffPrevious.action_end.trim() || "—",
              })}
            </p>
          )}
        </div>

        <div className="space-y-1">
          <label htmlFor={fieldId("action_end")} className="text-sm font-medium">
            {t("edit.actionEnd")}
          </label>
          <textarea
            rows={2}
            maxLength={SHOT_LIMITS.actionBoundaryMaxChars}
            className={inputClass}
            {...fieldProps("action_end")}
            {...register("action_end")}
          />
          {fieldError("action_end")}
        </div>

        <p className="text-xs text-muted-foreground md:col-span-2">{t("edit.boundaryHint")}</p>

        <div className="space-y-1">
          <label htmlFor={fieldId("duration_seconds")} className="text-sm font-medium">
            {t("edit.duration")}
          </label>
          <input
            type="number"
            step="0.1"
            min="0.1"
            max={SHOT_LIMITS.maxDurationSeconds}
            inputMode="decimal"
            className={inputClass}
            {...fieldProps("duration_seconds")}
            {...register("duration_seconds", { valueAsNumber: true })}
          />
          {fieldError("duration_seconds")}
        </div>

        <div className="space-y-1">
          <label htmlFor={fieldId("shot_size")} className="text-sm font-medium">
            {t("edit.shotSize")}
          </label>
          <input
            type="text"
            maxLength={SHOT_LIMITS.shotSizeMaxChars}
            className={inputClass}
            {...fieldProps("shot_size")}
            {...register("shot_size")}
          />
          {fieldError("shot_size")}
        </div>

        <div className="space-y-1">
          <label htmlFor={fieldId("camera_motion")} className="text-sm font-medium">
            {t("edit.cameraMotion")}
          </label>
          <input
            type="text"
            maxLength={SHOT_LIMITS.cameraMotionMaxChars}
            className={inputClass}
            {...fieldProps("camera_motion")}
            {...register("camera_motion")}
          />
          {fieldError("camera_motion")}
        </div>

        <div className="space-y-1">
          <label htmlFor={fieldId("approval_state")} className="text-sm font-medium">
            {t("edit.approval")}
          </label>
          <select
            className={inputClass}
            {...fieldProps("approval_state")}
            {...register("approval_state")}
          >
            {SHOT_APPROVAL_STATES.map((state) => (
              <option key={state} value={state}>
                {shotApprovalLabel(state)}
              </option>
            ))}
          </select>
          {fieldError("approval_state")}
        </div>

        <div className="space-y-1 md:col-span-2">
          <label htmlFor={fieldId("composition")} className="text-sm font-medium">
            {t("edit.composition")}
          </label>
          <textarea
            rows={2}
            maxLength={SHOT_LIMITS.compositionMaxChars}
            className={inputClass}
            {...fieldProps("composition")}
            {...register("composition")}
          />
          {fieldError("composition")}
        </div>

        <div className="space-y-1">
          <label htmlFor={fieldId("continuity_mode")} className="text-sm font-medium">
            {t("edit.continuityMode")}
          </label>
          <select
            className={inputClass}
            {...fieldProps("continuity_mode")}
            {...register("continuity_mode")}
          >
            {SHOT_CONTINUITY_MODES.map((mode) => (
              <option key={mode} value={mode}>
                {shotContinuityLabel(mode)}
              </option>
            ))}
          </select>
          {fieldError("continuity_mode")}
        </div>

        <div className="space-y-1">
          <label htmlFor={fieldId("previous_shot_id")} className="text-sm font-medium">
            {t("edit.previousShot")}
          </label>
          <select
            className={inputClass}
            {...fieldProps("previous_shot_id")}
            {...register("previous_shot_id")}
          >
            <option value="">{t("edit.noPrevious")}</option>
            {candidates.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {shotLabel(candidate)}
              </option>
            ))}
            {shot.previous_shot_id &&
              !candidates.some((candidate) => candidate.id === shot.previous_shot_id) && (
                <option value={shot.previous_shot_id}>
                  {t("edit.notInScene", { id: shot.previous_shot_id })}
                </option>
              )}
          </select>
          {fieldError("previous_shot_id")}
          {predecessorOutOfOrder && chosenPrevious && (
            <p
              role="note"
              data-testid="edit-predecessor-warning"
              className="flex items-start gap-1 text-xs text-warning"
            >
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              {t("edit.predecessorWarning", {
                warning: predecessorOrderWarning(),
                previous: shotLabel(chosenPrevious),
                previousIndex: chosenPrevious.sequence_index,
                index: shot.sequence_index,
              })}
            </p>
          )}
        </div>

        <fieldset className="space-y-1.5 md:col-span-2" disabled={isSaving}>
          <legend className="text-sm font-medium">{t("edit.subjects")}</legend>
          {subjectOptions.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t("edit.noCharacters")}</p>
          ) : (
            <div className="flex flex-wrap gap-1.5" data-testid="edit-subjects">
              {subjectOptions.map((option) => {
                const on = subjects.includes(option.code);
                return (
                  <button
                    key={option.code}
                    type="button"
                    role="checkbox"
                    aria-checked={on}
                    onClick={() => toggleSubject(option.code)}
                    title={option.code}
                    className={cn(
                      "rounded-full border px-3 py-1 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                      on
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border text-muted-foreground hover:bg-accent hover:text-foreground",
                    )}
                  >
                    {option.name}
                  </button>
                );
              })}
            </div>
          )}
          <p className="text-xs text-muted-foreground">{t("edit.subjectsHint")}</p>
          {fieldError("subject_codes")}
        </fieldset>

        <div className="space-y-1.5 md:col-span-2">
          <label
            htmlFor={fieldId("emotion")}
            className="flex items-center gap-1.5 text-sm font-medium"
          >
            <Smile className="size-3.5 text-muted-foreground" aria-hidden="true" />
            {t("edit.emotion")}
          </label>
          <textarea
            rows={2}
            placeholder={t("edit.emotionPlaceholder")}
            className={cn(inputClass, "placeholder:text-muted-foreground")}
            {...fieldProps("emotion")}
            {...register("emotion")}
          />
          {fieldError("emotion")}
        </div>

        <div className="space-y-1.5 md:col-span-2">
          <label
            htmlFor={fieldId("lighting")}
            className="flex items-center gap-1.5 text-sm font-medium"
          >
            <Sun className="size-3.5 text-muted-foreground" aria-hidden="true" />
            {t("edit.lighting")}
          </label>
          <textarea
            rows={2}
            placeholder={t("edit.lightingPlaceholder")}
            className={cn(inputClass, "placeholder:text-muted-foreground")}
            {...fieldProps("lighting")}
            {...register("lighting")}
          />
          {fieldError("lighting")}
        </div>

        <div className="space-y-1.5 md:col-span-2">
          <label
            htmlFor={fieldId("screen_direction")}
            className="flex items-center gap-1.5 text-sm font-medium"
          >
            <ArrowLeftRight className="size-3.5 text-muted-foreground" aria-hidden="true" />
            {t("edit.screenDirection")}
          </label>
          <textarea
            rows={2}
            placeholder={t("edit.screenDirectionPlaceholder")}
            className={cn(inputClass, "placeholder:text-muted-foreground")}
            {...fieldProps("screen_direction")}
            aria-describedby={[
              `${fieldId("screen_direction")}-hint`,
              errors.screen_direction ? errorId("screen_direction") : null,
            ]
              .filter(Boolean)
              .join(" ")}
            {...register("screen_direction")}
          />
          <p id={`${fieldId("screen_direction")}-hint`} className="text-xs text-muted-foreground">
            {t("edit.screenDirectionHint")}
          </p>
          {fieldError("screen_direction")}
        </div>

        <div className="space-y-1.5 md:col-span-2">
          <label
            htmlFor={fieldId("continuity_state")}
            className="flex items-center gap-1.5 text-sm font-medium"
          >
            <Link2 className="size-3.5 text-muted-foreground" aria-hidden="true" />
            {t("edit.continuityState")}
          </label>
          <textarea
            rows={2}
            placeholder={t("edit.continuityStatePlaceholder")}
            className={cn(inputClass, "placeholder:text-muted-foreground")}
            {...fieldProps("continuity_state")}
            aria-describedby={[
              `${fieldId("continuity_state")}-hint`,
              errors.continuity_state ? errorId("continuity_state") : null,
            ]
              .filter(Boolean)
              .join(" ")}
            {...register("continuity_state")}
          />
          <p id={`${fieldId("continuity_state")}-hint`} className="text-xs text-muted-foreground">
            {t("edit.continuityStateHint")}
          </p>
          {fieldError("continuity_state")}
        </div>

        <div className="space-y-1.5 md:col-span-2">
          <label htmlFor={fieldId("audio_notes")} className="text-sm font-medium">
            {t("edit.audioNotes")}
          </label>
          <textarea
            rows={3}
            className={inputClass}
            {...fieldProps("audio_notes")}
            {...register("audio_notes")}
          />
          {fieldError("audio_notes")}
        </div>

        <div className="space-y-1.5 md:col-span-2">
          <label htmlFor={fieldId("shot_negative_prompt")} className="text-sm font-medium">
            {t("edit.negative")}
          </label>
          <textarea
            rows={3}
            className={inputClass}
            {...fieldProps("shot_negative_prompt")}
            {...register("shot_negative_prompt")}
          />
          {fieldError("shot_negative_prompt")}
        </div>

        {continuityChanged && shot.first_frame_asset_id && (
          <p
            role="note"
            className="rounded-md border border-warning/30 bg-warning/5 p-2 text-xs text-warning md:col-span-2"
          >
            {t("edit.continuityClears")}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2 md:col-span-2">
          <Button type="submit" disabled={isSaving || !isDirty}>
            {isSaving ? (
              <LoaderCircle className="animate-spin" aria-hidden="true" />
            ) : (
              <Save aria-hidden="true" />
            )}
            {isSaving ? t("saving") : t("edit.save")}
          </Button>
          <Button type="button" variant="outline" onClick={onClose} disabled={isSaving}>
            {t("cancel")}
          </Button>
        </div>
      </form>

      {review && (
        <section
          aria-label={t("edit.reviewRegion")}
          data-testid="shot-review-result"
          className="mt-5 space-y-3 border-t border-border pt-4"
        >
          <p role="status" className="text-sm font-medium text-success">
            {t("edit.saved", {
              approval: shotApprovalLabel(review.approval_state),
              generation: shotGenerationLabel(review.generation_state),
            })}
          </p>
          <div className="space-y-1">
            <p id={`${idPrefix}-prompt-label`} className="text-sm font-medium">
              {t("details.finalPrompt")}
            </p>
            <p
              aria-labelledby={`${idPrefix}-prompt-label`}
              data-testid="shot-review-prompt"
              className="whitespace-pre-wrap break-words rounded-md border border-border bg-muted/40 p-3 text-sm"
            >
              {review.prompt_final || t("edit.emptyPrompt")}
            </p>
            <p className="text-xs text-muted-foreground">
              {t("details.promptHash")} <code className="break-all">{review.prompt_hash}</code>
            </p>
          </div>
          <ShotLintReport issues={review.lint_report} label={t("edit.linterAfterSave")} />
        </section>
      )}
    </section>
  );
}
