import { Link } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, Download, LoaderCircle, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useConnections } from "@/entities/connection/api";
import { useProjects } from "@/entities/project/api";
import { groupShotsByScene } from "@/entities/shot/order";
import { isShotBlocked } from "@/entities/shot/status";
import {
  useApplyScriptRevision,
  useExportProjectShots,
  useImportScript,
  useLogicReview,
  useProjectShots,
  useScriptRevisions,
  useStartLogicReview,
  useStoryBible,
  useUploadReferenceAsset,
  useUpsertStoryBibleEntry,
} from "@/features/script-studio/api";
import {
  connectionsNotSendingVideoReferences,
  entriesNeedingReference,
  isBlockedOnCharacterReference,
} from "@/features/script-studio/attention";
import { ScriptDocument } from "@/features/script-studio/components/script-document";
import { LogicReviewPanel } from "@/features/script-studio/components/logic-review-panel";
import { ScriptImportPanel } from "@/features/script-studio/components/script-import-panel";
import { StoryBibleEditor } from "@/features/script-studio/components/story-bible-editor";
import { ScriptNeedsPanel } from "@/features/script-studio/components/script-needs-panel";
import { StoryBiblePanel } from "@/features/script-studio/components/story-bible-panel";
import { scriptAssetNeeds } from "@/entities/story-bible/needs";
import {
  mapBibleEntryError,
  mapScriptImportError,
  referenceUploadErrorMessage,
  shotExportErrorMessage,
  type BibleEntryField,
  type ScriptImportField,
  type ShotExportFormat,
  type StoryBibleEntry,
} from "@/features/script-studio/state";
import { defaultScriptStudioView, type ScriptStudioView } from "@/features/script-studio/search";
import { authErrorMessage } from "@/lib/api/errors";
import { useSessionStore } from "@/lib/stores/session-store";
import { cn } from "@/lib/utils";

interface ScriptStudioPageProps {
  projectId: string;
  /** View from the URL (`?view=`); undefined lets the page pick one from the project's data. */
  view: ScriptStudioView | undefined;
  onViewChange: (view: ScriptStudioView, options?: { replace?: boolean }) => void;
  onDirtyChange?: (dirty: boolean) => void;
}

const NO_BIBLE_FIELD_ERRORS: Partial<Record<BibleEntryField, string>> = {};
const NO_IMPORT_FIELD_ERRORS: Partial<Record<ScriptImportField, string>> = {};
const NEW_EDITOR_KEY = "__new__";

