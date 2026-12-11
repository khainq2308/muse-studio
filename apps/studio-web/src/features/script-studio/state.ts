import { ApiError } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import i18n from "@/lib/i18n";

export type StoryBibleEntry = components["schemas"]["StoryBibleEntryOut"];
export type StoryBibleEntryType = StoryBibleEntry["entry_type"];
export type BibleEntryCreateRequest = components["schemas"]["BibleEntryCreateIn"];
export type StoryBibleUpsertResult = components["schemas"]["StoryBibleUpsertOut"];
export type ScriptImportRequest = components["schemas"]["ScriptImportIn"];
export type ScriptImportResult = components["schemas"]["ScriptImportOut"];
export type ScriptRevision = components["schemas"]["ScriptRevisionOut"];
export type ScriptRevisionApplyRequest = components["schemas"]["ScriptRevisionApplyIn"];
export type UploadedAsset = components["schemas"]["AssetOut"];
export type ShotExportFormat = "json" | "csv";
export type ScriptIssue = components["schemas"]["ScriptIssueOut"];
export type ScriptValidation = components["schemas"]["ScriptValidationOut"];
export type ScriptNormalization = components["schemas"]["ScriptNormalizationOut"];
export type ScriptNormalizeRequest = components["schemas"]["ScriptNormalizeIn"];

/** Chat model the normalizer uses unless the operator picks another one of the gateway. */
export const DEFAULT_NORMALIZER_MODEL = "muse-chat";
/** Poll a normalization every few seconds, for at most the worker's job timeout plus margin. */
export const NORMALIZATION_POLL_MS = 4000;
export const NORMALIZATION_POLL_WINDOW_MS = 70 * 60 * 1000;

export function isNormalizationFinished(job: ScriptNormalization | undefined): boolean {
  return Boolean(job && (job.state === "succeeded" || job.state === "failed" || job.stale));
}

/** Structured line-level issues of a failed MuseFlow v2 import (422 `script_validation`). */
export function scriptValidationIssues(error: unknown): ScriptIssue[] | null {
  if (!(error instanceof ApiError) || error.category !== "script_validation") return null;
  const issues = isRecord(error.detail) ? error.detail.issues : undefined;
  return Array.isArray(issues) ? (issues.filter(isRecord) as unknown as ScriptIssue[]) : null;
}

/** Character offsets of a 1-based line in a text, for selecting it in the editor. */
export function lineRange(text: string, line: number): { start: number; end: number } | null {
  if (!Number.isInteger(line) || line < 1) return null;
  let start = 0;
  for (let current = 1; current < line; current += 1) {
    const next = text.indexOf("\n", start);
    if (next < 0) return null;
    start = next + 1;
  }
  const end = text.indexOf("\n", start);
  return { start, end: end < 0 ? text.length : end };
}

export const STORY_BIBLE_ENTRY_TYPES = [
  "character",
  "location",
  "style",
  "prop",
] as const satisfies readonly StoryBibleEntryType[];

export type StoryBibleFilterType = "all" | StoryBibleEntryType;

/** Story Bible entry type label in the UI language. */
export function storyBibleEntryLabel(type: StoryBibleEntryType): string {
  return i18n.t(`script-studio:entryTypes.${type}`);
}

/** In-browser preview limit for reference image assets (20 MB). */
export const REFERENCE_PREVIEW_MAX_BYTES = 20 * 1024 * 1024;

/** Backend `BibleEntryCreateIn` and `StyleMutableAttributesIn` validation bounds. */
export const BIBLE_ENTRY_LIMITS = {
  codeNameMinChars: 2,
  codeNameMaxChars: 128,
  displayNameMinChars: 1,
  displayNameMaxChars: 255,
  immutableTraitsMaxChars: 8_000,
  mutableAttributesMaxJsonChars: 131_072,
  mutableStringAttrMaxChars: 512,
  maxReferenceAssets: 32,
  referenceAssetIdMaxChars: 64,
  styleColorPaletteMaxChars: 255,
  styleMaxListItems: 64,
  styleListItemMaxChars: 255,
  allowedReferenceMimeTypes: ["image/png", "image/jpeg", "image/webp"] as const,
} as const;

