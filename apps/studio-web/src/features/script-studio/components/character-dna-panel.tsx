import {
  Eye,
  Fingerprint,
  Gem,
  Hourglass,
  PersonStanding,
  ScanFace,
  Scissors,
  Smile,
  type LucideIcon,
} from "lucide-react";
import type { FieldErrors, UseFormRegister } from "react-hook-form";
import { useTranslation } from "react-i18next";
import {
  BIBLE_ENTRY_LIMITS,
  CHARACTER_DNA_FIELDS,
  characterDnaFilledCount,
  composeCharacterTraits,
  type BibleEntryFormValues,
  type CharacterDna,
  type CharacterDnaKey,
} from "@/features/script-studio/state";
import { cn } from "@/lib/utils";

const DNA_ICONS: Record<CharacterDnaKey, LucideIcon> = {
  face: ScanFace,
  eyes: Eye,
  hair: Scissors,
  build: PersonStanding,
  apparent_age: Hourglass,
  expression: Smile,
  signature_detail: Gem,
};

interface CharacterDnaPanelProps {
  idPrefix: string;
  dna: CharacterDna;
  /** The free description and acting cue, compiled before and after the DNA. */
  traits: string;
  register: UseFormRegister<BibleEntryFormValues>;
  errors: FieldErrors<BibleEntryFormValues>;
  disabled: boolean;
}

/**
 * The character's fixed identity as a spec sheet: one row per DNA field, then the exact text
 * every prompt with the character gets.
 */
export function CharacterDnaPanel({
  idPrefix,
  dna,
  traits,
  register,
  errors,
  disabled,
}: CharacterDnaPanelProps) {
  const { t } = useTranslation("script-studio");
  const total = CHARACTER_DNA_FIELDS.length;
  const filled = characterDnaFilledCount(dna);
  const preview = composeCharacterTraits(traits, dna);
  const titleId = `${idPrefix}-dna-title`;
  const descriptionId = `${idPrefix}-dna-description`;

  return (
    <fieldset
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      data-testid="character-dna-panel"
      className="@container overflow-hidden rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-strong)] md:col-span-2"
    >
      <div className="flex items-start gap-3 px-4 pt-4 pb-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-[var(--glass-border)] bg-foreground/5">
          <Fingerprint className="size-4" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <h4 id={titleId} className="text-sm font-semibold tracking-tight">
              {t("bible.editor.dna.title")}
            </h4>
            <div className="flex items-center gap-2" data-testid="character-dna-completeness">
              <div className="flex gap-0.5" aria-hidden="true">
                {CHARACTER_DNA_FIELDS.map(({ key }) => (
                  <span
                    key={key}
                    className={cn(
                      "h-1 w-2.5 rounded-full transition-colors duration-[var(--duration-base)]",
                      dna[key].trim() ? "bg-foreground" : "bg-foreground/15",
                    )}
                  />
                ))}
              </div>
              <span
                aria-hidden="true"
                className={cn(
                  "font-mono text-xs tabular-nums",
                  filled === total ? "text-success" : "text-muted-foreground",
                )}
              >
                {t("bible.editor.dna.completeness", { count: filled, total })}
              </span>
              <span className="sr-only">{t("bible.card.dnaAria", { count: filled, total })}</span>
            </div>
          </div>
          <p id={descriptionId} className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {t("bible.editor.dna.subtitle")}
          </p>
        </div>
      </div>

      <div className="divide-y divide-[var(--glass-border)] border-y border-[var(--glass-border)]">
        {CHARACTER_DNA_FIELDS.map(({ key }) => {
          const Icon = DNA_ICONS[key];
          const id = `${idPrefix}-dna-${key}`;
          const errorId = `${id}-error`;
          const error = errors.dna?.[key]?.message;
          const signature = key === "signature_detail";
          const isFilled = dna[key].trim().length > 0;
          return (
            <div
              key={key}
              className={cn(
                "grid gap-x-3 gap-y-1 px-4 py-2 @md:grid-cols-[10.5rem_1fr] @md:items-center",
                signature && "bg-foreground/[0.035]",
              )}
            >
              <div className="flex items-center gap-2">
                <Icon
                  className={cn(
                    "size-3.5 shrink-0",
                    isFilled ? "text-foreground" : "text-muted-foreground",
                  )}
                  aria-hidden="true"
                />
                <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
                  {t(`bible.editor.dna.fields.${key}.label`)}
                </label>
                {signature && (
                  <span className="rounded-full border border-foreground/20 px-1.5 text-xs whitespace-nowrap text-foreground/80">
                    {t("bible.editor.dna.signatureBadge")}
                  </span>
                )}
              </div>
              <div className="min-w-0">
                <input
                  id={id}
                  type="text"
                  placeholder={t(`bible.editor.dna.fields.${key}.placeholder`)}
                  maxLength={BIBLE_ENTRY_LIMITS.mutableStringAttrMaxChars}
                  disabled={disabled}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? errorId : undefined}
                  className={cn(
                    // A visible field at rest (borderless inputs read as plain text), with
                    // placeholder examples at full muted contrast (≥ 6:1 in both themes).
                    "block w-full rounded-lg border border-input bg-background/40 px-2.5 py-1.5 text-sm",
                    "placeholder:text-muted-foreground hover:border-input",
                    "focus-visible:border-input focus-visible:bg-background/70 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                    "aria-[invalid=true]:border-destructive disabled:cursor-not-allowed disabled:opacity-60",
                    "transition-colors duration-[var(--duration-fast)]",
                  )}
                  {...register(`dna.${key}`)}
                />
                {error && (
                  <p id={errorId} className="px-2.5 text-xs text-destructive">
                    {error}
                  </p>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div className="space-y-1.5 bg-muted/60 px-4 py-3" data-testid="character-dna-preview">
        <p className="text-xs font-medium text-muted-foreground">
          {t("bible.editor.dna.previewLabel")}
        </p>
        <p className="max-h-40 overflow-y-auto font-mono text-xs leading-relaxed break-words text-foreground/85">
          {preview || t("bible.editor.dna.previewEmpty")}
        </p>
      </div>
    </fieldset>
  );
}