export function ScriptStudioPage({
  projectId,
  view,
  onViewChange,
  onDirtyChange,
}: ScriptStudioPageProps) {
  const { t } = useTranslation("script-studio");
  const activeAdminToken = useSessionStore((state) => state.adminToken);
  const sessionVersion = useSessionStore((state) => state.sessionVersion);

  const projectsQuery = useProjects();
  const bibleQuery = useStoryBible(projectId);
  const shotsQuery = useProjectShots(projectId);
  const revisionsQuery = useScriptRevisions(projectId);
  // Only for the reference delivery notice; a failed load simply shows no notice.
  const connectionsQuery = useConnections();
  const referencesNotSentBy = useMemo(
    () => connectionsNotSendingVideoReferences(connectionsQuery.data),
    [connectionsQuery.data],
  );
  const logicReviewQuery = useLogicReview(projectId);
  const startLogicReview = useStartLogicReview(projectId);
  const chatConnections = useMemo(
    () => (connectionsQuery.data ?? []).filter((c) => c.provider_type === "muse2api" && c.enabled),
    [connectionsQuery.data],
  );
  const upsertMutation = useUpsertStoryBibleEntry(projectId);
  const importMutation = useImportScript(projectId);
  const applyRevisionMutation = useApplyScriptRevision(projectId);
  const uploadMutation = useUploadReferenceAsset(projectId);
  const exportMutation = useExportProjectShots(projectId);

  const [creatingNewEntry, setCreatingNewEntry] = useState(false);
  const [editingCodeName, setEditingCodeName] = useState<string | null>(null);
  const [newEntryNonce, setNewEntryNonce] = useState(0);
  const [importDirty, setImportDirty] = useState(false);
  const [bibleDirty, setBibleDirty] = useState(false);

  const isDirty = importDirty || bibleDirty;
  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  const entries = useMemo(() => bibleQuery.data ?? [], [bibleQuery.data]);
  const revisions = useMemo(() => revisionsQuery.data ?? [], [revisionsQuery.data]);
  const shots = useMemo(() => shotsQuery.data ?? [], [shotsQuery.data]);
  // Only once both are loaded: a Story Bible still loading would list every asset as missing.
  const assetNeeds = useMemo(
    () =>
      bibleQuery.data && shotsQuery.data ? scriptAssetNeeds(shotsQuery.data, bibleQuery.data) : [],
    [bibleQuery.data, shotsQuery.data],
  );
  // Shot codes as the script writes them ("2.1"): scene in order, then shot within the scene.
  const shotLabels = useMemo(
    () =>
      new Map(
        groupShotsByScene(shots).flatMap((group, sceneIndex) =>
          group.shots.map((shot, shotIndex) => [
            shot.id,
            { code: `${sceneIndex + 1}.${shotIndex + 1}`, title: shot.title },
          ]),
        ),
      ),
    [shots],
  );
  const attentionItems = useMemo(() => entriesNeedingReference(entries, shots), [entries, shots]);
  // Distinct shots blocked by a missing character reference (a shot can use several), and all
  // blocked shots: other blockers are only explained on the Shot Board.
  const blockedByBible = useMemo(() => {
    const codes = new Set(attentionItems.map((item) => item.entry.code_name));
    return shots.filter((shot) => isBlockedOnCharacterReference(shot, codes)).length;
  }, [attentionItems, shots]);
  const blockedTotal = useMemo(() => shots.filter(isShotBlocked).length, [shots]);

  // Without a view in the URL, wait for both lists before choosing so the page never flips
  // from one view to the other, then write the choice into the URL (replacing the entry). From
  // then on the view is explicit: an import that adds entries or a failed refresh never switches
  // the view under the user.
  const dataSettled = !bibleQuery.isPending && !shotsQuery.isPending;
  const derivedView = dataSettled
    ? defaultScriptStudioView({
        hasEntries: entries.length > 0,
        hasShots: shots.length > 0,
        bibleFailed: bibleQuery.isError,
      })
    : undefined;
  const activeView: ScriptStudioView | undefined = view ?? derivedView;
  useEffect(() => {
    if (view === undefined && derivedView) onViewChange(derivedView, { replace: true });
  }, [derivedView, onViewChange, view]);

  // "Add reference" opens an entry's editor; bring it into view once it has rendered.
  const [scrollToEditor, setScrollToEditor] = useState<string | null>(null);
  useEffect(() => {
    if (!scrollToEditor) return;
    document
      .querySelector(`[data-testid="story-bible-editor-${CSS.escape(scrollToEditor)}"]`)
      ?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    setScrollToEditor(null);
  }, [scrollToEditor]);

  const { reset: resetUpsert } = upsertMutation;
  const { reset: resetImport } = importMutation;
  const { reset: resetApplyRevision } = applyRevisionMutation;
  const { reset: resetUpload } = uploadMutation;
  const { reset: resetExport } = exportMutation;

  // A new admin session must not show results or errors from the previous one.
  const startedSession = useRef(sessionVersion);
  useEffect(() => {
    if (startedSession.current === sessionVersion) return;
    startedSession.current = sessionVersion;
    resetUpsert();
    resetImport();
    resetApplyRevision();
    resetUpload();
    resetExport();
    setCreatingNewEntry(false);
    setEditingCodeName(null);
  }, [resetApplyRevision, resetExport, resetImport, resetUpload, resetUpsert, sessionVersion]);

  const upsertInCurrentSession = upsertMutation.variables?.sessionVersion === sessionVersion;
  const importInCurrentSession = importMutation.variables?.sessionVersion === sessionVersion;
  const applyInCurrentSession = applyRevisionMutation.variables?.sessionVersion === sessionVersion;
  const uploadInCurrentSession = uploadMutation.variables?.sessionVersion === sessionVersion;
  const exportInCurrentSession = exportMutation.variables?.sessionVersion === sessionVersion;

  const isEditorBusy =
    (upsertInCurrentSession && upsertMutation.isPending) ||
    (uploadInCurrentSession && uploadMutation.isPending);

  const upsertErrors = useMemo(
    () =>
      upsertInCurrentSession && upsertMutation.error
        ? mapBibleEntryError(upsertMutation.error)
        : null,
    [upsertInCurrentSession, upsertMutation.error],
  );
  const activeScriptError =
    (applyInCurrentSession && applyRevisionMutation.error) ||
    (importInCurrentSession && importMutation.error) ||
    null;
  const importErrors = useMemo(
    () => (activeScriptError ? mapScriptImportError(activeScriptError) : null),
    [activeScriptError],
  );
  const activeScriptResult =
    (applyInCurrentSession ? applyRevisionMutation.data : undefined) ??
    (importInCurrentSession ? importMutation.data : undefined) ??
    null;
  const uploadError = useMemo(
    () =>
      uploadInCurrentSession && uploadMutation.error
        ? referenceUploadErrorMessage(uploadMutation.error)
        : null,
    [uploadInCurrentSession, uploadMutation.error],
  );
  const exportFormat: ShotExportFormat = exportInCurrentSession
    ? (exportMutation.variables?.format ?? "json")
    : "json";
  const exportError = useMemo(
    () =>
      exportInCurrentSession && exportMutation.error
        ? shotExportErrorMessage(exportMutation.error, exportFormat)
        : null,
    [exportFormat, exportInCurrentSession, exportMutation.error],
  );

  const openNewEditor = () => {
    if (isEditorBusy) return;
    resetUpsert();
    resetUpload();
    setEditingCodeName(null);
    setCreatingNewEntry(true);
    setNewEntryNonce((current) => current + 1);
  };

  const openEditEntry = (entry: StoryBibleEntry) => {
    if (isEditorBusy) return;
    resetUpsert();
    resetUpload();
    setCreatingNewEntry(false);
    setEditingCodeName(entry.code_name);
  };

  const openReferenceEditor = (entry: StoryBibleEntry) => {
    if (isEditorBusy) return;
    resetUpsert();
    resetUpload();
    setCreatingNewEntry(false);
    setEditingCodeName(entry.code_name);
    setScrollToEditor(entry.code_name);
  };

  // The editor takes the place of the Story Bible grid; closing it returns focus to the card
  // (or the New entry button) it was opened from.
  const [returnFocusTo, setReturnFocusTo] = useState<string | null>(null);
  useEffect(() => {
    if (!returnFocusTo) return;
    const selector =
      returnFocusTo === NEW_EDITOR_KEY
        ? '[data-testid="story-bible-new-entry"]'
        : `[data-testid="story-bible-entry-${CSS.escape(returnFocusTo)}"] [data-edit-trigger]`;
    // The card can be filtered out or gone; the New entry button is always there.
    (
      document.querySelector<HTMLElement>(selector) ??
      document.querySelector<HTMLElement>('[data-testid="story-bible-new-entry"]')
    )?.focus();
    setReturnFocusTo(null);
  }, [returnFocusTo]);

  const closeEditor = () => {
    if (isEditorBusy) return;
    resetUpsert();
    resetUpload();
    setReturnFocusTo(creatingNewEntry ? NEW_EDITOR_KEY : editingCodeName);
    setCreatingNewEntry(false);
    setEditingCodeName(null);
    setBibleDirty(false);
  };

  const renderEditorInstance = (
    entry: StoryBibleEntry | null,
    editorKey: string,
    reactKey: string,
  ) => {
    const isUpsertTarget =
      upsertInCurrentSession && upsertMutation.variables?.editorKey === editorKey;
    const isUploadTarget =
      uploadInCurrentSession && uploadMutation.variables?.editorKey === editorKey;
    return (
      <StoryBibleEditor
        key={reactKey}
        projectId={projectId}
        entry={entry}
        isSaving={isUpsertTarget && upsertMutation.isPending}
        fieldErrors={
          isUpsertTarget && upsertErrors ? upsertErrors.fieldErrors : NO_BIBLE_FIELD_ERRORS
        }
        formError={isUpsertTarget ? (upsertErrors?.formError ?? null) : null}
        upsertResult={isUpsertTarget ? (upsertMutation.data ?? null) : null}
        isUploadingAsset={isUploadTarget && uploadMutation.isPending}
        uploadError={isUploadTarget ? uploadError : null}
        uploadedAsset={isUploadTarget ? (uploadMutation.data ?? null) : null}
        onUploadAsset={(file) => {
          resetUpload();
          uploadMutation.mutate({ file, isLockedReference: true, editorKey });
        }}
        onSave={(request) => {
          resetUpsert();
          upsertMutation.mutate(request, { editorKey });
        }}
        onClose={closeEditor}
        onDirtyChange={setBibleDirty}
      />
    );
  };

  // Shots too: blocked-shot counts on the tab, the attention panel and the next step use them.
  const refresh = () => {
    void bibleQuery.refetch({ cancelRefetch: true });
    void shotsQuery.refetch({ cancelRefetch: true });
    void revisionsQuery.refetch({ cancelRefetch: true });
  };

  const exportPending = exportInCurrentSession && exportMutation.isPending;
  const project = projectsQuery.data?.find((candidate) => candidate.id === projectId);
  const hasPipeline = entries.length > 0 || shots.length > 0;

  const editingEntry = editingCodeName
    ? entries.find((entry) => entry.code_name === editingCodeName)
    : undefined;
  // An entry removed under its editor (a re-import replaced the Story Bible) closes the editor
  // instead of reopening it if the code comes back later.
  const editedEntryGone =
    editingCodeName !== null && bibleQuery.isSuccess && editingEntry === undefined;
  useEffect(() => {
    if (!editedEntryGone) return;
    setEditingCodeName(null);
    setReturnFocusTo(NEW_EDITOR_KEY);
  }, [editedEntryGone]);
  const editor = creatingNewEntry
    ? renderEditorInstance(null, NEW_EDITOR_KEY, `${sessionVersion}:new:${newEntryNonce}`)
    : editingEntry
      ? renderEditorInstance(
          editingEntry,
          editingEntry.code_name,
          `${sessionVersion}:edit:${editingEntry.code_name}`,
        )
      : null;

  const refreshing = bibleQuery.isFetching || shotsQuery.isFetching || revisionsQuery.isFetching;
  const documentActions = (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-9 rounded-full"
            aria-label={t("exportShots")}
            title={t("exportShots")}
            disabled={exportPending}
          >
            {exportPending ? (
              <LoaderCircle className="animate-spin" aria-hidden="true" />
            ) : (
              <Download aria-hidden="true" />
            )}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {(["json", "csv"] as const).map((format) => (
            <DropdownMenuItem
              key={format}
              onSelect={() => {
                resetExport();
                exportMutation.mutate(format);
              }}
            >
              {t("exportAria", { format: format.toUpperCase() })}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-9 rounded-full"
        aria-label={t("refresh")}
        title={t("refresh")}
        onClick={refresh}
        aria-busy={refreshing}
      >
        <RefreshCw className={cn(refreshing && "animate-spin")} aria-hidden="true" />
      </Button>
    </>
  );

  const nextStep =
    shots.length > 0 ? (
      <div
        data-testid="script-studio-next-step"
        className="mt-10 flex flex-col gap-3 border-t border-border pt-5 sm:flex-row sm:items-center sm:justify-between"
      >
        <p className="text-sm">
          <span className="font-medium">{t("nextStep.title")}</span>{" "}
          <span className="text-muted-foreground">
            {blockedByBible > 0
              ? t("nextStep.blockedByBible", { count: blockedByBible })
              : blockedTotal > 0
                ? t("nextStep.blockedTotal", { count: blockedTotal })
                : t("nextStep.ready", { count: shots.length })}
          </span>
        </p>
        <Link
          to="/projects/$projectId/$module"
          params={{ projectId, module: "shot-board" }}
          className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-primary px-4 text-sm font-medium text-primary-foreground hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          {t("nextStep.action")}
          <ArrowRight className="size-4" aria-hidden="true" />
        </Link>
      </div>
    ) : null;

  return (
    <section
      data-testid="script-studio-page"
      data-project-id={projectId}
      aria-labelledby="script-studio-heading"
      className="space-y-3"
    >
      <h1 id="script-studio-heading" className="sr-only">
        {t("title")}
      </h1>

      {exportError && (
        <p
          role="alert"
          data-testid="shot-export-error"
          className="rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
        >
          {exportError}
        </p>
      )}

      {!activeView && (
        <p role="status" className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
          <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
          {t("loading")}
        </p>
      )}

      {/* Both views stay mounted (the inactive one hidden) so switching never discards a
          script being typed or an unsaved Story Bible edit. */}
      <div
        hidden={activeView !== "import"}
        data-testid="script-studio-panel-import"
        className="space-y-3"
      >
        {hasPipeline && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="rounded-full"
            onClick={() => onViewChange("script")}
          >
            <ArrowLeft aria-hidden="true" />
            {t("backToScript")}
          </Button>
        )}
        <ScriptImportPanel
          projectId={projectId}
          existingEntriesCount={entries.length}
          existingShotsCount={shots.length}
          isCheckingPipeline={bibleQuery.isPending || shotsQuery.isPending}
          pipelineCheckError={Boolean(bibleQuery.isError || shotsQuery.isError)}
          revisions={revisions}
          isImporting={importInCurrentSession && importMutation.isPending}
          isApplyingRevision={applyInCurrentSession && applyRevisionMutation.isPending}
          applyingRevisionId={
            applyInCurrentSession ? (applyRevisionMutation.variables?.revisionId ?? null) : null
          }
          fieldErrors={importErrors ? importErrors.fieldErrors : NO_IMPORT_FIELD_ERRORS}
          formError={importErrors?.formError ?? null}
          importIssues={importErrors?.issues}
          requiresReplaceConfirmation={Boolean(importErrors?.requiresReplaceConfirmation)}
          result={activeScriptResult}
          onDirtyChange={setImportDirty}
          onImport={(request) => {
            resetImport();
            resetApplyRevision();
            importMutation.mutate(request);
          }}
          onApplyRevision={(revisionId, replaceExisting, keepStoryBible) => {
            resetApplyRevision();
            applyRevisionMutation.mutate({
              revisionId,
              request: { replace_existing: replaceExisting, keep_story_bible: keepStoryBible },
            });
          }}
          onDismissResult={() => {
            resetImport();
            resetApplyRevision();
          }}
          onReviewStoryBible={() => onViewChange("script")}
        />
      </div>

      <div
        hidden={activeView !== "script"}
        data-testid="script-studio-panel-script"
        className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(20rem,30rem)]"
      >
        <ScriptDocument
          projectId={projectId}
          title={project?.name ?? ""}
          description={project?.description ?? ""}
          shots={shots}
          entries={entries}
          shotsPending={shotsQuery.isPending}
          shotsError={
            shotsQuery.isError
              ? authErrorMessage(shotsQuery.error, activeAdminToken, t("resources.shots"))
              : null
          }
          onRetry={refresh}
          revisions={revisionsQuery.isSuccess ? revisions : undefined}
          onReimport={() => onViewChange("import")}
          actions={documentActions}
          footer={nextStep}
        />
        <div className="space-y-4">
          <LogicReviewPanel
            review={logicReviewQuery.data}
            connections={chatConnections}
            shotLabels={shotLabels}
            isStarting={startLogicReview.isPending}
            errorMessage={
              startLogicReview.error
                ? authErrorMessage(startLogicReview.error, activeAdminToken, t("logicReview.title"))
                : null
            }
            onStart={(connectionId) => startLogicReview.mutate(connectionId)}
          />
          <ScriptNeedsPanel
            needs={assetNeeds}
            disabled={isEditorBusy}
            onAddReference={openReferenceEditor}
            onNew={openNewEditor}
          />
          <StoryBiblePanel
            entries={entries}
            shots={shots}
            shotCountsKnown={shotsQuery.isSuccess}
            isPending={bibleQuery.isPending}
            errorMessage={
              bibleQuery.isError
                ? authErrorMessage(bibleQuery.error, activeAdminToken, t("resources.storyBible"))
                : null
            }
            onRetry={refresh}
            attentionItems={attentionItems}
            editor={editor}
            isEditorBusy={isEditorBusy}
            onNew={openNewEditor}
            onEdit={openEditEntry}
            onAddReference={openReferenceEditor}
            referencesNotSentBy={referencesNotSentBy}
            projectId={projectId}
          />
        </div>
      </div>
    </section>
  );
}

export default ScriptStudioPage;