/** Backend `ScriptImportIn` validation bounds (`MAX_SCRIPT_CHARS` in `script_parser.py`). */
export const SCRIPT_IMPORT_LIMITS = {
  minScriptChars: 5,
  maxScriptChars: 1_000_000,
} as const;

export type ScriptSourceFormat = components["schemas"]["ScriptSourceFormat"];

/**
 * Formats the backend parser really handles (`ScriptSourceFormat` enum, `script_parser.py`): one
 * grammar, MuseFlow SCENE/SHOT blocks, which also accepts Markdown heading/bold markers.
 */
export const SCRIPT_SOURCE_FORMATS = ["museflow"] as const satisfies readonly ScriptSourceFormat[];

/** Script source format label in the UI language. */
export function scriptSourceFormatLabel(format: ScriptSourceFormat): string {
  return i18n.t(`script-studio:sourceFormats.${format}`);
}

function isScriptSourceFormat(value: string): value is ScriptSourceFormat {
  return (SCRIPT_SOURCE_FORMATS as readonly string[]).includes(value);
}

/**
 * A stored revision's format as a value the import form can send. Revisions saved before the
 * enum may hold legacy strings ("markdown", "plaintext"); the backend parsed them as MuseFlow.
 */
export function normalizeScriptSourceFormat(value: string): ScriptSourceFormat {
  return isScriptSourceFormat(value) ? value : "museflow";
}

/** Label of a stored revision's format, naming legacy values instead of hiding them. */
export function scriptRevisionFormatLabel(value: string): string {
  return isScriptSourceFormat(value)
    ? scriptSourceFormatLabel(value)
    : i18n.t("script-studio:sourceFormats.legacy", { format: value || "—" });
}

export function isKnownStoryBibleEntryType(value: string): value is StoryBibleEntryType {
  return (STORY_BIBLE_ENTRY_TYPES as readonly string[]).includes(value);
}

const ENTRY_TYPE_ORDER: Record<StoryBibleEntryType, number> = {
  character: 0,
  location: 1,
  style: 2,
  prop: 3,
};

/**
 * Sort Story Bible entries deterministically by category (`character`, `location`, `style`,
 * `prop`) and then by `code_name`.
 */
export function sortStoryBibleEntries(entries: readonly StoryBibleEntry[]): StoryBibleEntry[] {
  return [...entries].sort((left, right) => {
    const leftOrder = isKnownStoryBibleEntryType(left.entry_type)
      ? ENTRY_TYPE_ORDER[left.entry_type]
      : 99;
    const rightOrder = isKnownStoryBibleEntryType(right.entry_type)
      ? ENTRY_TYPE_ORDER[right.entry_type]
      : 99;
    return (
      leftOrder - rightOrder ||
      left.code_name.localeCompare(right.code_name) ||
      left.id.localeCompare(right.id)
    );
  });
}

export function filterStoryBibleEntries(
  entries: readonly StoryBibleEntry[],
  filter: StoryBibleFilterType,
): StoryBibleEntry[] {
  const sorted = sortStoryBibleEntries(entries);
  if (filter === "all") return sorted;
  return sorted.filter((entry) => entry.entry_type === filter);
}

/** Split comma- or newline-separated terms into unique non-empty strings. */
export function parseListText(text: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of text.split(/[\n,]+/)) {
    const item = raw.trim();
    if (!item || seen.has(item)) continue;
    seen.add(item);
    result.push(item);
  }
  return result;
}

function readStringAttr(
  attrs: StoryBibleEntry["mutable_attributes"] | undefined,
  key: string,
): string {
  const value = attrs?.[key];
  return typeof value === "string" ? value : "";
}

