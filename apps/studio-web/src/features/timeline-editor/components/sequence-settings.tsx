import { LoaderCircle, Subtitles, Type, Wand2 } from "lucide-react";
import { useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { InfoHint } from "@/components/shared/info-hint";
import { Button } from "@/components/ui/button";
import {
  MAX_TRANSITION_DURATION_SECONDS,
  type AssemblySettings,
} from "@/features/timeline-editor/assembly-settings";
import {
  MAX_TITLE_CARD_SECONDS,
  MAX_TITLE_CARD_TEXT_CHARS,
  type TitleCard,
  type TitleCardErrors,
} from "@/features/timeline-editor/title-card";

const FIELD =
  "h-9 w-full rounded-lg border border-input bg-secondary/40 px-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

interface SequenceSettingsProps {
  value: AssemblySettings;
  onChange: (patch: Partial<AssemblySettings>) => void;
  /** The title card the fields show: typed values, else the saved sequence's card. */
  title: TitleCard;
  titleErrors: TitleCardErrors;
  hasTimeline: boolean;
  isAssembling: boolean;
  /** Re-assembling would replace unsaved clip edits, so it waits for save or discard. */
  assembleDisabled: boolean;
  onAssemble: () => void;
  errorMessage: string | null;
  /** The music tracks editor, shown between the title card and the subtitles. */
  musicSection?: ReactNode;
}

/**
 * How a timeline is assembled from the shots' selected takes: name, default transition, missing
 * shots, a title card, the music tracks (`musicSection`) and subtitle cues. Assembling replaces the
 * whole sequence.
 */
export function SequenceSettings({
  value,
  onChange,
  title,
  titleErrors,
  hasTimeline,
  isAssembling,
  assembleDisabled,
  onAssemble,
  errorMessage,
  musicSection,
}: SequenceSettingsProps) {
  const { t } = useTranslation("timeline-editor");
  const idPrefix = useId();
  const titleTextErrorId = `${idPrefix}-title-text-error`;
  const titleDurationErrorId = `${idPrefix}-title-duration-error`;
  const titleHintId = `${idPrefix}-title-hint`;

  return (
    <div className="space-y-4 text-sm">
      <label className="block space-y-1.5">
        <span className="text-xs text-muted-foreground">{t("settings.name")}</span>
        <input
          value={value.sequenceName}
          onChange={(event) => onChange({ sequenceName: event.target.value })}
          className={FIELD}
        />
      </label>

      <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-2">
        <label className="space-y-1.5">
          <span className="text-xs text-muted-foreground">{t("settings.transition")}</span>
          <select
            value={value.defaultTransition}
            onChange={(event) => {
              const next = event.target.value;
              onChange(
                next === "cross_dissolve" && value.transitionDuration === 0
                  ? { defaultTransition: next, transitionDuration: 0.5 }
                  : { defaultTransition: next },
              );
            }}
            className={FIELD}
          >
            <option value="hard_cut">{t("settings.hardCut")}</option>
            <option value="cross_dissolve">{t("settings.crossDissolve")}</option>
          </select>
        </label>
        <label className="space-y-1.5">
          <span className="text-xs text-muted-foreground">{t("settings.transitionDuration")}</span>
          <input
            type="number"
            step="0.1"
            min={0}
            max={MAX_TRANSITION_DURATION_SECONDS}
            disabled={value.defaultTransition === "hard_cut"}
            value={value.transitionDuration}
            onChange={(event) => onChange({ transitionDuration: Number(event.target.value) })}
            className={FIELD}
          />
        </label>
      </div>
      <div className="-mt-2 flex justify-end">
        <InfoHint label={t("settings.hintTransition")}>{t("settings.transitionHint")}</InfoHint>
      </div>

      <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-2">
        <label className="space-y-1.5">
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <Type className="size-3" aria-hidden="true" />
            {t("settings.titleText")}
          </span>
          <textarea
            rows={2}
            value={title.text}
            maxLength={MAX_TITLE_CARD_TEXT_CHARS + 1}
            aria-invalid={titleErrors.text ? true : undefined}
            aria-describedby={titleErrors.text ? `${titleTextErrorId} ${titleHintId}` : titleHintId}
            onChange={(event) => onChange({ titleText: event.target.value })}
            className="w-full rounded-lg border border-input bg-secondary/40 px-2.5 py-1.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring aria-invalid:border-destructive"
          />
        </label>
        <label className="space-y-1.5">
          <span className="text-xs text-muted-foreground">{t("settings.titleDuration")}</span>
          <input
            type="number"
            step="0.5"
            min={0}
            max={MAX_TITLE_CARD_SECONDS}
            value={Number.isFinite(title.durationSeconds) ? title.durationSeconds : ""}
            aria-invalid={titleErrors.duration ? true : undefined}
            aria-describedby={
              titleErrors.duration ? `${titleDurationErrorId} ${titleHintId}` : titleHintId
            }
            onChange={(event) =>
              onChange({
                titleDurationSeconds:
                  event.target.value.trim() === "" ? Number.NaN : Number(event.target.value),
              })
            }
            className={`${FIELD} aria-invalid:border-destructive`}
          />
        </label>
      </div>
      {titleErrors.text && (
        <p id={titleTextErrorId} className="text-xs text-destructive">
          {t(`titleValidation.${titleErrors.text}`, { max: MAX_TITLE_CARD_TEXT_CHARS })}
        </p>
      )}
      {titleErrors.duration && (
        <p id={titleDurationErrorId} className="text-xs text-destructive">
          {t(`titleValidation.${titleErrors.duration}`, { max: MAX_TITLE_CARD_SECONDS })}
        </p>
      )}
      <p id={titleHintId} className="text-xs text-muted-foreground">
        {t("settings.titleHint", { max: MAX_TITLE_CARD_SECONDS })}
      </p>

      <div className="space-y-2 rounded-xl border border-border bg-secondary/30 p-3 text-xs">
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={value.allowMissingShots}
            onChange={(event) => onChange({ allowMissingShots: event.target.checked })}
            className="mt-0.5"
          />
          <span>{t("settings.allowMissing")}</span>
        </label>
      </div>

      {musicSection}

      {/* Stacked: the inspector is too narrow for the format label beside the cue editor. */}
      <div className="grid gap-3">
        <label className="block max-w-40 space-y-1.5">
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <Subtitles className="size-3" aria-hidden="true" />
            {t("settings.subtitleFormat")}
          </span>
          <select
            value={value.subtitleFormat}
            onChange={(event) => onChange({ subtitleFormat: event.target.value })}
            className={FIELD}
          >
            <option value="srt">SRT</option>
            <option value="vtt">WebVTT</option>
          </select>
        </label>
        <label className="space-y-1.5">
          <span className="text-xs text-muted-foreground">{t("settings.subtitleCues")}</span>
          <textarea
            rows={3}
            value={value.subtitleContent}
            onChange={(event) => onChange({ subtitleContent: event.target.value })}
            placeholder={`1\n00:00:00,000 --> 00:00:04,000\n${t("settings.subtitlePlaceholderLine")}`}
            className="w-full rounded-lg border border-input bg-secondary/40 px-2.5 py-1.5 font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </label>
      </div>
      <div className="-mt-2 flex justify-end">
        <InfoHint label={t("settings.hintSubtitles")}>{t("settings.subtitleNote")}</InfoHint>
      </div>

      {hasTimeline && (
        <Button
          type="button"
          variant="outline"
          className="w-full"
          disabled={isAssembling || assembleDisabled}
          onClick={onAssemble}
        >
          {isAssembling ? (
            <LoaderCircle className="animate-spin" aria-hidden="true" />
          ) : (
            <Wand2 aria-hidden="true" />
          )}
          {isAssembling ? t("sequence.assembling") : t("sequence.reassemble")}
        </Button>
      )}
      {errorMessage && (
        <p role="alert" className="text-xs text-destructive">
          {errorMessage}
        </p>
      )}
    </div>
  );
}
