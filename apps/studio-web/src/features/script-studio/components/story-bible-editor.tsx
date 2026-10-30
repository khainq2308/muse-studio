import { zodResolver } from "@hookform/resolvers/zod";
import { CheckCircle2, LoaderCircle, Plus, Save, Trash2, Upload, X } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { BibleReferenceGenerator } from "@/features/script-studio/components/bible-reference-generator";
import { CharacterDnaPanel } from "@/features/script-studio/components/character-dna-panel";
import { ReferenceAssetPreview } from "@/features/script-studio/components/reference-asset-preview";
import {
  BIBLE_ENTRY_LIMITS,
  CHARACTER_DNA_FIELDS,
  STORY_BIBLE_ENTRY_TYPES,
  bibleEntryFormDefaults,
  buildBibleEntryCreateRequest,
  isCharacterDnaV2,
  parseListText,
  storyBibleEntryLabel,
  type BibleEntryCreateRequest,
  type BibleEntryField,
  type BibleEntryFormValues,
  type StoryBibleEntry,
  type StoryBibleUpsertResult,
  type UploadedAsset,
} from "@/features/script-studio/state";
import { REFERENCE_IMAGE_ENTRY_TYPES } from "@/entities/reference-image/state";
import { formatNumber } from "@/lib/i18n/formatters";
import { cn } from "@/lib/utils";

type ScriptStudioT = TFunction<"script-studio">;

function styleListRefinement(t: ScriptStudioT, label: string) {
  return z
    .string()
    .refine(
      (value) => parseListText(value).length <= BIBLE_ENTRY_LIMITS.styleMaxListItems,
      t("validation.styleMaxItems", { label, max: BIBLE_ENTRY_LIMITS.styleMaxListItems }),
    )
    .refine(
      (value) =>
        parseListText(value).every(
          (item) => item.length <= BIBLE_ENTRY_LIMITS.styleListItemMaxChars,
        ),
      t("validation.styleItemMaxChars", {
        label: label.toLowerCase(),
        max: BIBLE_ENTRY_LIMITS.styleListItemMaxChars,
      }),
    );
}