function readStringListAttr(
  attrs: StoryBibleEntry["mutable_attributes"] | undefined,
  key: string,
): string[] {
  const value = attrs?.[key];
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

/**
 * Character DNA (docs/SCRIPT_FORMAT_V2.md): the fixed identity attributes the script parser
 * compiles into `immutable_traits` as `face: …; eyes: …; …` in this order, and keeps in
 * `mutable_attributes.dna`. `promptLabel` must match `CHAR_DNA_FIELDS` in `services/script_v2.py`.
 */
export const CHARACTER_DNA_FIELDS = [
  { key: "face", promptLabel: "face" },
  { key: "eyes", promptLabel: "eyes" },
  { key: "hair", promptLabel: "hair" },
  { key: "build", promptLabel: "build" },
  { key: "apparent_age", promptLabel: "apparent age" },
  { key: "expression", promptLabel: "signature expression" },
  { key: "signature_detail", promptLabel: "signature detail" },
] as const;

export type CharacterDnaKey = (typeof CHARACTER_DNA_FIELDS)[number]["key"];
export type CharacterDna = Record<CharacterDnaKey, string>;

const ACTING_PREFIX = "acting: ";

export function emptyCharacterDna(): CharacterDna {
  return Object.fromEntries(CHARACTER_DNA_FIELDS.map(({ key }) => [key, ""])) as CharacterDna;
}

/**
 * Whether the entry holds a DNA version-2 profile (docs/CHARACTER_DNA_SPEC.md). Its fields are not
 * the seven text fields below; it is edited through `/story-bible/{code}/dna`, and the editor here
 * must keep it untouched (the API refuses an upsert that changes it).
 */
export function isCharacterDnaV2(
  attrs: StoryBibleEntry["mutable_attributes"] | undefined,
): boolean {
  const raw = attrs?.dna;
  return (
    !!raw &&
    typeof raw === "object" &&
    !Array.isArray(raw) &&
    (raw as Record<string, unknown>).schema_version === 2
  );
}

/** The DNA stored on an entry; missing or non-string fields are empty. */
export function readCharacterDna(
  attrs: StoryBibleEntry["mutable_attributes"] | undefined,
): CharacterDna {
  const raw = attrs?.dna;
  const dna = emptyCharacterDna();
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || isCharacterDnaV2(attrs)) return dna;
  for (const { key } of CHARACTER_DNA_FIELDS) {
    const value = (raw as Record<string, unknown>)[key];
    if (typeof value === "string") dna[key] = value;
  }
  return dna;
}

export function characterDnaFilledCount(dna: CharacterDna): number {
  return CHARACTER_DNA_FIELDS.filter(({ key }) => dna[key].trim().length > 0).length;
}

function dnaSegments(dna: CharacterDna): string[] {
  return CHARACTER_DNA_FIELDS.filter(({ key }) => dna[key].trim()).map(
    ({ key, promptLabel }) => `${promptLabel}: ${dna[key].trim()}`,
  );
}

/** `immutable_traits` without the compiled DNA segments: the free description and the acting cue. */
export function splitCharacterTraits(traits: string, dna: CharacterDna): string {
  let rest = traits;
  for (const segment of dnaSegments(dna)) {
    rest = rest.replace(`; ${segment}`, "").replace(segment, "");
  }
  return rest
    .split("; ")
    .map((part) => part.trim())
    .filter(Boolean)
    .join("; ");
}

/**
 * Compile the free description and the DNA the way the script parser does: description first,
 * then the DNA in fixed order, then the `acting:` cue.
 */
export function composeCharacterTraits(base: string, dna: CharacterDna): string {
  const text = base.trim();
  const actingAt = text.startsWith(ACTING_PREFIX) ? 0 : text.indexOf(`; ${ACTING_PREFIX}`);
  const description = actingAt < 0 ? text : text.slice(0, actingAt).trim();
  const acting = actingAt < 0 ? "" : text.slice(actingAt === 0 ? 0 : actingAt + 2).trim();
  return [description, ...dnaSegments(dna), acting].filter(Boolean).join("; ");
}

export interface BibleEntryFormValues {
  entry_type: StoryBibleEntryType;
  code_name: string;
  display_name: string;
  immutable_traits: string;
  requires_reference_lock: boolean;
  reference_asset_ids: string[];
  current_outfit: string;
  time_of_day: string;
  lighting_rule: string;
  color_palette: string;
  negative_constraints_text: string;
  forbidden_terms_text: string;
  /** Character entries only; empty fields are left out of the compiled traits. */
  dna: CharacterDna;
}

