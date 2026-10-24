import { LoaderCircle, Subtitles, Wand2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  MAX_TRANSITION_DURATION_SECONDS,
  type AssemblySettings,
} from "@/features/timeline-editor/assembly-settings";

const FIELD =
  "h-9 w-full rounded-lg border border-input bg-secondary/40 px-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

interface SequenceSettingsProps {
  value: AssemblySettings;
  onChange: (patch: Partial<AssemblySettings>) => void;
  hasTimeline: boolean;
  isAssembling: boolean;
  /** Re-assembling would replace unsaved clip edits, so it waits for save or discard. */
  assembleDisabled: boolean;
  onAssemble: () => void;
  errorMessage: string | null;
}

/**
 * How a timeline is assembled from the shots' selected takes: name, default transition, missing
 * shots, a background-music entry and subtitle cues. Assembling replaces the whole sequence.
 */
export function SequenceSettings({
  value,
  onChange,
  hasTimeline,
  isAssembling,
  assembleDisabled,
  onAssemble,
  errorMessage,
}: SequenceSettingsProps) {
  const { t } = useTranslation("timeline-editor");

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
      <p className="text-xs text-muted-foreground">{t("settings.transitionHint")}</p>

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
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            checked={value.includeBgm}
            onChange={(event) => onChange({ includeBgm: event.target.checked })}
            className="mt-0.5"
          />
          <span>{t("settings.reserveBgm")}</span>
        </label>
      </div>

      {value.includeBgm && (
        <>
          <p className="text-xs text-warning">{t("settings.bgmWarning")}</p>
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1.5">
              <span className="text-xs text-muted-foreground">{t("settings.bgmName")}</span>
              <input
                value={value.bgmName}
                onChange={(event) => onChange({ bgmName: event.target.value })}
                className={FIELD}
              />
            </label>
            <label className="space-y-1.5">
              <span className="text-xs text-muted-foreground">{t("settings.bgmVolume")}</span>
              <input
                type="number"
                step="0.1"
                min={0}
                max={1}
                value={value.bgmVolume}
                onChange={(event) => onChange({ bgmVolume: Number(event.target.value) })}
                className={FIELD}
              />
            </label>
          </div>
        </>
      )}

      <div className="grid grid-cols-[6rem_minmax(0,1fr)] gap-2">
        <label className="space-y-1.5">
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
      <p className="text-xs text-muted-foreground">{t("settings.subtitleNote")}</p>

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
