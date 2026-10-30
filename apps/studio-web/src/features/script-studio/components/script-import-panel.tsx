import { zodResolver } from "@hookform/resolvers/zod";
import { Link } from "@tanstack/react-router";
import {
  AlignLeft,
  BookMarked,
  BookOpen,
  BookOpenText,
  CheckCircle2,
  CircleCheckBig,
  Clapperboard,
  FileCode2,
  FileUp,
  LayoutGrid,
  LoaderCircle,
  MapPin,
  MessageSquare,
  Sparkles,
  TriangleAlert,
  UserRound,
  Wand2,
  X,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { Trans, useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { useScriptV2Template, useValidateScript } from "@/features/script-studio/api";
import { NormalizeDialog } from "@/features/script-studio/components/normalize-dialog";
import { ScriptIssueList } from "@/features/script-studio/components/script-issue-list";
import { selectTextareaLine } from "@/features/script-studio/components/select-line";
import {
  SCRIPT_IMPORT_LIMITS,
  SCRIPT_SOURCE_FORMATS,
  buildScriptImportRequest,
  scriptSourceFormatLabel,
  normalizeScriptSourceFormat,
  scriptRevisionFormatLabel,
  type ScriptImportField,
  type ScriptImportFormValues,
  type ScriptImportRequest,
  type ScriptImportResult,
  type ScriptIssue,
  type ScriptRevision,
} from "@/features/script-studio/state";
import { formatNumber } from "@/lib/i18n/formatters";
import { cn } from "@/lib/utils";

const SAMPLE_MUSEFLOW_SCRIPT = `SCENE 1: Neon Alley - Rainy Night
SHOT 1: Detective Linh arrives under the flickering sign
- Character: Detective Linh
- Location: Neon Alley
- Shot_Size: medium_shot
- Camera_Motion: slow_dolly_in
- Action: Linh pauses under the awning and scans the wet pavement
- Action_Start: stepping beneath the neon sign
- Action_End: looking toward the alley exit
- Duration: 4s

SHOT 2: Close-up on the mysterious cipher key
- Character: Detective Linh
- Location: Neon Alley
- Shot_Size: close_up
- Camera_Motion: static
- Action: Linh holds up the brass cipher key under the neon glow
- Duration: 3s`;

const SCREENPLAY_SNIPPETS: ReadonlyArray<{
  id: "scene" | "shot" | "action" | "character" | "location" | "dialogue";
  snippet: string;
}> = [
  {
    id: "scene",
    snippet: "\nSCENE 2: INT. GRAND HOTEL LOBBY - NIGHT\n",
  },
  {
    id: "shot",
    snippet:
      "\nSHOT 1: Wide establishing frame\n- Shot_Size: wide_shot\n- Camera_Motion: slow_pan\n- Duration: 4s\n",
  },
  {
    id: "action",
    snippet: "- Action: Crystals cast warm reflections across the marble floor\n",
  },
  {
    id: "character",
    snippet: "- Character: Detective Linh\n",
  },
  {
    id: "location",
    snippet: "- Location: Grand Hotel Lobby\n",
  },
  {
    id: "dialogue",
    snippet: '- Dialogue: "I am in position. Visual on the main terrace."\n',
  },
];

/**
 * Client-side outline of the textarea content. This is a rough local preview only: it is
 * derived with simple line patterns and is NOT the server analyzer's result, which is
 * reported in the import result after submission.
 */
interface LocalOutlineGroup {
  key: string;
  /** 1-based position among detected scene headings; `null` for shots before any heading. */
  sceneNumber: number | null;
  heading: string | null;
  shotCount: number;
  preview: string;
}

function extractLocalSceneOutline(rawContent: string): LocalOutlineGroup[] {
  const lines = rawContent.split(/\r?\n/);
  const groups: LocalOutlineGroup[] = [];
  let current: LocalOutlineGroup | null = null;
  let sceneCount = 0;

  for (const [lineIndex, rawLine] of lines.entries()) {
    const line = rawLine.trim();
    if (!line) continue;

    if (/^(?:SCENE\s+\d+|CẢNH\s+\d+|INT\.|EXT\.|#\s*SCENE)/i.test(line)) {
      if (current) groups.push(current);
      sceneCount += 1;
      current = {
        key: `scene-${lineIndex}`,
        sceneNumber: sceneCount,
        heading: line.replace(/^#\s*/, ""),
        shotCount: 0,
        preview: "",
      };
      continue;
    }

    if (/^SHOT\s+\d+/i.test(line)) {
      if (!current) {
        // Shots before any scene heading: group them neutrally instead of inventing a heading.
        current = {
          key: "before-first-scene",
          sceneNumber: null,
          heading: null,
          shotCount: 0,
          preview: "",
        };
      }
      current.shotCount += 1;
      if (!current.preview) {
        // "SHOT 1: Title" (v1) or "SHOT 1.2 (4s): Title" (MuseFlow v2).
        current.preview = line.replace(/^SHOT\s+[\d.]+\s*(?:\([^)]*\))?\s*:\s*/i, "");
      }
      continue;
    }

    if (current && !current.preview && line.startsWith("- Action:")) {
      current.preview = line.replace(/^- Action:\s*/i, "");
    }
  }

  if (current) groups.push(current);
  return groups;
}

/** Built per render language so validation messages follow the UI language. */
function buildScriptImportSchema(t: TFunction<"script-studio">) {
  return z.object({
    raw_content: z
      .string()
      .refine(
        (value) => value.trim().length >= SCRIPT_IMPORT_LIMITS.minScriptChars,
        t("validation.scriptMinChars", {
          min: SCRIPT_IMPORT_LIMITS.minScriptChars,
        }),
      )
      .max(
        SCRIPT_IMPORT_LIMITS.maxScriptChars,
        t("validation.scriptMaxChars", {
          max: formatNumber(SCRIPT_IMPORT_LIMITS.maxScriptChars),
        }),
      ),
    source_format: z.enum(SCRIPT_SOURCE_FORMATS, {
      error: () => t("validation.sourceFormatRequired"),
    }),
    auto_apply_proposal: z.boolean(),
    replace_existing: z.boolean(),
    keep_story_bible: z.boolean(),
  }) satisfies z.ZodType<ScriptImportFormValues>;
}

const inputClass = cn(
  "block w-full rounded-lg border border-input bg-background px-3 py-2 text-sm",
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
  "aria-[invalid=true]:border-destructive disabled:cursor-not-allowed disabled:opacity-60",
);

interface ScriptImportPanelProps {
  projectId: string;
  existingEntriesCount?: number;
  existingShotsCount?: number;
  isCheckingPipeline?: boolean;
  pipelineCheckError?: boolean;
  revisions?: readonly ScriptRevision[];
  isImporting: boolean;
  isApplyingRevision?: boolean;
  applyingRevisionId?: string | null;
  fieldErrors: Partial<Record<ScriptImportField, string>>;
  formError: string | null;
  /** Line-level issues of a MuseFlow v2 script the import rejected. */
  importIssues?: readonly ScriptIssue[];
  requiresReplaceConfirmation: boolean;
  result: ScriptImportResult | null;
  onImport: (request: ScriptImportRequest) => void;
  onApplyRevision?: (revisionId: string, replaceExisting: boolean, keepStoryBible: boolean) => void;
  onDismissResult: () => void;
  /** Switches to the Story Bible view, the next step after an applied import. */
  onReviewStoryBible?: () => void;
  onDirtyChange?: (isDirty: boolean) => void;
}

export function ScriptImportPanel({
  projectId,
  existingEntriesCount = 0,
  existingShotsCount = 0,
  isCheckingPipeline = false,
  pipelineCheckError = false,
  revisions = [],
  isImporting,
  isApplyingRevision = false,
  applyingRevisionId = null,
  fieldErrors,
  formError,
  importIssues,
  requiresReplaceConfirmation,
  result,
  onImport,
  onApplyRevision,
  onDismissResult,
  onReviewStoryBible,
  onDirtyChange,
}: ScriptImportPanelProps) {
  const { t } = useTranslation("script-studio");
  const scriptImportSchema = useMemo(() => buildScriptImportSchema(t), [t]);
  const headingId = useId();
  const outlineHeadingId = useId();
  const idPrefix = useId();
  const [activeFormatTag, setActiveFormatTag] = useState("action");
  const [normalizeSource, setNormalizeSource] = useState<string | null>(null);
  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const template = useScriptV2Template(projectId);
  const validation = useValidateScript(projectId);

  const form = useForm<ScriptImportFormValues>({
    resolver: zodResolver(scriptImportSchema),
    defaultValues: {
      raw_content: "",
      source_format: "museflow",
      auto_apply_proposal: false,
      replace_existing: false,
      keep_story_bible: false,
    },
    mode: "onSubmit",
  });

  const {
    register,
    handleSubmit,
    setError,
    setValue,
    clearErrors,
    watch,
    reset,
    getValues,
    formState: { errors, isDirty },
  } = form;

  useEffect(() => {
    clearErrors();
    for (const [field, message] of Object.entries(fieldErrors) as Array<
      [ScriptImportField, string]
    >) {
      setError(field, { type: "server", message });
    }
  }, [clearErrors, fieldErrors, setError]);

  useEffect(() => {
    if (!result) return;
    setValue("replace_existing", false);
    reset(getValues());
  }, [getValues, reset, result, setValue]);

  const rawContent = watch("raw_content");
  const autoApply = watch("auto_apply_proposal");
  const replaceExisting = watch("replace_existing");
  const keepStoryBible = watch("keep_story_bible");
  // A project with a Story Bible and no shots is a new episode of a series: keep the Bible by
  // default once the pipeline counts are known, unless the operator already chose.
  const keepDefaultApplied = useRef(false);
  useEffect(() => {
    if (keepDefaultApplied.current || isCheckingPipeline || pipelineCheckError) return;
    keepDefaultApplied.current = true;
    if (existingEntriesCount > 0 && existingShotsCount === 0) {
      setValue("keep_story_bible", true, { shouldDirty: false });
    }
  }, [existingEntriesCount, existingShotsCount, isCheckingPipeline, pipelineCheckError, setValue]);
  const hasPendingDraft =
    Boolean(result && result.generated_shots === 0) || revisions.some((rev) => !rev.is_approved);

  const isCurrentlyDirty = isDirty && rawContent.trim().length > 0;
  useEffect(() => {
    onDirtyChange?.(isCurrentlyDirty);
  }, [isCurrentlyDirty, onDirtyChange]);

  const outlineGroups = useMemo(() => extractLocalSceneOutline(rawContent), [rawContent]);
  const localSceneCount = outlineGroups.filter((group) => group.sceneNumber !== null).length;
  const shotCountUnknown = isCheckingPipeline || pipelineCheckError;

  const fieldId = (field: ScriptImportField) => `${idPrefix}-${field}`;
  const errorId = (field: ScriptImportField) => `${idPrefix}-${field}-error`;
  const fieldProps = (field: ScriptImportField) => ({
    id: fieldId(field),
    "aria-invalid": errors[field] ? true : undefined,
    "aria-describedby": errors[field] ? errorId(field) : undefined,
    disabled: isImporting,
  });
  const renderFieldError = (field: ScriptImportField) =>
    errors[field]?.message ? (
      <p id={errorId(field)} className="text-xs text-destructive">
        {errors[field]?.message}
      </p>
    ) : null;

  const insertSample = () => {
    setValue("raw_content", SAMPLE_MUSEFLOW_SCRIPT, { shouldDirty: true });
    clearErrors("raw_content");
  };

  const insertV2Template = async () => {
    const loaded = template.data ?? (await template.refetch()).data;
    if (!loaded) return;
    setValue("raw_content", loaded.content, { shouldDirty: true });
    clearErrors("raw_content");
  };

  // A check result belongs to the text it was run on; editing the script hides it.
  const checked =
    validation.data && validation.variables?.rawContent === rawContent ? validation.data : null;
  const checkedErrors = checked?.issues.filter((issue) => issue.level === "error").length ?? 0;
  const { ref: registerEditorRef, ...rawContentField } = register("raw_content");

  const appendSnippet = (id: string, snippet: string) => {
    setActiveFormatTag(id);
    const next = rawContent ? `${rawContent.trimEnd()}\n${snippet.trimStart()}` : snippet.trim();
    setValue("raw_content", next, { shouldDirty: true });
    clearErrors("raw_content");
  };

  const submit = handleSubmit((values) => {
    onImport(buildScriptImportRequest(values));
  });

  return (
    <section
      aria-labelledby={headingId}
      data-testid="script-import-panel"
      className="glass overflow-hidden rounded-3xl"
    >
      {/* Top Studio Header Bar (WrittaShot-inspired) */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-secondary/40 px-5 py-3.5">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <span className="flex size-7 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <BookOpen className="size-4" aria-hidden="true" />
            </span>
            <div>
              <h2 id={headingId} className="text-sm font-semibold tracking-tight sm:text-base">
                {t("import.desk.title")}
              </h2>
              <p className="text-xs text-muted-foreground">{t("import.desk.subtitle")}</p>
            </div>
          </div>

          <span className="hidden h-4 w-px bg-border sm:inline-block" aria-hidden="true" />

          <div className="flex items-center gap-1.5 text-xs">
            <span
              className="rounded-md bg-amber-500/15 px-2 py-0.5 font-mono text-xs font-semibold text-amber-700 dark:text-amber-300"
              title={t("import.desk.localSceneCountHint")}
              data-testid="local-scene-count"
            >
              {t("import.desk.localSceneCount", { count: localSceneCount })}
            </span>
            <span
              className="rounded-md bg-primary/10 px-2 py-0.5 font-mono text-xs font-medium text-primary"
              data-testid="active-shots-count"
              title={
                isCheckingPipeline
                  ? t("import.desk.activeShotsChecking")
                  : pipelineCheckError
                    ? t("import.desk.activeShotsError")
                    : undefined
              }
            >
              {shotCountUnknown
                ? t("import.desk.activeShotsUnknown")
                : t("import.desk.activeShots", { count: existingShotsCount })}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isImporting}
            onClick={insertSample}
            className="bg-background shadow-2xs"
          >
            <Sparkles className="size-3.5 text-primary" aria-hidden="true" />
            {t("import.insertSample")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isImporting || template.isFetching}
            onClick={() => void insertV2Template()}
            className="bg-background shadow-2xs"
          >
            <FileCode2 className="size-3.5 text-primary" aria-hidden="true" />
            {t("v2.insertTemplate")}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isImporting || validation.isPending || rawContent.trim().length < 5}
            onClick={() => validation.mutate(rawContent)}
            className="bg-background shadow-2xs"
          >
            {validation.isPending ? (
              <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <CircleCheckBig className="size-3.5 text-primary" aria-hidden="true" />
            )}
            {validation.isPending ? t("v2.validating") : t("v2.validate")}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={isImporting}
            onClick={() => setNormalizeSource(rawContent)}
          >
            <Wand2 className="size-3.5" aria-hidden="true" />
            {t("v2.normalize.open")}
          </Button>
        </div>
      </div>

      {formError && (
        <div className="px-5 pt-4">
          <p
            role="alert"
            className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
          >
            {formError}
          </p>
        </div>
      )}

      {result && (
        <div className="px-5 pt-4">
          <div
            role="status"
            data-testid="script-import-result"
            className="space-y-3 rounded-xl border border-success/30 bg-success/10 p-4 text-sm"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="flex items-center gap-2 font-medium text-success">
                <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
                <span>
                  {t("import.importedRevision", {
                    version: result.version_number,
                    id: result.script_revision_id,
                  })}
                </span>
              </div>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={onDismissResult}
                aria-label={t("import.result.dismiss")}
              >
                <X className="size-3.5" aria-hidden="true" />
                {t("import.result.dismiss")}
              </Button>
            </div>

            <p className="text-xs text-foreground">{result.diff_summary}</p>

            <dl className="grid grid-cols-2 gap-2 rounded-lg bg-background/90 p-3 text-xs sm:grid-cols-4">
              <div>
                <dt className="text-muted-foreground">{t("import.charactersDetected")}</dt>
                <dd className="mt-0.5 text-sm font-semibold">{result.detected_characters}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t("import.locationsDetected")}</dt>
                <dd className="mt-0.5 text-sm font-semibold">{result.detected_locations}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t("import.scenesDetected")}</dt>
                <dd className="mt-0.5 text-sm font-semibold">{result.detected_scenes}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t("import.generatedShots")}</dt>
                <dd className="mt-0.5 text-sm font-semibold">{result.generated_shots}</dd>
              </div>
            </dl>

            {result.warnings && result.warnings.length > 0 && (
              <div
                role="note"
                data-testid="script-import-warnings"
                className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs text-warning"
              >
                <p className="flex items-center gap-1.5 font-medium">
                  <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
                  {t("import.analyzerWarnings", { count: result.warnings.length })}
                </p>
                <ul className="mt-1.5 list-inside list-disc space-y-1">
                  {result.warnings.map((warning, index) => (
                    <li key={`${index}-${warning}`}>{warning}</li>
                  ))}
                </ul>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3">
              {result.generated_shots === 0 && onApplyRevision && (
                <Button
                  type="button"
                  size="sm"
                  data-testid="apply-draft-revision-button"
                  disabled={isImporting || isApplyingRevision || isCheckingPipeline}
                  onClick={() =>
                    onApplyRevision(
                      result.script_revision_id,
                      Boolean(replaceExisting),
                      keepStoryBible,
                    )
                  }
                >
                  {isApplyingRevision && applyingRevisionId === result.script_revision_id ? (
                    <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Wand2 className="size-3.5" aria-hidden="true" />
                  )}
                  {t("import.applyRevision")}
                </Button>
              )}
              {onReviewStoryBible && (
                <Button
                  type="button"
                  size="sm"
                  variant={result.generated_shots === 0 && onApplyRevision ? "outline" : "default"}
                  onClick={onReviewStoryBible}
                >
                  <BookOpenText className="size-3.5" aria-hidden="true" />
                  {t("import.reviewStoryBible")}
                </Button>
              )}
              <Link
                to="/projects/$projectId/$module"
                params={{ projectId, module: "shot-board" }}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-primary/40 bg-primary/10 px-3 text-xs font-medium text-primary hover:bg-primary/20"
              >
                <LayoutGrid className="size-3.5" aria-hidden="true" />
                {t("import.openShotBoard")}
              </Link>
              {result.raw_content_preserved && (
                <span className="text-xs text-muted-foreground">
                  {t("import.desk.rawPreserved")}
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 3-Column WrittaShot-Style Screenplay Workspace */}
      <form
        className="grid divide-y divide-border lg:grid-cols-12 lg:divide-x lg:divide-y-0"
        onSubmit={submit}
        noValidate
      >
        {/* Left Column: local, non-interactive outline preview of the textarea content */}
        <div className="bg-secondary/20 p-4 lg:col-span-3">
          <div className="flex items-center justify-between gap-2">
            <h3
              id={outlineHeadingId}
              className="text-xs font-bold uppercase tracking-wider text-muted-foreground"
            >
              {t("import.desk.outlineHeading")}
            </h3>
            <span className="rounded-full bg-amber-500/15 px-2 py-0.5 font-mono text-xs font-semibold text-amber-700 dark:text-amber-300">
              {t("import.desk.outlineSceneCount", { count: localSceneCount })}
            </span>
          </div>
          <p
            data-testid="local-outline-disclaimer"
            className="mt-1 text-xs leading-snug text-muted-foreground"
          >
            {t("import.desk.outlineDisclaimer")}
          </p>

          {outlineGroups.length === 0 ? (
            <div className="mt-3 rounded-xl border border-dashed border-border bg-background/70 p-3.5 text-xs text-muted-foreground">
              <p className="font-medium text-foreground">{t("import.desk.noHeadingsTitle")}</p>
              <p className="mt-1 leading-relaxed">
                <Trans
                  t={t}
                  i18nKey="import.desk.noHeadings"
                  values={{ sample: t("import.insertSample") }}
                  components={{ sample: <strong /> }}
                />
              </p>
            </div>
          ) : (
            <ol
              aria-labelledby={outlineHeadingId}
              className="mt-3 space-y-2"
              data-testid="local-scene-outline"
            >
              {outlineGroups.map((group) => (
                <li
                  key={group.key}
                  className="w-full rounded-xl border border-border bg-background p-3 text-left"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-bold text-amber-700 dark:text-amber-300">
                      {group.sceneNumber === null ? "—" : `#${group.sceneNumber}`}
                    </span>
                    <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                      {t("import.outline.shotsCount", { count: group.shotCount })}
                    </span>
                  </div>
                  {group.heading === null ? (
                    <p className="mt-1 text-xs font-medium italic text-muted-foreground">
                      {t("import.desk.beforeFirstScene")}
                    </p>
                  ) : (
                    <p
                      className="mt-1 truncate text-xs font-semibold uppercase tracking-tight text-foreground"
                      title={group.heading}
                    >
                      {group.heading}
                    </p>
                  )}
                  {group.preview && (
                    <p className="mt-1 line-clamp-2 text-xs italic text-muted-foreground">
                      {group.preview}
                    </p>
                  )}
                </li>
              ))}
            </ol>
          )}

          <div className="mt-4 rounded-xl border border-border bg-background p-3 text-xs">
            <p className="font-semibold text-foreground">{t("import.desk.keyElements.title")}</p>
            <ul className="mt-2 space-y-1.5 text-xs text-muted-foreground">
              <li className="flex items-center gap-1.5">
                <Clapperboard className="size-3.5 text-primary" aria-hidden="true" />
                <span>{t("import.desk.keyElements.boundaries")}</span>
              </li>
              <li className="flex items-center gap-1.5">
                <UserRound className="size-3.5 text-primary" aria-hidden="true" />
                <span>{t("import.desk.keyElements.characters")}</span>
              </li>
              <li className="flex items-center gap-1.5">
                <MapPin className="size-3.5 text-primary" aria-hidden="true" />
                <span>{t("import.desk.keyElements.locations")}</span>
              </li>
              <li className="flex items-center gap-1.5">
                <MessageSquare className="size-3.5 text-primary" aria-hidden="true" />
                <span>{t("import.desk.keyElements.actions")}</span>
              </li>
            </ul>
          </div>
        </div>

        {/* Center Column: Screenplay Formatting Toolbar & Script Page */}
        <div className="space-y-3 bg-secondary/10 p-4 sm:p-5 lg:col-span-5">
          <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-border bg-background p-1.5 shadow-2xs">
            <span className="px-2 text-xs font-medium text-muted-foreground">
              {t("import.desk.snippetType")}
            </span>
            {SCREENPLAY_SNIPPETS.map((item) => {
              const isTagActive = activeFormatTag === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={isImporting}
                  onClick={() => appendSnippet(item.id, item.snippet)}
                  className={cn(
                    "rounded-md px-2 py-1 text-xs font-semibold transition-colors",
                    isTagActive
                      ? "bg-amber-500 text-slate-950 shadow-2xs"
                      : "text-muted-foreground hover:bg-secondary hover:text-foreground",
                  )}
                >
                  {t(`import.snippets.${item.id}`)}
                </button>
              );
            })}
          </div>

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor={fieldId("raw_content")}
                className="flex items-center gap-1.5 text-sm font-semibold"
              >
                <AlignLeft className="size-4 text-primary" aria-hidden="true" />
                {t("import.scriptContent")}
              </label>
              <span className="font-mono text-xs text-muted-foreground">
                {t("import.desk.charCount", {
                  count: formatNumber(rawContent.length),
                  max: formatNumber(SCRIPT_IMPORT_LIMITS.maxScriptChars),
                })}
              </span>
            </div>

            <div className="rounded-xl border border-border bg-background p-1 shadow-inner">
              <textarea
                rows={12}
                placeholder={t("import.scriptPlaceholder")}
                maxLength={SCRIPT_IMPORT_LIMITS.maxScriptChars}
                className={cn(
                  inputClass,
                  "border-0 bg-transparent font-mono text-xs leading-relaxed shadow-none focus-visible:ring-1",
                )}
                {...fieldProps("raw_content")}
                {...rawContentField}
                ref={(element) => {
                  registerEditorRef(element);
                  editorRef.current = element;
                }}
              />
            </div>
            {renderFieldError("raw_content")}
            {template.isError && (
              <p role="alert" className="text-xs text-destructive">
                {t("v2.templateFailed", { message: template.error.message })}
              </p>
            )}
            {validation.isError && validation.variables?.rawContent === rawContent && (
              <p role="alert" className="text-xs text-destructive">
                {t("v2.validateFailed", { message: validation.error.message })}
              </p>
            )}
            {checked && (
              <div
                role="status"
                data-testid="script-check-result"
                className={cn(
                  "space-y-2 rounded-lg border p-2.5 text-xs",
                  checked.format === "museflow_v2" && checkedErrors > 0
                    ? "border-destructive/30 bg-destructive/5"
                    : checked.format === "museflow_v2"
                      ? "border-success/30 bg-success/10"
                      : "border-warning/40 bg-warning/10",
                )}
              >
                <p className="font-medium text-foreground">
                  {checked.format === "museflow_v1"
                    ? t("v2.legacy", {
                        scenes: checked.detected_scenes,
                        shots: checked.detected_shots,
                      })
                    : checkedErrors > 0
                      ? t("v2.invalidV2", { count: checkedErrors })
                      : t("v2.validV2", {
                          scenes: checked.detected_scenes,
                          shots: checked.detected_shots,
                          characters: checked.detected_characters,
                          locations: checked.detected_locations,
                        })}
                </p>
                {checked.issues.length > 0 && (
                  <ScriptIssueList
                    issues={checked.issues}
                    onSelectLine={(line) => selectTextareaLine(editorRef.current, line)}
                  />
                )}
              </div>
            )}
            {importIssues && importIssues.length > 0 && !checked && (
              <ScriptIssueList
                issues={importIssues}
                onSelectLine={(line) => selectTextareaLine(editorRef.current, line)}
                className="rounded-lg border border-destructive/30 bg-destructive/5 p-1.5"
              />
            )}
          </div>
        </div>

        {/* Right Column: Analyzer Settings, Pipeline Verification & Import Actions */}
        <div className="flex flex-col justify-between space-y-4 bg-card p-4 sm:p-5 lg:col-span-4">
          <div className="space-y-4">
            <div className="flex items-center gap-2 border-b border-border pb-2.5">
              <Wand2 className="size-4 text-primary" aria-hidden="true" />
              <h3 className="text-sm font-semibold">{t("import.desk.analyzerControls")}</h3>
            </div>

            <div className="space-y-1.5">
              <label htmlFor={fieldId("source_format")} className="text-sm font-medium">
                {t("import.sourceFormat")}
              </label>
              <select
                className={inputClass}
                {...fieldProps("source_format")}
                {...register("source_format")}
              >
                {SCRIPT_SOURCE_FORMATS.map((format) => (
                  <option key={format} value={format}>
                    {scriptSourceFormatLabel(format)}
                  </option>
                ))}
              </select>
              {renderFieldError("source_format")}
            </div>

            <div className="space-y-3 rounded-xl border border-border bg-secondary/25 p-3.5">
              <label className="flex items-start gap-2.5 text-sm font-medium">
                <input
                  type="checkbox"
                  disabled={isImporting}
                  className="mt-0.5 size-4 rounded border-input"
                  {...register("auto_apply_proposal")}
                />
                <span>
                  {t("import.autoApply")}
                  <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
                    {t("import.autoApplyHelp")}
                  </span>
                </span>
              </label>

              {(() => {
                if (!autoApply && !requiresReplaceConfirmation) return null;
                if (isCheckingPipeline) {
                  return (
                    <div
                      role="status"
                      data-testid="pipeline-checking-status"
                      className="flex items-center gap-2 rounded-lg border border-muted bg-muted/30 p-2.5 text-xs text-muted-foreground"
                    >
                      <LoaderCircle className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
                      <span>{t("import.desk.pipelineChecking")}</span>
                    </div>
                  );
                }
                if (pipelineCheckError) {
                  return (
                    <div
                      role="note"
                      data-testid="pipeline-check-unverified-warning"
                      className="rounded-lg border border-warning/40 bg-warning/10 p-2.5 text-xs text-warning"
                    >
                      <p className="flex items-center gap-1.5 font-medium">
                        <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
                        {t("import.desk.pipelineUnverifiedTitle")}
                      </p>
                      <p className="mt-1 text-foreground/80">
                        {t("import.desk.pipelineUnverifiedBody")}
                      </p>
                    </div>
                  );
                }
                const hasExistingPipeline = keepStoryBible
                  ? existingShotsCount > 0
                  : existingEntriesCount > 0 || existingShotsCount > 0;
                if (!hasExistingPipeline) return null;
                const entriesText = t("import.desk.existingEntries", {
                  count: existingEntriesCount,
                });
                const shotsText = t("import.desk.existingShots", { count: existingShotsCount });
                const summary = t("import.desk.existingSummary", {
                  items:
                    existingEntriesCount > 0 && existingShotsCount > 0
                      ? t("import.desk.existingBoth", { entries: entriesText, shots: shotsText })
                      : existingEntriesCount > 0
                        ? entriesText
                        : shotsText,
                });
                return (
                  <div
                    role="note"
                    data-testid="existing-pipeline-overwrite-warning"
                    className="rounded-lg border border-warning/40 bg-warning/10 p-2.5 text-xs text-warning"
                  >
                    <p className="flex items-center gap-1.5 font-medium">
                      <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
                      {summary}
                    </p>
                    <p className="mt-1 text-foreground/80">
                      {keepStoryBible
                        ? t("import.desk.series.overwriteShotsWarning")
                        : t("import.desk.overwriteWarning")}
                    </p>
                  </div>
                );
              })()}

              {existingEntriesCount > 0 && (
                <div
                  data-testid="keep-story-bible-option"
                  className={cn(
                    "rounded-lg border p-2.5 transition-colors duration-[var(--duration-base)]",
                    keepStoryBible
                      ? "border-foreground/25 bg-foreground/[0.04]"
                      : "border-[var(--glass-border)]",
                  )}
                >
                  <label className="flex items-start gap-2.5 text-sm font-medium">
                    <input
                      type="checkbox"
                      className="mt-0.5 size-4 rounded border-input"
                      {...fieldProps("keep_story_bible")}
                      disabled={isImporting || isApplyingRevision}
                      {...register("keep_story_bible")}
                    />
                    <span>
                      <span className="flex items-center gap-1.5">
                        <BookMarked className="size-3.5 shrink-0" aria-hidden="true" />
                        {t("import.desk.series.label")}
                      </span>
                      <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
                        {t("import.desk.series.help", { count: existingEntriesCount })}
                      </span>
                    </span>
                  </label>
                </div>
              )}

              <div
                className={cn(
                  "rounded-lg p-2 transition-colors",
                  requiresReplaceConfirmation && "border border-destructive/40 bg-destructive/5",
                )}
              >
                <label className="flex items-start gap-2.5 text-sm font-medium">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4 rounded border-input"
                    {...fieldProps("replace_existing")}
                    disabled={
                      isImporting ||
                      isApplyingRevision ||
                      (!autoApply && !hasPendingDraft && !requiresReplaceConfirmation)
                    }
                    {...register("replace_existing")}
                  />
                  <span>
                    {t("import.confirmReplace")}
                    <span className="mt-0.5 block text-xs font-normal text-muted-foreground">
                      {t("import.desk.confirmReplaceHelp")}
                    </span>
                  </span>
                </label>
                {renderFieldError("replace_existing")}
              </div>
            </div>
          </div>

          <div className="space-y-3 pt-2">
            <Button
              type="submit"
              className="w-full"
              disabled={isImporting || isApplyingRevision || (autoApply && isCheckingPipeline)}
            >
              {isImporting ? (
                <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
              ) : isCheckingPipeline && autoApply ? (
                <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
              ) : (
                <FileUp className="size-4" aria-hidden="true" />
              )}
              {isCheckingPipeline && autoApply
                ? t("import.desk.verifyingPipeline")
                : autoApply
                  ? t("import.submitApply")
                  : t("import.submitDraft")}
            </Button>

            {revisions.length > 0 && (
              <div
                data-testid="script-revisions-list"
                className="space-y-2 rounded-xl border border-border bg-secondary/20 p-3 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-foreground">
                    {t("import.desk.savedRevisions", { count: revisions.length })}
                  </span>
                </div>
                <ul className="max-h-48 space-y-2 overflow-y-auto">
                  {revisions.map((rev) => (
                    <li
                      key={rev.id}
                      data-testid={`script-revision-${rev.id}`}
                      className="space-y-1.5 rounded-lg border border-border bg-background p-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono font-semibold text-foreground">
                            v{rev.version_number}
                          </span>
                          <span
                            className={cn(
                              "rounded px-1.5 py-0.5 text-xs font-medium",
                              rev.is_approved
                                ? "bg-success/15 text-success"
                                : "bg-amber-500/15 text-amber-700 dark:text-amber-300",
                            )}
                          >
                            {rev.is_approved
                              ? t("import.desk.revisionApplied")
                              : t("import.desk.revisionDraft")}
                          </span>
                          <span className="font-mono text-xs text-muted-foreground">
                            {scriptRevisionFormatLabel(rev.source_format)}
                          </span>
                        </div>
                        <div className="flex items-center gap-1">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-6 px-2 text-xs"
                            disabled={isImporting || isApplyingRevision}
                            aria-label={t("import.desk.loadRevisionAria", {
                              version: rev.version_number,
                            })}
                            onClick={() => {
                              setValue("raw_content", rev.raw_content, { shouldDirty: true });
                              setValue(
                                "source_format",
                                normalizeScriptSourceFormat(rev.source_format),
                                {
                                  shouldDirty: true,
                                },
                              );
                              clearErrors("raw_content");
                            }}
                          >
                            {t("import.loadRevision", { version: rev.version_number })}
                          </Button>
                          {!rev.is_approved && onApplyRevision && (
                            <Button
                              type="button"
                              size="sm"
                              className="h-6 px-2 text-xs"
                              data-testid={`apply-revision-${rev.id}`}
                              disabled={isImporting || isApplyingRevision || isCheckingPipeline}
                              onClick={() =>
                                onApplyRevision(rev.id, Boolean(replaceExisting), keepStoryBible)
                              }
                            >
                              {isApplyingRevision && applyingRevisionId === rev.id ? (
                                <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
                              ) : null}
                              {t("import.applyRevisionButton", { version: rev.version_number })}
                            </Button>
                          )}
                        </div>
                      </div>
                      {rev.diff_summary && (
                        <p className="text-xs text-muted-foreground">{rev.diff_summary}</p>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      </form>
      {normalizeSource !== null && (
        <NormalizeDialog
          projectId={projectId}
          sourceContent={normalizeSource}
          onClose={() => setNormalizeSource(null)}
          onUseDraft={(content) => {
            setValue("raw_content", content, { shouldDirty: true });
            clearErrors("raw_content");
            setNormalizeSource(null);
          }}
        />
      )}
    </section>
  );
}