export function bibleEntryFormDefaults(entry?: StoryBibleEntry | null): BibleEntryFormValues {
  const attrs = entry?.mutable_attributes;
  const isCharacter = entry ? entry.entry_type === "character" : true;
  const dna = isCharacter ? readCharacterDna(attrs) : emptyCharacterDna();
  return {
    entry_type:
      entry && isKnownStoryBibleEntryType(entry.entry_type) ? entry.entry_type : "character",
    code_name: entry?.code_name ?? "",
    display_name: entry?.display_name ?? "",
    // A character's DNA is edited in its own fields; the traits field keeps the rest.
    immutable_traits: isCharacter
      ? splitCharacterTraits(entry?.immutable_traits ?? "", dna)
      : (entry?.immutable_traits ?? ""),
    requires_reference_lock: isCharacter ? (entry?.requires_reference_lock ?? false) : false,
    reference_asset_ids: [...(entry?.reference_asset_ids ?? [])],
    current_outfit: readStringAttr(attrs, "current_outfit"),
    time_of_day: readStringAttr(attrs, "time_of_day"),
    lighting_rule: readStringAttr(attrs, "lighting_rule"),
    color_palette: readStringAttr(attrs, "color_palette"),
    negative_constraints_text: readStringListAttr(attrs, "negative_constraints").join(", "),
    forbidden_terms_text: readStringListAttr(attrs, "forbidden_terms").join(", "),
    dna,
  };
}

/**
 * Build a `BibleEntryCreateIn` request body from the form values.
 *
 * Existing extra attributes on an edited entry of the same `entry_type` are preserved alongside
 * the structured fields (`StyleMutableAttributesIn` uses `extra="allow"`). For `style` entries,
 * `negative_constraints` and `forbidden_terms` are always sent explicitly (even as `[]`) so
 * clearing the input removes the constraint instead of falling back to the backend default.
 */
export function buildBibleEntryCreateRequest(
  values: BibleEntryFormValues,
  existingEntry?: StoryBibleEntry | null,
): BibleEntryCreateRequest {
  const mutableAttributes: NonNullable<BibleEntryCreateRequest["mutable_attributes"]> = {};

  if (existingEntry && existingEntry.entry_type === values.entry_type) {
    for (const [key, val] of Object.entries(existingEntry.mutable_attributes ?? {})) {
      // A location's set design is edited through /locations/{code}/set; the backend keeps it when
      // it is left out, and refuses a copy that went stale while the editor was open.
      if (key === "set") continue;
      mutableAttributes[key] = val;
    }
  }

  if (values.entry_type === "style") {
    const palette = values.color_palette.trim();
    if (palette) mutableAttributes.color_palette = palette;
    else delete mutableAttributes.color_palette;
    mutableAttributes.negative_constraints = parseListText(values.negative_constraints_text);
    mutableAttributes.forbidden_terms = parseListText(values.forbidden_terms_text);
  } else if (values.entry_type === "character") {
    const outfit = values.current_outfit.trim();
    if (outfit) mutableAttributes.current_outfit = outfit;
    else delete mutableAttributes.current_outfit;
    // A version-2 profile was copied above and stays exactly as stored.
    if (!isCharacterDnaV2(existingEntry?.mutable_attributes)) {
      const dna = Object.fromEntries(
        CHARACTER_DNA_FIELDS.map(({ key }) => [key, values.dna[key].trim()]).filter(([, v]) => v),
      );
      if (Object.keys(dna).length > 0) mutableAttributes.dna = dna;
      else delete mutableAttributes.dna;
    }
  } else if (values.entry_type === "location") {
    const timeOfDay = values.time_of_day.trim();
    if (timeOfDay) mutableAttributes.time_of_day = timeOfDay;
    else delete mutableAttributes.time_of_day;
    const lightingRule = values.lighting_rule.trim();
    if (lightingRule) mutableAttributes.lighting_rule = lightingRule;
    else delete mutableAttributes.lighting_rule;
  }

  return {
    entry_type: values.entry_type,
    code_name: values.code_name.trim(),
    display_name: values.display_name.trim(),
    immutable_traits:
      values.entry_type === "character"
        ? composeCharacterTraits(values.immutable_traits, values.dna)
        : values.immutable_traits.trim(),
    mutable_attributes: mutableAttributes,
    reference_asset_ids: values.reference_asset_ids
      .map((id) => id.trim())
      .filter((id) => id.length > 0),
    requires_reference_lock:
      values.entry_type === "character" ? values.requires_reference_lock : false,
  };
}

