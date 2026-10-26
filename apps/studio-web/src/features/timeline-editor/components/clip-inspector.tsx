import { ArrowLeft, ArrowRight, Info, Scissors, Trash2, Volume2, VolumeX } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmActionDialog } from "@/components/shared/confirm-action-dialog";
import { Button } from "@/components/ui/button";
import { MAX_AUDIO_VOLUME, MAX_CLIP_FADE_SECONDS } from "@/features/timeline-editor/audio-tracks";
import {
  MAX_CLIP_TRANSITION_SECONDS,
  MAX_TRIM_SECONDS,
  type ClipFieldErrors,
  type ClipLayout,
  type ClipPatch,
  type DraftClip,
} from "@/features/timeline-editor/clip-draft";
import { formatTimecode } from "@/features/timeline-editor/timecode";
import { formatSeconds } from "@/lib/i18n/formatters";
import { cn } from "@/lib/utils";

/** Empty input becomes NaN so validation can flag it instead of silently saving 0. */
function parseSeconds(raw: string): number {
  return raw.trim() === "" ? Number.NaN : Number(raw);
}

function inputValue(value: number): number | "" {
  return Number.isFinite(value) ? value : "";
}

interface NumberFieldProps {
  label: string;
  value: number;
  min: number;
  max?: number;
  disabled?: boolean;
  error?: string;
  hint?: ReactNode;
  step?: number;
  onChange: (value: number) => void;
}