function buildBibleEntryFormSchema(t: ScriptStudioT, existingEntry: StoryBibleEntry | null) {
  const maxChars = (label: string, max: number) => t("validation.fieldMaxChars", { label, max });
  return z
    .object({
      entry_type: z.enum(STORY_BIBLE_ENTRY_TYPES),
      code_name: z
        .string()
        .trim()
        .min(
          BIBLE_ENTRY_LIMITS.codeNameMinChars,
          t("validation.codeNameMinChars", { min: BIBLE_ENTRY_LIMITS.codeNameMinChars }),
        )
        .max(
          BIBLE_ENTRY_LIMITS.codeNameMaxChars,
          t("validation.codeNameMaxChars", { max: BIBLE_ENTRY_LIMITS.codeNameMaxChars }),
        ),
      display_name: z
        .string()
        .trim()
        .min(BIBLE_ENTRY_LIMITS.displayNameMinChars, t("validation.displayNameRequired"))
        .max(
          BIBLE_ENTRY_LIMITS.displayNameMaxChars,
          t("validation.displayNameMaxChars", { max: BIBLE_ENTRY_LIMITS.displayNameMaxChars }),
        ),
      immutable_traits: z.string().max(
        BIBLE_ENTRY_LIMITS.immutableTraitsMaxChars,
        t("validation.immutableTraitsMaxChars", {
          max: BIBLE_ENTRY_LIMITS.immutableTraitsMaxChars,
        }),
      ),
      requires_reference_lock: z.boolean(),
      reference_asset_ids: z
        .array(
          z
            .string()
            .trim()
            .min(1, t("validation.assetIdEmpty"))
            .max(
              BIBLE_ENTRY_LIMITS.referenceAssetIdMaxChars,
              t("validation.assetIdMaxChars", { max: BIBLE_ENTRY_LIMITS.referenceAssetIdMaxChars }),
            ),
        )
        .max(
          BIBLE_ENTRY_LIMITS.maxReferenceAssets,
          t("validation.maxReferenceAssets", { max: BIBLE_ENTRY_LIMITS.maxReferenceAssets }),
        ),
      current_outfit: z
        .string()
        .max(
          BIBLE_ENTRY_LIMITS.mutableStringAttrMaxChars,
          maxChars(t("attributes.current_outfit"), BIBLE_ENTRY_LIMITS.mutableStringAttrMaxChars),
        ),
      time_of_day: z
        .string()
        .max(
          BIBLE_ENTRY_LIMITS.mutableStringAttrMaxChars,
          maxChars(t("attributes.time_of_day"), BIBLE_ENTRY_LIMITS.mutableStringAttrMaxChars),
        ),
      lighting_rule: z
        .string()
        .max(
          BIBLE_ENTRY_LIMITS.mutableStringAttrMaxChars,
          maxChars(t("attributes.lighting_rule"), BIBLE_ENTRY_LIMITS.mutableStringAttrMaxChars),
        ),
      color_palette: z
        .string()
        .max(
          BIBLE_ENTRY_LIMITS.styleColorPaletteMaxChars,
          maxChars(t("attributes.color_palette"), BIBLE_ENTRY_LIMITS.styleColorPaletteMaxChars),
        ),
      negative_constraints_text: styleListRefinement(t, t("attributes.negative_constraints")),
      forbidden_terms_text: styleListRefinement(t, t("attributes.forbidden_terms")),
      dna: z.object(
        Object.fromEntries(
          CHARACTER_DNA_FIELDS.map(({ key }) => [
            key,
            z
              .string()
              .max(
                BIBLE_ENTRY_LIMITS.mutableStringAttrMaxChars,
                maxChars(
                  t(`bible.editor.dna.fields.${key}.label`),
                  BIBLE_ENTRY_LIMITS.mutableStringAttrMaxChars,
                ),
              ),
          ]),
        ) as Record<(typeof CHARACTER_DNA_FIELDS)[number]["key"], z.ZodString>,
      ),
    })
    .superRefine((values, ctx) => {
      const request = buildBibleEntryCreateRequest(values, existingEntry);
      const serialized = JSON.stringify(request.mutable_attributes ?? {});
      if (serialized.length > BIBLE_ENTRY_LIMITS.mutableAttributesMaxJsonChars) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["immutable_traits"],
          message: t("validation.mutableAttributesTooLarge", {
            max: formatNumber(BIBLE_ENTRY_LIMITS.mutableAttributesMaxJsonChars),
          }),
        });
      }
    }) satisfies z.ZodType<BibleEntryFormValues>;
}

const inputClass = cn(
  "block w-full rounded-md border border-input bg-background px-3 py-2 text-sm",
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
  "aria-[invalid=true]:border-destructive disabled:cursor-not-allowed disabled:opacity-60",
);

interface StoryBibleEditorProps {
  projectId: string;
  /** Existing entry when editing; null when creating a new entry. */
  entry: StoryBibleEntry | null;
  isSaving: boolean;
  fieldErrors: Partial<Record<BibleEntryField, string>>;
  formError: string | null;
  upsertResult: StoryBibleUpsertResult | null;
  isUploadingAsset: boolean;
  uploadError: string | null;
  uploadedAsset: UploadedAsset | null;
  onUploadAsset: (file: File) => void;
  onSave: (request: BibleEntryCreateRequest) => void;
  onClose: () => void;
  onDirtyChange?: (isDirty: boolean) => void;
}

function scrollPanelToTop(element: HTMLElement | null) {
  let scroller = element?.parentElement ?? null;
  while (scroller && scroller !== document.body) {
    const overflow = getComputedStyle(scroller).overflowY;
    if (
      (overflow === "auto" || overflow === "scroll") &&
      scroller.scrollHeight > scroller.clientHeight
    ) {
      break;
    }
    scroller = scroller.parentElement;
  }
  if (!element || !scroller || scroller === document.body) return;
  const offset = element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  scroller.scrollTop += offset - 8;
}