export interface MutableAttributeSummaryItem {
  label: string;
  value: string;
}

const KNOWN_ATTRIBUTE_KEYS = [
  "current_outfit",
  "time_of_day",
  "lighting_rule",
  "color_palette",
  "negative_constraints",
  "forbidden_terms",
] as const;

/** Label of a known `mutable_attributes` key in the UI language; unknown keys stay raw. */
function mutableAttributeLabel(key: string): string {
  return (KNOWN_ATTRIBUTE_KEYS as readonly string[]).includes(key)
    ? i18n.t(`script-studio:attributes.${key as (typeof KNOWN_ATTRIBUTE_KEYS)[number]}`)
    : key;
}

/** Format `mutable_attributes` into readable key/value pairs for Story Bible cards. */
export function summarizeMutableAttributes(entry: StoryBibleEntry): MutableAttributeSummaryItem[] {
  const items: MutableAttributeSummaryItem[] = [];
  for (const [key, rawValue] of Object.entries(entry.mutable_attributes ?? {})) {
    // The character DNA has its own display (badge on the card, fields in the editor).
    // The set design of a location is shown on its own stage, not as raw JSON.
    if (
      rawValue === null ||
      rawValue === undefined ||
      key === "dna" ||
      key === "dna_v1" ||
      key === "set"
    )
      continue;
    const label = mutableAttributeLabel(key);
    if (Array.isArray(rawValue)) {
      const text = rawValue
        .map((item) => String(item))
        .filter(Boolean)
        .join(", ");
      if (text) items.push({ label, value: text });
    } else if (typeof rawValue === "object") {
      if (Object.keys(rawValue).length > 0) items.push({ label, value: JSON.stringify(rawValue) });
    } else {
      const text = String(rawValue).trim();
      if (text) items.push({ label, value: text });
    }
  }
  return items;
}

export interface ScriptImportFormValues {
  raw_content: string;
  source_format: ScriptSourceFormat;
  auto_apply_proposal: boolean;
  replace_existing: boolean;
  /** Keep the Story Bible: the script is a new episode reusing the series' codes. */
  keep_story_bible: boolean;
}

export function buildScriptImportRequest(values: ScriptImportFormValues): ScriptImportRequest {
  return {
    raw_content: values.raw_content,
    source_format: values.source_format,
    auto_apply_proposal: values.auto_apply_proposal,
    replace_existing: values.auto_apply_proposal ? values.replace_existing : false,
    // Also sent for a draft: it decides which codes the script may use without defining them.
    keep_story_bible: values.keep_story_bible,
  };
}

export type BibleEntryField =
  | "entry_type"
  | "code_name"
  | "display_name"
  | "immutable_traits"
  | "requires_reference_lock"
  | "reference_asset_ids"
  | "current_outfit"
  | "time_of_day"
  | "lighting_rule"
  | "color_palette"
  | "negative_constraints_text"
  | "forbidden_terms_text";

const BIBLE_ENTRY_FIELDS: readonly BibleEntryField[] = [
  "entry_type",
  "code_name",
  "display_name",
  "immutable_traits",
  "requires_reference_lock",
  "reference_asset_ids",
  "current_outfit",
  "time_of_day",
  "lighting_rule",
  "color_palette",
  "negative_constraints_text",
  "forbidden_terms_text",
];

