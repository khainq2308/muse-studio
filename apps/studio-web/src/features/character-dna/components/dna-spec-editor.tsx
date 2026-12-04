import { AlertTriangle, Check, LoaderCircle, RotateCcw, Sparkles } from "lucide-react";
import type React from "react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmActionDialog } from "@/components/shared/confirm-action-dialog";
import { Button } from "@/components/ui/button";
import type { StoryBibleEntity } from "@/entities/story-bible/api";
import {
  type CharacterDnaOut,
  type DnaProfileV2,
  useApproveCharacterDnaFields,
  useChangeCharacterDnaFields,
  useUpgradeCharacterDna,
} from "@/features/character-dna/api";
import { DnaActionError } from "@/features/character-dna/components/dna-action-error";
import {
  buildDirtyChanges,
  extractDnaProfile,
  getPathValue,
  getRulesForPath,
  resolveApproximateColorSwatch,
} from "@/features/character-dna/dna-utils";
import { cn } from "@/lib/utils";

export type DnaEditorSection = "identity" | "physical" | "face" | "hair" | "wardrobe" | "props";

/** Unsaved edits of one character: exact backend field path -> new value. */
export type DnaDraft = Record<string, unknown>;

/** `Identity.role` values (`services/character_dna.py`). */
const ROLES = ["main", "supporting", "antagonist", "extra"] as const;

const INPUT_CLS =
  "w-full rounded-lg bg-muted/60 hover:bg-muted focus:bg-card border border-border focus:border-ring px-2.5 py-1.5 text-xs text-foreground focus:outline-none transition-colors";

function fieldId(path: string): string {
  return `dna-field-${path.replace(/[^\w]/g, "-")}`;
}

/** Numeric fields and their bounds (`Identity`, `Physical` in `services/character_dna.py`). */
const NUMBER_BOUNDS = {
  "identity.visual_age": { min: 0, max: 200, integer: true, step: 1 },
  "identity.story_age": { min: 0, max: 200, integer: true, step: 1 },
  "physical.head_to_body": { min: 2, max: 9, integer: false, step: 0.1 },
  // height_cm must be greater than 30.
  "physical.height_cm": { min: 30.1, max: 300, integer: false, step: 1 },
} as const;
type NumberPath = keyof typeof NUMBER_BOUNDS;

/** A number within bounds, `null` for an empty input, `undefined` when it is not a number. */
function parseBoundedNumber(
  raw: string,
  bounds: { min: number; max: number; integer: boolean } | undefined,
): number | null | undefined {
  if (!bounds) return undefined;
  const { min, max, integer } = bounds;
  const text = raw.trim();
  if (!text) return null;
  const value = integer ? Number(text) : Number.parseFloat(text);
  if (!Number.isFinite(value) || (integer && !Number.isInteger(value))) return undefined;
  return value < min || value > max ? undefined : value;
}

interface DnaSpecEditorProps {
  projectId: string;
  character: StoryBibleEntity;
  dna?: CharacterDnaOut;
  isLoading: boolean;
  /** Unsaved edits, kept by the page so they survive tab, mode and character switches. */
  draftValues: DnaDraft;
  onDraftChange: (next: DnaDraft) => void;
  activeSection?: DnaEditorSection;
  /** Display names of the cast by code name, to name the character a height is relative to. */
  castNames?: ReadonlyMap<string, string>;
  onSectionChange?: (section: DnaEditorSection) => void;
  className?: string;
}