export function StoryBibleEditor({
  projectId,
  entry,
  isSaving,
  fieldErrors,
  formError,
  upsertResult,
  isUploadingAsset,
  uploadError,
  uploadedAsset,
  onUploadAsset,
  onSave,
  onClose,
  onDirtyChange,
}: StoryBibleEditorProps) {
  const { t } = useTranslation("script-studio");
  const headingId = useId();
  const idPrefix = useId();
  const initialEntryRef = useRef(entry);
  const schema = useMemo(() => buildBibleEntryFormSchema(t, entry), [t, entry]);
  const defaults = useMemo(() => bibleEntryFormDefaults(initialEntryRef.current), []);

  const form = useForm<BibleEntryFormValues>({
    resolver: zodResolver(schema),
    defaultValues: defaults,
    mode: "onSubmit",
  });
  const {
    register,
    handleSubmit,
    setError,
    clearErrors,
    setValue,
    setFocus,
    getValues,
    watch,
    reset,
    formState: { errors, isDirty },
  } = form;

  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [manualAssetId, setManualAssetId] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [clientUploadError, setClientUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lastAttachedUploadId = useRef<string | null>(null);
  const lastHandledUpsertResult = useRef<StoryBibleUpsertResult | null>(null);

  const rootRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    setFocus(initialEntryRef.current ? "display_name" : "code_name");
    // Focusing the field scrolls the panel down to it; bring the editor's top (the reference
    // images) back into view by scrolling only its scrolling panel, never the page.
    scrollPanelToTop(rootRef.current);
  }, [setFocus]);

  const isEffectivelyDirty = isDirty || manualAssetId.trim().length > 0 || selectedFile !== null;

  useEffect(() => {
    onDirtyChange?.(isEffectivelyDirty);
  }, [isEffectivelyDirty, onDirtyChange]);

  const handleCancel = () => {
    if (isEffectivelyDirty) {
      setConfirmDiscardOpen(true);
    } else {
      onClose();
    }
  };

  useEffect(() => {
    clearErrors();
    for (const [field, message] of Object.entries(fieldErrors) as Array<
      [BibleEntryField, string]
    >) {
      setError(field, { type: "server", message });
    }
  }, [clearErrors, fieldErrors, setError]);

  // Reset the form baseline after a successful creation or update so dirty state is cleared.
  useEffect(() => {
    if (!upsertResult || lastHandledUpsertResult.current === upsertResult) return;
    lastHandledUpsertResult.current = upsertResult;
    if (entry === null) {
      reset(bibleEntryFormDefaults(null));
    } else {
      reset(getValues());
    }
    setManualAssetId("");
    setSelectedFile(null);
    setClientUploadError(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }, [entry, getValues, reset, upsertResult]);

  // Automatically attach a newly uploaded asset to the entry's reference_asset_ids.
  useEffect(() => {
    if (!uploadedAsset || lastAttachedUploadId.current === uploadedAsset.id) return;
    lastAttachedUploadId.current = uploadedAsset.id;
    const current = getValues("reference_asset_ids");
    if (
      !current.includes(uploadedAsset.id) &&
      current.length < BIBLE_ENTRY_LIMITS.maxReferenceAssets
    ) {
      setValue("reference_asset_ids", [...current, uploadedAsset.id], { shouldDirty: true });
      clearErrors("reference_asset_ids");
    }
    setSelectedFile(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }, [clearErrors, getValues, setValue, uploadedAsset]);

  const entryType = watch("entry_type");
  const referenceAssetIds = watch("reference_asset_ids");
  const dna = watch("dna");
  const traits = watch("immutable_traits");

  // A generated reference was already appended on the server. Mirror it in the form so a later
  // save keeps it: a clean form takes it as its new baseline, a form with unsaved edits keeps
  // those edits and gains the asset.
  const attachGeneratedReference = useCallback(
    (assetId: string) => {
      const current = getValues("reference_asset_ids");
      if (current.includes(assetId)) return;
      const next = [...current, assetId];
      if (isDirty) {
        setValue("reference_asset_ids", next, { shouldDirty: true });
      } else {
        reset({ ...getValues(), reference_asset_ids: next });
      }
    },
    [getValues, isDirty, reset, setValue],
  );
  const busy = isSaving || isUploadingAsset;

  const fieldId = (name: string) => `${idPrefix}-${name}`;
  const errorId = (name: string) => `${idPrefix}-${name}-error`;
  const fieldProps = (field: BibleEntryField) => ({
    id: fieldId(field),
    "aria-invalid": errors[field] ? true : undefined,
    "aria-describedby": errors[field] ? errorId(field) : undefined,
    disabled: busy,
  });
  const renderFieldError = (field: BibleEntryField) =>
    errors[field]?.message ? (
      <p id={errorId(field)} className="text-xs text-destructive">
        {errors[field]?.message}
      </p>
    ) : null;

  const addAssetId = () => {
    const trimmed = manualAssetId.trim();
    if (!trimmed) return;
    if (trimmed.length > BIBLE_ENTRY_LIMITS.referenceAssetIdMaxChars) {
      setError("reference_asset_ids", {
        type: "manual",
        message: t("validation.assetIdMaxChars", {
          max: BIBLE_ENTRY_LIMITS.referenceAssetIdMaxChars,
        }),
      });
      return;
    }
    if (referenceAssetIds.includes(trimmed)) {
      setManualAssetId("");
      return;
    }
    if (referenceAssetIds.length >= BIBLE_ENTRY_LIMITS.maxReferenceAssets) {
      setError("reference_asset_ids", {
        type: "manual",
        message: t("validation.maxReferenceAssets", { max: BIBLE_ENTRY_LIMITS.maxReferenceAssets }),
      });
      return;
    }
    clearErrors("reference_asset_ids");
    setValue("reference_asset_ids", [...referenceAssetIds, trimmed], { shouldDirty: true });
    setManualAssetId("");
  };

  const removeAssetId = (assetId: string) => {
    clearErrors("reference_asset_ids");
    setValue(
      "reference_asset_ids",
      referenceAssetIds.filter((id) => id !== assetId),
      { shouldDirty: true },
    );
  };

  const handleFileChange = (file: File | null) => {
    if (!file) {
      setSelectedFile(null);
      setClientUploadError(null);
      return;
    }
    const allowedMimeTypes: readonly string[] = BIBLE_ENTRY_LIMITS.allowedReferenceMimeTypes;
    if (!allowedMimeTypes.includes(file.type)) {
      setSelectedFile(null);
      setClientUploadError(t("validation.unsupportedImageType"));
      return;
    }
    setClientUploadError(null);
    setSelectedFile(file);
  };

  const handleUploadClick = () => {
    if (!selectedFile || isUploadingAsset) return;
    const allowedMimeTypes: readonly string[] = BIBLE_ENTRY_LIMITS.allowedReferenceMimeTypes;
    if (!allowedMimeTypes.includes(selectedFile.type)) {
      setClientUploadError(t("validation.unsupportedImageType"));
      return;
    }
    setClientUploadError(null);
    onUploadAsset(selectedFile);
  };

  const submit = handleSubmit((values) => {
    onSave(buildBibleEntryCreateRequest(values, entry));
  });

  return (
    <section
      ref={rootRef}
      aria-labelledby={headingId}
      data-testid={entry ? `story-bible-editor-${entry.code_name}` : "story-bible-editor-new"}
      className="mt-4 rounded-lg border border-primary/40 bg-background/60 p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 id={headingId} className="font-semibold">
            {entry
              ? t("bible.editor.editTitle", {
                  codeName: `${entry.display_name} (${entry.code_name})`,
                })
              : t("bible.editor.newTitle")}
          </h3>
          <p className="mt-1 text-xs text-muted-foreground">{t("bible.editor.subtitle")}</p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={handleCancel}
          aria-label={
            entry
              ? t("bible.editor.closeAria", { name: entry.display_name })
              : t("bible.editor.closeNewAria")
          }
        >
          <X aria-hidden="true" />
          {t("bible.editor.close")}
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

      {upsertResult && (
        <p
          role="status"
          data-testid="story-bible-upsert-result"
          className="mt-3 flex items-center gap-2 rounded-md border border-success/30 bg-success/10 p-3 text-sm text-success"
        >
          <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
          {t("bible.editor.upsertSuccess", {
            codeName: upsertResult.code_name,
            id: upsertResult.id,
          })}
        </p>
      )}

      <form className="mt-4 grid gap-4 md:grid-cols-2" onSubmit={submit} noValidate>
        {/* References first: the image is what the Story Bible is for (ADR-020). */}
        <div className="space-y-3 rounded-xl border border-border bg-muted/20 p-3 md:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-sm font-medium">
                {t("bible.editor.referenceAssetsCount", {
                  count: referenceAssetIds.length,
                  max: BIBLE_ENTRY_LIMITS.maxReferenceAssets,
                })}
              </p>
              <p className="text-xs text-muted-foreground">
                {t("bible.editor.referenceAssetsHelp")}
              </p>
            </div>
          </div>

          {REFERENCE_IMAGE_ENTRY_TYPES.includes(entryType) &&
            (entry ? (
              <BibleReferenceGenerator
                projectId={projectId}
                codeName={entry.code_name}
                displayName={entry.display_name}
                onGenerated={attachGeneratedReference}
              />
            ) : (
              <p className="text-xs text-muted-foreground">
                {t("bible.editor.generateReferenceUnsaved")}
              </p>
            ))}

          {referenceAssetIds.length > 0 && (
            <ul className="grid grid-cols-2 gap-2" data-testid="editor-reference-assets">
              {referenceAssetIds.map((assetId) => (
                <li
                  key={assetId}
                  title={assetId}
                  className="group relative aspect-square overflow-hidden rounded-lg border border-border bg-media-well"
                >
                  <ReferenceAssetPreview
                    assetId={assetId}
                    label={t("bible.editor.referenceAssetLabel", { id: assetId })}
                    variant="cover"
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => removeAssetId(assetId)}
                    aria-label={t("bible.editor.removeAssetAria", { id: assetId })}
                    className="absolute top-1.5 right-1.5 size-7 rounded-full bg-black/55 p-0 text-white hover:bg-black/75"
                  >
                    <Trash2 className="size-3.5" aria-hidden="true" />
                  </Button>
                </li>
              ))}
            </ul>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor={fieldId("upload-file")} className="text-xs font-medium">
                {t("bible.editor.uploadButton")}
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={fileInputRef}
                  id={fieldId("upload-file")}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  disabled={busy}
                  aria-invalid={errors.reference_asset_ids ? true : undefined}
                  aria-describedby={
                    errors.reference_asset_ids ? errorId("reference_asset_ids") : undefined
                  }
                  onChange={(event) => handleFileChange(event.target.files?.[0] ?? null)}
                  className="block w-full text-xs text-muted-foreground file:mr-2 file:rounded-md file:border file:border-border file:bg-background file:px-2.5 file:py-1 file:text-xs file:font-medium"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy || !selectedFile}
                  onClick={handleUploadClick}
                >
                  {isUploadingAsset ? (
                    <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Upload className="size-3.5" aria-hidden="true" />
                  )}
                  {t("bible.editor.uploadAndAttach")}
                </Button>
              </div>
              {(clientUploadError ?? uploadError) && (
                <p role="alert" className="text-xs text-destructive">
                  {clientUploadError ?? uploadError}
                </p>
              )}
              {uploadedAsset && (
                <p role="status" className="text-xs text-success">
                  {t("bible.editor.attachedSuccess", {
                    id: uploadedAsset.id,
                    filename: uploadedAsset.filename,
                  })}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <label htmlFor={fieldId("manual-asset-id")} className="text-xs font-medium">
                {t("bible.editor.attachExistingAsset")}
              </label>
              <div className="flex items-center gap-2">
                <input
                  id={fieldId("manual-asset-id")}
                  type="text"
                  value={manualAssetId}
                  onChange={(event) => setManualAssetId(event.target.value)}
                  placeholder="ast_..."
                  maxLength={BIBLE_ENTRY_LIMITS.referenceAssetIdMaxChars}
                  disabled={busy}
                  aria-invalid={errors.reference_asset_ids ? true : undefined}
                  aria-describedby={
                    errors.reference_asset_ids ? errorId("reference_asset_ids") : undefined
                  }
                  className={cn(inputClass, "font-mono")}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy || !manualAssetId.trim()}
                  onClick={addAssetId}
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                  {t("bible.editor.addId")}
                </Button>
              </div>
            </div>
          </div>

          {renderFieldError("reference_asset_ids")}
        </div>

        {entry ? (
          // Fixed once the entry exists (the code is its key), so they fold away.
          <details className="text-sm md:col-span-2" data-testid="editor-advanced">
            <summary className="cursor-pointer text-xs text-muted-foreground select-none">
              {t("bible.editor.advanced")}
            </summary>
            <div className="mt-3 grid gap-4 md:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor={fieldId("entry_type")} className="text-sm font-medium">
                  {t("bible.editor.entryType")}
                </label>
                <select
                  className={inputClass}
                  {...fieldProps("entry_type")}
                  disabled={busy || Boolean(entry)}
                  {...register("entry_type")}
                >
                  {STORY_BIBLE_ENTRY_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {storyBibleEntryLabel(type)}
                    </option>
                  ))}
                </select>
                {renderFieldError("entry_type")}
              </div>

              <div className="space-y-1">
                <label htmlFor={fieldId("code_name")} className="text-sm font-medium">
                  {t("bible.editor.codeName")}
                </label>
                <input
                  type="text"
                  placeholder={t("bible.editor.codeNamePlaceholder")}
                  maxLength={BIBLE_ENTRY_LIMITS.codeNameMaxChars}
                  className={cn(inputClass, "font-mono")}
                  {...fieldProps("code_name")}
                  disabled={busy || Boolean(entry)}
                  {...register("code_name")}
                />
                {renderFieldError("code_name")}
              </div>
            </div>
          </details>
        ) : (
          <>
            <div className="space-y-1">
              <label htmlFor={fieldId("entry_type")} className="text-sm font-medium">
                {t("bible.editor.entryType")}
              </label>
              <select
                className={inputClass}
                {...fieldProps("entry_type")}
                disabled={busy || Boolean(entry)}
                {...register("entry_type")}
              >
                {STORY_BIBLE_ENTRY_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {storyBibleEntryLabel(type)}
                  </option>
                ))}
              </select>
              {renderFieldError("entry_type")}
            </div>

            <div className="space-y-1">
              <label htmlFor={fieldId("code_name")} className="text-sm font-medium">
                {t("bible.editor.codeName")}
              </label>
              <input
                type="text"
                placeholder={t("bible.editor.codeNamePlaceholder")}
                maxLength={BIBLE_ENTRY_LIMITS.codeNameMaxChars}
                className={cn(inputClass, "font-mono")}
                {...fieldProps("code_name")}
                disabled={busy || Boolean(entry)}
                {...register("code_name")}
              />
              {renderFieldError("code_name")}
            </div>
          </>
        )}

        <div className="space-y-1 md:col-span-2">
          <label htmlFor={fieldId("display_name")} className="text-sm font-medium">
            {t("bible.editor.displayName")}
          </label>
          <input
            type="text"
            placeholder={t("bible.editor.displayNamePlaceholder")}
            maxLength={BIBLE_ENTRY_LIMITS.displayNameMaxChars}
            className={inputClass}
            {...fieldProps("display_name")}
            {...register("display_name")}
          />
          {renderFieldError("display_name")}
        </div>

        {entryType === "character" && isCharacterDnaV2(entry?.mutable_attributes) && (
          <p
            data-testid="character-dna-v2-notice"
            className="rounded-lg border border-border bg-muted/40 p-3 text-sm text-muted-foreground md:col-span-2"
          >
            {t("bible.editor.dna.v2Notice")}
          </p>
        )}
        {entryType === "character" && !isCharacterDnaV2(entry?.mutable_attributes) && (
          <CharacterDnaPanel
            idPrefix={idPrefix}
            dna={dna}
            traits={traits}
            register={register}
            errors={errors}
            disabled={busy}
          />
        )}

        <div className="space-y-1 md:col-span-2">
          <label htmlFor={fieldId("immutable_traits")} className="text-sm font-medium">
            {entryType === "character"
              ? t("bible.editor.characterTraits")
              : t("bible.editor.immutableTraits")}
          </label>
          <textarea
            rows={3}
            placeholder={
              entryType === "character"
                ? t("bible.editor.characterTraitsPlaceholder")
                : t("bible.editor.immutableTraitsPlaceholder")
            }
            maxLength={BIBLE_ENTRY_LIMITS.immutableTraitsMaxChars}
            className={inputClass}
            {...fieldProps("immutable_traits")}
            {...register("immutable_traits")}
          />
          {renderFieldError("immutable_traits")}
        </div>

        {entryType === "character" && (
          <div className="space-y-1 md:col-span-2">
            <label htmlFor={fieldId("current_outfit")} className="text-sm font-medium">
              {t("bible.editor.currentOutfit")}
            </label>
            <input
              type="text"
              placeholder={t("bible.editor.currentOutfitPlaceholder")}
              maxLength={BIBLE_ENTRY_LIMITS.mutableStringAttrMaxChars}
              className={inputClass}
              {...fieldProps("current_outfit")}
              {...register("current_outfit")}
            />
            {renderFieldError("current_outfit")}
          </div>
        )}

        {entryType === "location" && (
          <>
            <div className="space-y-1">
              <label htmlFor={fieldId("time_of_day")} className="text-sm font-medium">
                {t("bible.editor.timeOfDay")}
              </label>
              <input
                type="text"
                placeholder={t("bible.editor.timeOfDayPlaceholder")}
                maxLength={BIBLE_ENTRY_LIMITS.mutableStringAttrMaxChars}
                className={inputClass}
                {...fieldProps("time_of_day")}
                {...register("time_of_day")}
              />
              {renderFieldError("time_of_day")}
            </div>
            <div className="space-y-1">
              <label htmlFor={fieldId("lighting_rule")} className="text-sm font-medium">
                {t("bible.editor.lightingRule")}
              </label>
              <input
                type="text"
                placeholder={t("bible.editor.lightingRulePlaceholder")}
                maxLength={BIBLE_ENTRY_LIMITS.mutableStringAttrMaxChars}
                className={inputClass}
                {...fieldProps("lighting_rule")}
                {...register("lighting_rule")}
              />
              {renderFieldError("lighting_rule")}
            </div>
          </>
        )}

        {entryType === "style" && (
          <>
            <div className="space-y-1 md:col-span-2">
              <label htmlFor={fieldId("color_palette")} className="text-sm font-medium">
                {t("bible.editor.style.colorPalette")}
              </label>
              <input
                type="text"
                placeholder={t("bible.editor.style.colorPalettePlaceholder")}
                maxLength={BIBLE_ENTRY_LIMITS.styleColorPaletteMaxChars}
                className={inputClass}
                {...fieldProps("color_palette")}
                {...register("color_palette")}
              />
              {renderFieldError("color_palette")}
            </div>
            <div className="space-y-1">
              <label htmlFor={fieldId("negative_constraints_text")} className="text-sm font-medium">
                {t("bible.editor.style.negativeConstraints")}
              </label>
              <input
                type="text"
                placeholder={t("bible.editor.style.negativeConstraintsPlaceholder")}
                className={inputClass}
                {...fieldProps("negative_constraints_text")}
                {...register("negative_constraints_text")}
              />
              {renderFieldError("negative_constraints_text")}
            </div>
            <div className="space-y-1">
              <label htmlFor={fieldId("forbidden_terms_text")} className="text-sm font-medium">
                {t("bible.editor.style.forbiddenTerms")}
              </label>
              <input
                type="text"
                placeholder={t("bible.editor.style.forbiddenTermsPlaceholder")}
                className={inputClass}
                {...fieldProps("forbidden_terms_text")}
                {...register("forbidden_terms_text")}
              />
              {renderFieldError("forbidden_terms_text")}
            </div>
          </>
        )}

        {entryType === "character" && (
          <div className="md:col-span-2">
            <label className="flex items-center gap-2 text-sm font-medium">
              <input
                type="checkbox"
                disabled={busy}
                className="size-4 rounded border-input"
                {...register("requires_reference_lock")}
              />
              {t("bible.editor.requiresReference")}
            </label>
            <p className="mt-1 text-xs text-muted-foreground">
              {t("bible.editor.requiresReferenceHelp")}
            </p>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 md:col-span-2">
          <Button type="button" variant="outline" onClick={handleCancel} disabled={busy}>
            {t("bible.editor.cancel")}
          </Button>
          <Button type="submit" disabled={busy}>
            {isSaving ? (
              <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
            ) : (
              <Save className="size-4" aria-hidden="true" />
            )}
            {entry ? t("bible.editor.saveEntry") : t("bible.editor.createEntry")}
          </Button>
        </div>
      </form>

      <Dialog
        open={confirmDiscardOpen}
        onOpenChange={(open) => {
          if (!open) setConfirmDiscardOpen(false);
        }}
      >
        <DialogContent role="alertdialog" showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{t("bible.editor.discardTitle")}</DialogTitle>
            <DialogDescription>{t("bible.editor.discardBody")}</DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              autoFocus
              onClick={() => setConfirmDiscardOpen(false)}
            >
              {t("bible.editor.keepEditing")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                setConfirmDiscardOpen(false);
                onClose();
              }}
            >
              {t("bible.editor.discardConfirm")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