function isBibleEntryField(value: unknown): value is BibleEntryField {
  return typeof value === "string" && (BIBLE_ENTRY_FIELDS as readonly string[]).includes(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface BibleEntryErrorMapping {
  fieldErrors: Partial<Record<BibleEntryField, string>>;
  formError: string | null;
}

const BIBLE_FIELD_HINTS: ReadonlyArray<[BibleEntryField, RegExp]> = [
  ["reference_asset_ids", /reference_asset_ids/i],
  ["color_palette", /color_palette/i],
  ["negative_constraints_text", /negative_constraints/i],
  ["forbidden_terms_text", /forbidden_terms/i],
  ["code_name", /code_name/i],
];

/**
 * Map a failed `POST /api/v1/projects/{project_id}/story-bible` to inline field and form errors.
 */
export function mapBibleEntryError(error: unknown): BibleEntryErrorMapping {
  if (!(error instanceof ApiError)) {
    return {
      fieldErrors: {},
      formError:
        error instanceof Error
          ? i18n.t("script-studio:errors.saveFailed", { message: error.message })
          : i18n.t("script-studio:errors.saveFailed", { message: "" }),
    };
  }
  if (error.status === 401 || error.status === 403) {
    return {
      fieldErrors: {},
      formError:
        error.status === 403
          ? i18n.t("script-studio:errors.savePermissionDenied")
          : i18n.t("script-studio:errors.saveAuthRequired"),
    };
  }
  if (error.status === 404) {
    return {
      fieldErrors: {},
      formError: i18n.t("script-studio:errors.projectNotFound"),
    };
  }

  const fieldErrors: Partial<Record<BibleEntryField, string>> = {};
  const unmapped: string[] = [];

  if (Array.isArray(error.detail)) {
    for (const item of error.detail) {
      if (!isRecord(item)) continue;
      const message =
        typeof item.msg === "string" ? item.msg : i18n.t("script-studio:validation.invalidValue");
      const location = Array.isArray(item.loc) ? item.loc : [];
      const rawField = location[0] === "body" ? location[1] : location[0];
      if (isBibleEntryField(rawField)) {
        if (!fieldErrors[rawField]) fieldErrors[rawField] = message;
        continue;
      }
      if (rawField === "negative_constraints" && !fieldErrors.negative_constraints_text) {
        fieldErrors.negative_constraints_text = message;
        continue;
      }
      if (rawField === "forbidden_terms" && !fieldErrors.forbidden_terms_text) {
        fieldErrors.forbidden_terms_text = message;
        continue;
      }
      if (rawField === "mutable_attributes") {
        const subField = location[2];
        if (subField === "color_palette" && !fieldErrors.color_palette) {
          fieldErrors.color_palette = message;
          continue;
        }
        if (subField === "negative_constraints" && !fieldErrors.negative_constraints_text) {
          fieldErrors.negative_constraints_text = message;
          continue;
        }
        if (subField === "forbidden_terms" && !fieldErrors.forbidden_terms_text) {
          fieldErrors.forbidden_terms_text = message;
          continue;
        }
      }
      let matchedHint = false;
      for (const [hintField, pattern] of BIBLE_FIELD_HINTS) {
        if (pattern.test(message)) {
          if (!fieldErrors[hintField]) fieldErrors[hintField] = message;
          matchedHint = true;
          break;
        }
      }
      if (!matchedHint) unmapped.push(message);
    }
    return {
      fieldErrors,
      formError: unmapped.length > 0 ? unmapped.join("; ") : null,
    };
  }

  const message = error.message;
  for (const [field, pattern] of BIBLE_FIELD_HINTS) {
    if (pattern.test(message)) {
      fieldErrors[field] = message;
      break;
    }
  }
  return {
    fieldErrors,
    formError: Object.keys(fieldErrors).length > 0 ? null : message,
  };
}

export type ScriptImportField =
  "raw_content" | "source_format" | "auto_apply_proposal" | "replace_existing" | "keep_story_bible";

const SCRIPT_IMPORT_FIELDS: readonly ScriptImportField[] = [
  "raw_content",
  "source_format",
  "auto_apply_proposal",
  "replace_existing",
  "keep_story_bible",
];

function isScriptImportField(value: unknown): value is ScriptImportField {
  return typeof value === "string" && (SCRIPT_IMPORT_FIELDS as readonly string[]).includes(value);
}

export interface ScriptImportErrorMapping {
  fieldErrors: Partial<Record<ScriptImportField, string>>;
  formError: string | null;
  /** Line-level issues when a MuseFlow v2 script failed validation. */
  issues?: ScriptIssue[];
  /** True when the backend refused re-import with 409 until `replace_existing=true` is confirmed. */
  requiresReplaceConfirmation: boolean;
}

/**
 * Map a failed `POST /api/v1/projects/{project_id}/scripts/import` to form/field errors.
 */
export function mapScriptImportError(error: unknown): ScriptImportErrorMapping {
  if (!(error instanceof ApiError)) {
    return {
      fieldErrors: {},
      formError:
        error instanceof Error
          ? i18n.t("script-studio:errors.importFailed", { message: error.message })
          : i18n.t("script-studio:errors.importFailed", { message: "" }),
      requiresReplaceConfirmation: false,
    };
  }
  if (error.status === 401 || error.status === 403) {
    return {
      fieldErrors: {},
      formError:
        error.status === 403
          ? i18n.t("script-studio:errors.importPermissionDenied")
          : i18n.t("script-studio:errors.importAuthRequired"),
      requiresReplaceConfirmation: false,
    };
  }
  if (error.status === 404) {
    return {
      fieldErrors: {},
      formError: i18n.t("script-studio:errors.projectNotFound"),
      requiresReplaceConfirmation: false,
    };
  }

  const issues = scriptValidationIssues(error);
  if (issues) {
    const errors = issues.filter((issue) => issue.level === "error").length;
    return {
      fieldErrors: { raw_content: i18n.t("script-studio:v2.invalidOnImport", { count: errors }) },
      formError: null,
      requiresReplaceConfirmation: false,
      issues,
    };
  }

  const fieldErrors: Partial<Record<ScriptImportField, string>> = {};
  const unmapped: string[] = [];

  if (Array.isArray(error.detail)) {
    for (const item of error.detail) {
      if (!isRecord(item)) continue;
      const message =
        typeof item.msg === "string" ? item.msg : i18n.t("script-studio:validation.invalidValue");
      const location = Array.isArray(item.loc) ? item.loc : [];
      const field = location[0] === "body" ? location[1] : undefined;
      if (isScriptImportField(field) && !fieldErrors[field]) fieldErrors[field] = message;
      else unmapped.push(message);
    }
    return {
      fieldErrors,
      formError: unmapped.length > 0 ? unmapped.join("; ") : null,
      requiresReplaceConfirmation: false,
    };
  }

  const message = error.message;
  const requiresReplaceConfirmation = error.status === 409 && /replace_existing/i.test(message);
  if (requiresReplaceConfirmation) {
    fieldErrors.replace_existing = message;
  } else if (error.status === 422 && /script|scene|character/i.test(message)) {
    fieldErrors.raw_content = message;
  }
  return {
    fieldErrors,
    formError: Object.keys(fieldErrors).length > 0 ? null : message,
    requiresReplaceConfirmation,
  };
}

export function referenceUploadErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) {
    return error instanceof Error
      ? i18n.t("script-studio:errors.uploadFailed", { message: error.message })
      : i18n.t("script-studio:errors.uploadFailed", { message: "" });
  }
  if (error.status === 401) {
    return i18n.t("script-studio:errors.uploadAuthRequired");
  }
  if (error.status === 403) {
    return i18n.t("script-studio:errors.uploadPermissionDenied");
  }
  return i18n.t("script-studio:errors.uploadFailed", { message: error.message });
}

export function shotExportErrorMessage(error: unknown, format: ShotExportFormat): string {
  const label = format.toUpperCase();
  if (!(error instanceof ApiError)) {
    return error instanceof Error
      ? i18n.t("script-studio:errors.exportFailed", { format: label, message: error.message })
      : i18n.t("script-studio:errors.exportFailed", { format: label, message: "" });
  }
  if (error.status === 401) {
    return i18n.t("script-studio:errors.exportAuthRequired", { format: label });
  }
  if (error.status === 403) {
    return i18n.t("script-studio:errors.exportPermissionDenied", { format: label });
  }
  return i18n.t("script-studio:errors.exportFailed", { format: label, message: error.message });
}