export function DnaSpecEditor({
  projectId,
  character,
  dna,
  isLoading,
  draftValues,
  onDraftChange,
  onSectionChange,
  castNames,
  className,
}: DnaSpecEditorProps) {
  const { t } = useTranslation("character-dna");
  const codeName = character.code_name;

  const changeMutation = useChangeCharacterDnaFields(projectId, codeName);
  const approveMutation = useApproveCharacterDnaFields(projectId, codeName);
  const upgradeMutation = useUpgradeCharacterDna(projectId, codeName);
  const [confirmUpgrade, setConfirmUpgrade] = useState(false);
  /** Text typed into numeric inputs, kept while it is not (yet) a valid number. */
  const [numberText, setNumberText] = useState<Partial<Record<NumberPath, string>>>({});

  const profile = useMemo(() => extractDnaProfile(character, dna), [character, dna]);

  const [selectedFilter, setSelectedFilter] = useState<"all" | DnaEditorSection>("all");
  const handleSelectSection = (sec: "all" | DnaEditorSection) => {
    setSelectedFilter(sec);
    if (sec !== "all") onSectionChange?.(sec);
  };

  const invalidPaths = useMemo(
    () =>
      new Set(
        (Object.keys(numberText) as NumberPath[]).filter(
          (path) => parseBoundedNumber(numberText[path] ?? "", NUMBER_BOUNDS[path]) === undefined,
        ),
      ),
    [numberText],
  );

  const dirtyChanges = useMemo(
    () => buildDirtyChanges(profile, draftValues),
    [profile, draftValues],
  );
  const isDirty = dirtyChanges.length > 0;

  const proposedPaths = useMemo(
    () =>
      Object.entries(profile?.provenance ?? {})
        .filter(([, rec]) => rec.status === "proposed")
        .map(([path]) => path),
    [profile],
  );

  if (isLoading && !profile) {
    return (
      <div
        role="status"
        className="flex h-full items-center justify-center p-8 text-xs text-muted-foreground"
      >
        <LoaderCircle className="mr-2 size-4 animate-spin text-primary" aria-hidden="true" />
        {t("loading")}
      </div>
    );
  }

  if (!profile) {
    return (
      <section
        aria-label={t("editor.title")}
        className={cn("flex h-full flex-col space-y-4 p-5", className)}
      >
        <div className="space-y-3 rounded-xl border border-warning/30 bg-warning/10 p-4">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
            <div>
              <h3 className="text-xs font-semibold text-foreground">{t("nav.v1Notice")}</h3>
              <p className="mt-1 text-xs text-muted-foreground">
                {character.immutable_traits || t("missingValue")}
              </p>
            </div>
          </div>
          <Button
            size="sm"
            onClick={() => {
              upgradeMutation.reset();
              setConfirmUpgrade(true);
            }}
            disabled={upgradeMutation.isPending}
            className="gap-1.5 text-xs"
          >
            <Sparkles className="size-3.5" aria-hidden="true" />
            {upgradeMutation.isPending ? t("nav.upgrading") : t("nav.upgradeV2")}
          </Button>
        </div>
        {confirmUpgrade && (
          <ConfirmActionDialog
            title={t("nav.upgradeConfirmTitle", { name: character.display_name })}
            confirmLabel={t("nav.upgradeV2")}
            isSubmitting={upgradeMutation.isPending}
            error={
              upgradeMutation.error ? (
                <DnaActionError error={upgradeMutation.error} action={t("actions.upgrade")} />
              ) : undefined
            }
            onConfirm={() =>
              upgradeMutation.mutate(false, { onSuccess: () => setConfirmUpgrade(false) })
            }
            onCancel={() => setConfirmUpgrade(false)}
          >
            <p className="text-sm text-muted-foreground">{t("nav.upgradeConfirmBody")}</p>
          </ConfirmActionDialog>
        )}
      </section>
    );
  }

  const hasDraft = (path: string) => Object.prototype.hasOwnProperty.call(draftValues, path);

  const readFieldString = (path: string): string => {
    const raw = hasDraft(path) ? draftValues[path] : getPathValue(profile, path);
    if (raw === null || raw === undefined) return "";
    if (Array.isArray(raw)) return raw.join(", ");
    return String(raw);
  };

  const setDraftPath = (path: string, value: unknown) => {
    onDraftChange({ ...draftValues, [path]: value });
  };

  /** A numeric input keeps the typed text; only a valid number is drafted. */
  const setNumberDraft = (path: NumberPath, raw: string) => {
    setNumberText((prev) => ({ ...prev, [path]: raw }));
    const parsed = parseBoundedNumber(raw, NUMBER_BOUNDS[path]);
    if (parsed !== undefined) setDraftPath(path, parsed);
  };

  const handleSave = () => {
    if (dirtyChanges.length === 0 || invalidPaths.size > 0) return;
    changeMutation.mutate(
      { changes: dirtyChanges },
      {
        onSuccess: () => {
          setNumberText({});
          onDraftChange({});
        },
      },
    );
  };

  const handleDiscard = () => {
    setNumberText({});
    onDraftChange({});
  };

  const handleApprovePaths = (paths: string[]) => {
    if (paths.length > 0) approveMutation.mutate({ paths });
  };

  const showSection = (sec: DnaEditorSection) => selectedFilter === "all" || selectedFilter === sec;

  const sectionPills: Array<{ id: "all" | DnaEditorSection; label: string }> = [
    { id: "all", label: t("rules.filterAll") },
    { id: "identity", label: t("rail.identity") },
    { id: "physical", label: t("rail.physical") },
    { id: "face", label: t("rail.face") },
    { id: "hair", label: t("rail.hair") },
    { id: "wardrobe", label: t("rail.wardrobe") },
    { id: "props", label: t("rail.props") },
  ];

  const firstRelation = profile.physical?.height_relations?.[0];
  const rowProps = { profile, onApprove: handleApprovePaths };

  const textInput = (path: string, opts: { placeholder?: string; className?: string } = {}) => (
    <input
      id={fieldId(path)}
      type="text"
      value={readFieldString(path)}
      placeholder={opts.placeholder ?? t("missingValue")}
      onChange={(e: React.ChangeEvent<HTMLInputElement>) => setDraftPath(path, e.target.value)}
      className={cn(INPUT_CLS, opts.className)}
    />
  );

  const textArea = (path: string, rows: number) => (
    <textarea
      id={fieldId(path)}
      rows={rows}
      value={readFieldString(path)}
      placeholder={t("missingValue")}
      onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setDraftPath(path, e.target.value)}
      className={cn(INPUT_CLS, "resize-none leading-relaxed")}
    />
  );

  const numberInput = (
    path: NumberPath,
    opts: { ariaLabel?: string; className?: string; withId?: boolean } = {},
  ) => {
    const bounds = NUMBER_BOUNDS[path];
    return (
      <input
        id={opts.withId === false ? undefined : fieldId(path)}
        type="number"
        inputMode={bounds.integer ? "numeric" : "decimal"}
        min={bounds.min}
        max={bounds.max}
        step={bounds.step}
        aria-label={opts.ariaLabel}
        aria-invalid={invalidPaths.has(path) || undefined}
        value={numberText[path] ?? readFieldString(path)}
        placeholder={t("missingValue")}
        onChange={(e: React.ChangeEvent<HTMLInputElement>) => setNumberDraft(path, e.target.value)}
        className={cn(
          INPUT_CLS,
          "font-mono",
          invalidPaths.has(path) && "border-destructive",
          opts.className,
        )}
      />
    );
  };

  return (
    <section
      aria-label={t("editor.title")}
      data-testid="dna-spec-editor"
      className={cn("flex h-full flex-col justify-between overflow-hidden bg-card", className)}
    >
      <div
        role="group"
        aria-label={t("editor.sections")}
        className="flex shrink-0 items-center justify-between gap-0.5 overflow-x-auto border-b border-border bg-card px-1.5 py-1 [scrollbar-width:none]"
      >
        <span className="sr-only">{character.display_name}</span>
        {sectionPills.map((pill) => {
          const isActive = selectedFilter === pill.id;
          return (
            <button
              key={pill.id}
              type="button"
              aria-pressed={isActive}
              data-testid={pill.id === "all" ? "editor-section-all" : `editor-section-${pill.id}`}
              onClick={() => handleSelectSection(pill.id)}
              className={cn(
                "shrink-0 rounded-md px-1 py-0.5 text-xs font-medium whitespace-nowrap transition-colors",
                isActive
                  ? "bg-primary font-semibold text-primary-foreground shadow-2xs"
                  : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
              )}
            >
              {pill.label}
            </button>
          );
        })}
      </div>

      <div className="flex-1 divide-y divide-border overflow-y-auto">
        {proposedPaths.length > 0 && (
          <div className="flex items-center justify-between gap-2 bg-warning/10 px-4 py-2.5 text-xs">
            <div className="flex items-center gap-2 font-medium text-warning">
              <span className="size-2 shrink-0 rounded-full bg-warning" aria-hidden="true" />
              <span>{t("editor.proposedCount", { count: proposedPaths.length })}</span>
            </div>
            <button
              type="button"
              data-testid="approve-all-fields-btn"
              onClick={() => handleApprovePaths(proposedPaths)}
              disabled={approveMutation.isPending}
              className="shrink-0 rounded-md border border-warning/30 bg-warning/20 px-2.5 py-1 font-semibold text-warning transition-colors hover:bg-warning/30"
            >
              {approveMutation.isPending
                ? t("editor.approving")
                : t("editor.approveCount", { count: proposedPaths.length })}
            </button>
          </div>
        )}

        {(approveMutation.error || changeMutation.error) && (
          <div className="space-y-1 px-4 py-2">
            <DnaActionError error={approveMutation.error} action={t("actions.approveFields")} />
            <DnaActionError error={changeMutation.error} action={t("actions.saveFields")} />
          </div>
        )}

        {(showSection("identity") || showSection("physical")) && (
          <div className="space-y-2.5 p-4" data-testid="section-panel-identity">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                {t("editor.identity.title")}
              </span>
              <span className="font-mono text-xs text-muted-foreground/70">
                identity · physical
              </span>
            </div>

            <div className="space-y-2">
              {showSection("identity") && (
                <>
                  <FlatPropertyRow
                    label={t("editor.identity.name")}
                    path="identity.canonical_name"
                    {...rowProps}
                  >
                    {textInput("identity.canonical_name", { className: "font-medium" })}
                  </FlatPropertyRow>

                  <FlatPropertyRow
                    label={t("editor.identity.apparentAge")}
                    path="identity.visual_age"
                    {...rowProps}
                  >
                    <div className="grid grid-cols-2 gap-1.5">
                      {numberInput("identity.visual_age", {
                        ariaLabel: t("editor.identity.apparentAge"),
                      })}
                      {numberInput("identity.story_age", {
                        ariaLabel: t("editor.identity.storyAge"),
                        className: "text-muted-foreground",
                        withId: false,
                      })}
                    </div>
                  </FlatPropertyRow>

                  <FlatPropertyRow
                    label={t("editor.identity.role")}
                    path="identity.role"
                    {...rowProps}
                  >
                    <div className="grid grid-cols-2 gap-1.5">
                      <select
                        id={fieldId("identity.role")}
                        value={readFieldString("identity.role")}
                        onChange={(e) => setDraftPath("identity.role", e.target.value)}
                        className={INPUT_CLS}
                      >
                        <option value="">{t("missingValue")}</option>
                        {ROLES.map((role) => (
                          <option key={role} value={role}>
                            {t(`editor.identity.roles.${role}`)}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        aria-label={t("editor.identity.gender")}
                        value={readFieldString("identity.gender")}
                        placeholder={t("editor.identity.gender")}
                        onChange={(e) => setDraftPath("identity.gender", e.target.value)}
                        className={cn(INPUT_CLS, "text-muted-foreground")}
                      />
                    </div>
                  </FlatPropertyRow>
                </>
              )}

              {showSection("physical") && (
                <>
                  <FlatPropertyRow
                    label={t("editor.physical.headToBody")}
                    path="physical.head_to_body"
                    {...rowProps}
                  >
                    <div className="flex items-center gap-2">
                      {numberInput("physical.head_to_body", { className: "w-20" })}
                      <span className="font-mono text-xs text-muted-foreground">
                        {t("editor.physical.headsSuffix", {
                          build: readFieldString("physical.body_type") || t("missingValue"),
                        })}
                      </span>
                    </div>
                  </FlatPropertyRow>

                  <FlatPropertyRow
                    label={t("editor.physical.height")}
                    path="physical.height_cm"
                    {...rowProps}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      {numberInput("physical.height_cm", { className: "w-24" })}
                      {firstRelation && (
                        <span className="text-xs text-muted-foreground">
                          {firstRelation.ratio
                            ? t("editor.physical.relativeToRatio", {
                                name:
                                  castNames?.get(firstRelation.relative_to) ??
                                  firstRelation.relative_to,
                                ratio: firstRelation.ratio,
                              })
                            : t("editor.physical.relativeTo", {
                                name:
                                  castNames?.get(firstRelation.relative_to) ??
                                  firstRelation.relative_to,
                              })}
                        </span>
                      )}
                    </div>
                  </FlatPropertyRow>

                  <FlatPropertyRow
                    label={t("editor.physical.skinTone")}
                    path="physical.skin_tone"
                    colorValue={readFieldString("physical.skin_tone")}
                    {...rowProps}
                  >
                    {textInput("physical.skin_tone")}
                  </FlatPropertyRow>
                </>
              )}
            </div>
          </div>
        )}

        {(showSection("face") || showSection("hair")) && (
          <div className="space-y-2.5 p-4" data-testid="section-panel-face">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                {t("editor.faceHair.faceTitle")}
              </span>
              <span className="font-mono text-xs text-muted-foreground/70">face · hair</span>
            </div>

            <div className="space-y-2">
              {showSection("face") && (
                <>
                  <FlatPropertyRow
                    label={t("editor.faceHair.faceShape")}
                    path="face.signature"
                    {...rowProps}
                  >
                    {textArea("face.signature", 2)}
                  </FlatPropertyRow>
                  <FlatPropertyRow
                    label={t("editor.faceHair.eyeColor")}
                    path="face.eyes.color"
                    colorValue={readFieldString("face.eyes.color")}
                    {...rowProps}
                  >
                    {textInput("face.eyes.color", { placeholder: t("editor.faceHair.eyeColor") })}
                  </FlatPropertyRow>
                  <FlatPropertyRow
                    label={t("editor.faceHair.eyeShape")}
                    path="face.eyes.shape"
                    {...rowProps}
                  >
                    {textInput("face.eyes.shape", { placeholder: t("editor.faceHair.eyeShape") })}
                  </FlatPropertyRow>
                </>
              )}

              {showSection("hair") && (
                <>
                  <FlatPropertyRow
                    label={t("editor.faceHair.hairColor")}
                    path="hair.color"
                    colorValue={readFieldString("hair.color")}
                    {...rowProps}
                  >
                    {textInput("hair.color")}
                  </FlatPropertyRow>
                  <FlatPropertyRow
                    label={t("editor.faceHair.hairStyle")}
                    path="hair.style"
                    {...rowProps}
                  >
                    {textInput("hair.style")}
                  </FlatPropertyRow>
                  <FlatPropertyRow
                    label={t("editor.faceHair.viewBack")}
                    path="hair.views.back"
                    {...rowProps}
                  >
                    {textArea("hair.views.back", 3)}
                  </FlatPropertyRow>
                </>
              )}
            </div>
          </div>
        )}

        {showSection("wardrobe") && (
          <div className="space-y-2.5 p-4" data-testid="section-panel-wardrobe">
            {profile.outfits.map((outfit) => {
              const prefix = `outfits.${outfit.id}`;
              return (
                <div key={outfit.id} className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                      {outfit.name || t("editor.outfits.title")}
                    </span>
                    <span className="font-mono text-xs font-medium text-success">{outfit.id}</span>
                  </div>
                  {(
                    [
                      ["outerwear", t("editor.outfits.outerwear")],
                      ["upper", t("editor.outfits.upperBody")],
                      ["lower", t("editor.outfits.lowerBody")],
                      ["footwear", t("editor.outfits.footwear")],
                    ] as const
                  ).map(([field, label]) => (
                    <FlatPropertyRow
                      key={field}
                      label={label}
                      path={`${prefix}.${field}`}
                      {...rowProps}
                    >
                      {textInput(`${prefix}.${field}`)}
                    </FlatPropertyRow>
                  ))}
                </div>
              );
            })}
          </div>
        )}

        {showSection("props") && (profile.signature_props ?? []).length > 0 && (
          <div className="space-y-2.5 p-4" data-testid="section-panel-props">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                {t("editor.props.title")}
              </span>
              <span className="font-mono text-xs text-muted-foreground/70">
                {(profile.signature_props ?? []).length}
              </span>
            </div>
            <div className="space-y-1.5">
              {(profile.signature_props ?? []).map((prop) => (
                <FlatPropertyRow
                  key={prop.id}
                  label={prop.id}
                  path={`signature_props.${prop.id}`}
                  readOnly
                  {...rowProps}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/60 px-2.5 py-1.5 text-xs text-foreground">
                    <span>{prop.description || prop.prop_code || prop.id}</span>
                    <span className="shrink-0 text-muted-foreground">
                      {t(`anchor.part.${prop.default_anchor.body_part}`)}
                    </span>
                  </div>
                </FlatPropertyRow>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-card p-2.5">
        {invalidPaths.size > 0 ? (
          <span role="alert" className="text-xs font-semibold text-destructive">
            {t("editor.invalidNumbers", { count: invalidPaths.size })}
          </span>
        ) : isDirty ? (
          <span data-testid="dirty-fields-badge" className="text-xs font-semibold text-warning">
            {t("editor.dirtyCount", { count: dirtyChanges.length })}
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">{t("editor.noChanges")}</span>
        )}

        <div className="flex items-center gap-1.5">
          {(isDirty || invalidPaths.size > 0) && (
            <button
              type="button"
              onClick={handleDiscard}
              className="rounded-lg p-1.5 text-muted-foreground transition-colors hover:text-foreground"
              title={t("editor.discard")}
              aria-label={t("editor.discard")}
            >
              <RotateCcw className="size-3.5" aria-hidden="true" />
            </button>
          )}
          <Button
            size="sm"
            onClick={handleSave}
            disabled={!isDirty || invalidPaths.size > 0 || changeMutation.isPending}
            data-testid="save-dna-changes-btn"
            className={cn(
              "h-7 rounded-xl px-3.5 text-xs font-semibold transition-all",
              isDirty
                ? "bg-primary text-primary-foreground shadow-xs"
                : "border border-border bg-muted text-muted-foreground",
            )}
          >
            {changeMutation.isPending ? t("editor.saving") : t("editor.save")}
          </Button>
        </div>
      </div>
    </section>
  );
}

function FlatPropertyRow({
  label,
  path,
  profile,
  colorValue,
  readOnly = false,
  onApprove,
  children,
}: {
  label: string;
  path: string;
  profile: DnaProfileV2;
  colorValue?: string;
  /** The value is shown, not edited here (no input carries the row's id). */
  readOnly?: boolean;
  onApprove: (paths: string[]) => void;
  children: React.ReactNode;
}) {
  const { t } = useTranslation("character-dna");
  const status = profile.provenance?.[path]?.status ?? "missing";
  const isProposed = status === "proposed";
  const isConflict = status === "conflict";

  const citedRules = useMemo(() => getRulesForPath(profile.rules, path), [profile.rules, path]);
  const swatchHex = useMemo(
    () => (colorValue !== undefined ? resolveApproximateColorSwatch(colorValue) : null),
    [colorValue],
  );
  const labelClass = cn(
    isProposed
      ? "font-semibold text-warning"
      : isConflict
        ? "font-semibold text-destructive"
        : "font-medium text-muted-foreground",
  );

  return (
    <div
      data-testid={`field-card-${path}`}
      className={cn(
        "flex flex-col gap-1.5 rounded-lg text-xs transition-colors",
        isProposed && "-mx-2 border border-warning/25 bg-warning/10 px-2.5 py-2",
        isConflict && "-mx-2 border border-destructive/25 bg-destructive/10 px-2.5 py-2",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {(isProposed || isConflict) && (
            <span
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                isProposed ? "bg-warning" : "bg-destructive",
              )}
              aria-hidden="true"
            />
          )}
          {readOnly ? (
            <span className={labelClass} title={path}>
              {label}
            </span>
          ) : (
            <label htmlFor={fieldId(path)} className={labelClass} title={path}>
              {label}
            </label>
          )}
          {(isProposed || isConflict) && (
            <span className="sr-only">{t(`editor.status.${status}`)}</span>
          )}
          {citedRules.map((r) => (
            <span
              key={r.rule_id}
              title={r.rule_id}
              className="shrink-0 rounded border border-info/20 bg-info/10 px-1.5 py-0 font-mono text-xs text-info"
            >
              {r.rule_id}
            </span>
          ))}
        </div>

        {isProposed && (
          <button
            type="button"
            data-testid={`approve-field-${path}`}
            onClick={() => onApprove([path])}
            className="flex shrink-0 items-center gap-1 rounded border border-success/30 bg-success/15 px-2 py-0.5 text-xs font-medium text-success hover:bg-success/25"
            title={t("editor.approveField")}
            aria-label={`${t("editor.approveField")}: ${label}`}
          >
            <Check className="size-3" aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="flex w-full items-center gap-2">
        {swatchHex && (
          <span
            data-testid={`field-swatch-${path}`}
            className="size-4 shrink-0 rounded-full border border-foreground/30 shadow-2xs"
            style={{ backgroundColor: swatchHex }}
            title={colorValue}
            aria-hidden="true"
          />
        )}
        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </div>
  );
}