function NumberField({
  label,
  value,
  min,
  max,
  disabled,
  error,
  hint,
  step = 0.1,
  onChange,
}: NumberFieldProps) {
  const id = useId();
  const describedBy = [error ? `${id}-error` : null, hint ? `${id}-hint` : null]
    .filter(Boolean)
    .join(" ");
  return (
    <div className="space-y-1 text-xs">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      <input
        id={id}
        type="number"
        inputMode="decimal"
        step={step}
        min={min}
        max={max}
        disabled={disabled}
        value={inputValue(value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
        onChange={(event) => onChange(parseSeconds(event.target.value))}
        className={cn(
          "h-8 w-full rounded-lg border bg-background px-2.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
          error ? "border-destructive" : "border-input",
        )}
      />
      {hint && (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

interface ClipInspectorProps {
  clip: DraftClip;
  index: number;
  count: number;
  layout: ClipLayout | undefined;
  /** Where the clip starts on the sequence ruler (title card included). */
  startSeconds: number;
  errors: ClipFieldErrors;
  /** A 422 from the last save that the server attributed to this clip. */
  serverError: string | null;
  fps: number | undefined;
  disabled?: boolean;
  onPatch: (patch: ClipPatch) => void;
  onMove: (to: number) => void;
  onRemove: () => void;
}

/** Editable details of the selected draft clip: trims, transition, gap, order and removal. */
export function ClipInspector({
  clip,
  index,
  count,
  layout,
  startSeconds,
  errors,
  serverError,
  fps,
  disabled = false,
  onPatch,
  onMove,
  onRemove,
}: ClipInspectorProps) {
  const { t } = useTranslation("timeline-editor");
  const transitionId = useId();
  const [confirmingRemoveKey, setConfirmingRemoveKey] = useState<string | null>(null);
  const isFirst = index === 0;
  const isConfirmingRemove = confirmingRemoveKey === clip.key;
  const effective = layout?.effectiveSeconds ?? 0;
  const noSourceAudio = clip.sourceHasAudio === false;
  const fadeMax = Math.min(MAX_CLIP_FADE_SECONDS, effective);
  const audioHintId = useId();

  return (
    <div className="space-y-3">
      <dl className="space-y-1.5 text-xs">
        <div className="flex items-center justify-between gap-2">
          <dt className="text-muted-foreground">{t("clipInspector.clip")}</dt>
          <dd className="font-mono font-semibold">
            {t("clipInspector.position", { n: index + 1, count })}
            {clip.savedPosition !== index + 1
              ? t("clipInspector.savedAs", { n: clip.savedPosition })
              : ""}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-2">
          <dt className="text-muted-foreground">{t("clipInspector.shot")}</dt>
          <dd className="min-w-0 truncate font-mono">{clip.shotId ?? "—"}</dd>
        </div>
        <div className="flex items-center justify-between gap-2">
          <dt className="text-muted-foreground">{t("clipInspector.take")}</dt>
          <dd className="min-w-0 truncate font-mono">
            {clip.takeId ?? t("clipInspector.unassigned")}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-2">
          <dt className="text-muted-foreground">{t("clipInspector.startsAt")}</dt>
          <dd
            className="font-mono"
            data-testid="clip-starts-at"
            title={t("clipInspector.startsAtHint")}
          >
            {formatTimecode(startSeconds, fps)}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-2">
          <dt className="text-muted-foreground">{t("clipInspector.effectiveDuration")}</dt>
          <dd className="font-mono" data-testid="clip-effective-duration">
            {t("clipInspector.effectiveValue", {
              effective: formatSeconds(effective),
              source: formatSeconds(clip.sourceDurationSeconds),
            })}
          </dd>
        </div>
      </dl>

      {errors.source && <p className="text-xs text-destructive">{errors.source}</p>}

      <fieldset className="space-y-2 border-t border-border pt-2.5" disabled={disabled}>
        <legend className="flex items-center gap-1.5 text-xs font-semibold">
          <Scissors className="size-3.5 text-primary" aria-hidden="true" />
          {t("clipInspector.trim")}
        </legend>
        <div className="grid grid-cols-2 gap-2">
          <NumberField
            label={t("clipInspector.trimStart")}
            value={clip.trimStartSeconds}
            min={0}
            max={MAX_TRIM_SECONDS}
            error={errors.trimStart}
            onChange={(value) => onPatch({ trimStartSeconds: value })}
          />
          <NumberField
            label={t("clipInspector.trimEnd")}
            value={clip.trimEndSeconds}
            min={0}
            max={MAX_TRIM_SECONDS}
            error={errors.trimEnd}
            onChange={(value) => onPatch({ trimEndSeconds: value })}
          />
        </div>
        {errors.trims && (
          <p role="alert" className="text-xs text-destructive">
            {errors.trims}
          </p>
        )}
      </fieldset>

      <fieldset className="space-y-2 border-t border-border pt-2.5" disabled={disabled}>
        <legend className="text-xs font-semibold">{t("clipInspector.placement")}</legend>
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1 text-xs">
            <label htmlFor={transitionId} className="font-medium">
              {t("clipInspector.transitionIn")}
            </label>
            <select
              id={transitionId}
              value={isFirst ? "hard_cut" : clip.transitionType}
              disabled={isFirst}
              onChange={(event) =>
                onPatch({
                  transitionType:
                    event.target.value === "cross_dissolve" ? "cross_dissolve" : "hard_cut",
                })
              }
              className="h-8 w-full rounded-lg border border-input bg-background px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
            >
              <option value="hard_cut">{t("clipInspector.hardCut")}</option>
              <option value="cross_dissolve">{t("clipInspector.crossDissolve")}</option>
            </select>
          </div>
          <NumberField
            label={t("clipInspector.dissolve")}
            value={
              isFirst || clip.transitionType === "hard_cut" ? 0 : clip.transitionDurationSeconds
            }
            min={0}
            max={MAX_CLIP_TRANSITION_SECONDS}
            disabled={isFirst || clip.transitionType === "hard_cut"}
            error={isFirst ? undefined : errors.transition}
            onChange={(value) => onPatch({ transitionDurationSeconds: value })}
          />
        </div>
        {isFirst && (
          <p className="text-xs text-muted-foreground">{t("clipInspector.firstClipHardCut")}</p>
        )}
        <NumberField
          label={t("clipInspector.gapBefore")}
          value={clip.gapBeforeSeconds}
          min={0}
          error={errors.gap}
          hint={isFirst ? t("clipInspector.gapHintFirst") : t("clipInspector.gapHint")}
          onChange={(value) => onPatch({ gapBeforeSeconds: value })}
        />
      </fieldset>

      <fieldset
        className="space-y-2 border-t border-border pt-2.5"
        disabled={disabled || noSourceAudio}
        aria-describedby={noSourceAudio ? audioHintId : undefined}
        data-testid="clip-audio"
      >
        <legend className="flex items-center gap-1.5 text-xs font-semibold">
          {noSourceAudio ? (
            <VolumeX className="size-3.5 text-muted-foreground" aria-hidden="true" />
          ) : (
            <Volume2 className="size-3.5 text-primary" aria-hidden="true" />
          )}
          {t("clipInspector.audio")}
        </legend>
        {noSourceAudio && (
          <p id={audioHintId} className="text-xs" data-testid="clip-no-source-audio">
            <span className="font-semibold">{t("clipInspector.noSourceAudio")}</span>
            <span className="block text-muted-foreground">
              {t("clipInspector.noSourceAudioHint")}
            </span>
          </p>
        )}
        <div className="space-y-1 text-xs">
          <div className="flex justify-between">
            <label htmlFor={`${audioHintId}-volume`} className="font-medium">
              {t("clipInspector.volume")}
            </label>
            <output htmlFor={`${audioHintId}-volume`} className="font-mono">
              {t("clipInspector.volumeValue", {
                percent: Number.isFinite(clip.volume) ? Math.round(clip.volume * 100) : "—",
              })}
            </output>
          </div>
          <input
            id={`${audioHintId}-volume`}
            type="range"
            min={0}
            max={MAX_AUDIO_VOLUME}
            step={0.05}
            value={Number.isFinite(clip.volume) ? clip.volume : 0}
            aria-invalid={errors.volume ? true : undefined}
            onChange={(event) => onPatch({ volume: Number(event.target.value) })}
            className="w-full accent-primary disabled:opacity-50"
          />
          {errors.volume && <p className="text-destructive">{errors.volume}</p>}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <NumberField
            label={t("clipInspector.fadeIn")}
            value={clip.fadeInSeconds}
            min={0}
            max={fadeMax}
            error={errors.fadeIn}
            onChange={(value) => onPatch({ fadeInSeconds: value })}
          />
          <NumberField
            label={t("clipInspector.fadeOut")}
            value={clip.fadeOutSeconds}
            min={0}
            max={fadeMax}
            error={errors.fadeOut}
            onChange={(value) => onPatch({ fadeOutSeconds: value })}
          />
        </div>
        <p className="text-xs text-muted-foreground">
          {t("clipInspector.fadeHint", { max: formatSeconds(fadeMax) })}
        </p>
      </fieldset>

      {serverError && (
        <p role="alert" className="text-xs text-destructive">
          {t("clipInspector.serverRejected", { message: serverError })}
        </p>
      )}

      <div className="flex flex-wrap gap-2 border-t border-border pt-2.5">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || isFirst}
          onClick={() => onMove(index - 1)}
        >
          <ArrowLeft aria-hidden="true" />
          {t("clipInspector.moveLeft")}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || index >= count - 1}
          onClick={() => onMove(index + 1)}
        >
          <ArrowRight aria-hidden="true" />
          {t("clipInspector.moveRight")}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="text-destructive"
          disabled={disabled || isConfirmingRemove}
          onClick={() => setConfirmingRemoveKey(clip.key)}
        >
          <Trash2 aria-hidden="true" />
          {t("clipInspector.remove")}
        </Button>
      </div>

      {isConfirmingRemove && (
        <ConfirmActionDialog
          title={t("clipInspector.removeTitle", { n: index + 1 })}
          confirmLabel={t("clipInspector.removeConfirm")}
          destructive
          onConfirm={() => {
            setConfirmingRemoveKey(null);
            onRemove();
          }}
          onCancel={() => setConfirmingRemoveKey(null)}
        >
          <p>{t("clipInspector.removeBody", { shot: clip.shotId ?? t("clipInspector.custom") })}</p>
        </ConfirmActionDialog>
      )}

      <p className="flex items-start gap-1.5 border-t border-border pt-2.5 text-xs text-muted-foreground">
        <Info className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
        {t("clipInspector.moveNote")}
      </p>
    </div>
  );
}
