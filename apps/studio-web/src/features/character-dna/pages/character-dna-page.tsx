import { useNavigate, useSearch } from "@tanstack/react-router";
import { ChevronLeft, LoaderCircle, TriangleAlert, Users } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { LeaveGuardDialog } from "@/components/shared/leave-guard-dialog";
import { useLeaveGuard } from "@/components/shared/use-leave-guard";
import { Button } from "@/components/ui/button";
import { useProjectShots } from "@/entities/shot/api";
import { useStoryBible } from "@/entities/story-bible/api";
import {
  type CharacterDnaOut,
  useCharacterDna,
  useCharacterSheetJobs,
} from "@/features/character-dna/api";
import { CastGallery } from "@/features/character-dna/components/cast-gallery";
import { CastNavigator } from "@/features/character-dna/components/cast-navigator";
import { CharacterReferencesPanel } from "@/features/character-dna/components/character-references-panel";
import { CharacterRulesMatrix } from "@/features/character-dna/components/character-rules-matrix";
import { CharacterStageCanvas } from "@/features/character-dna/components/character-stage-canvas";
import {
  type DnaDraft,
  type DnaEditorSection,
  DnaSpecEditor,
} from "@/features/character-dna/components/dna-spec-editor";
import { LineupBoard } from "@/features/character-dna/components/lineup-board";
import { ReviewCompareView } from "@/features/character-dna/components/review-compare-view";
import {
  type SheetGenerateRequest,
  SheetGenerateDialog,
} from "@/features/character-dna/components/sheet-generate-dialog";
import { SheetJobsStatus } from "@/features/character-dna/components/sheet-jobs-status";
import {
  computeCharacterReadiness,
  extractDnaProfile,
  isDnaShortcutBlocked,
} from "@/features/character-dna/dna-utils";
import { cn } from "@/lib/utils";

interface CharacterDnaPageProps {
  projectId: string;
}

type StudioViewMode = "lineup" | "sheet" | "review";
type InspectorTab = "spec" | "qc" | "references";

const STUDIO_MODES: readonly StudioViewMode[] = ["sheet", "lineup", "review"];
const NO_DRAFT: DnaDraft = {};

export default function CharacterDnaPage({ projectId }: CharacterDnaPageProps) {
  const { t } = useTranslation("character-dna");
  const searchCharacter = useSearch({ strict: false, select: (s) => s.character });
  const navigate = useNavigate();

  const storyBibleQuery = useStoryBible(projectId);
  const shotsQuery = useProjectShots(projectId);

  const characters = useMemo(() => {
    const list = (storyBibleQuery.data ?? []).filter((entry) => entry.entry_type === "character");
    const shots = shotsQuery.data ?? [];
    const shotCountMap = new Map<string, number>();
    for (const c of list) {
      shotCountMap.set(
        c.code_name,
        shots.filter((s) => s.subject_codes?.includes(c.code_name)).length,
      );
    }
    return [...list].sort((a, b) => {
      const aReady = computeCharacterReadiness(a).isFullyReady ? 1 : 0;
      const bReady = computeCharacterReadiness(b).isFullyReady ? 1 : 0;
      if (bReady !== aReady) return bReady - aReady;
      const aV2 = extractDnaProfile(a) ? 1 : 0;
      const bV2 = extractDnaProfile(b) ? 1 : 0;
      if (bV2 !== aV2) return bV2 - aV2;
      const aShots = shotCountMap.get(a.code_name) ?? 0;
      const bShots = shotCountMap.get(b.code_name) ?? 0;
      if (bShots !== aShots) return bShots - aShots;
      return a.display_name.localeCompare(b.display_name);
    });
  }, [storyBibleQuery.data, shotsQuery.data]);
  const castNames = useMemo(
    () => new Map(characters.map((c) => [c.code_name, c.display_name])),
    [characters],
  );

  const [selectedCodeName, setSelectedCodeName] = useState<string | undefined>(searchCharacter);
  const [studioMode, setStudioMode] = useState<StudioViewMode>("sheet");
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("spec");
  const [editorSection, setEditorSection] = useState<DnaEditorSection>("identity");
  const [sheetRequest, setSheetRequest] = useState<SheetGenerateRequest | null>(null);
  // Unsaved DNA edits per character: they survive tab, mode and character switches.
  const [drafts, setDrafts] = useState<Record<string, DnaDraft>>({});
  const hasUnsavedDrafts = Object.values(drafts).some((d) => Object.keys(d).length > 0);
  const leaveGuard = useLeaveGuard({ dirty: hasUnsavedDrafts });

  useEffect(() => {
    if (searchCharacter) setSelectedCodeName(searchCharacter);
  }, [searchCharacter]);

  const handleSelectCharacter = useCallback(
    (codeName: string) => {
      setSelectedCodeName(codeName);
      void navigate({
        to: "/projects/$projectId/$module",
        params: { projectId, module: "character-dna" },
        search: (prev) => ({ ...prev, character: codeName }),
        replace: true,
      });
    },
    [navigate, projectId],
  );

  const openGallery = useCallback(
    () =>
      navigate({
        to: "/projects/$projectId/$module",
        params: { projectId, module: "character-dna" },
        search: (prev) => ({ ...prev, character: undefined }),
      }),
    [navigate, projectId],
  );

  const selectedCharacter = useMemo(
    () => characters.find((c) => c.code_name === selectedCodeName) ?? characters[0],
    [characters, selectedCodeName],
  );

  const dnaQuery = useCharacterDna(projectId, selectedCharacter?.code_name);
  const sheetJobs = useCharacterSheetJobs(
    projectId,
    selectedCharacter?.id ?? "",
    selectedCharacter?.code_name ?? "",
  );

  const dnaByCode = useMemo(() => {
    const map = new Map<string, CharacterDnaOut>();
    if (selectedCharacter && dnaQuery.data) {
      map.set(selectedCharacter.code_name, dnaQuery.data);
    }
    return map;
  }, [selectedCharacter, dnaQuery.data]);

  const activeProfile = useMemo(
    () => (selectedCharacter ? extractDnaProfile(selectedCharacter, dnaQuery.data) : undefined),
    [selectedCharacter, dnaQuery.data],
  );

  const activeReadiness = useMemo(
    () =>
      selectedCharacter ? computeCharacterReadiness(selectedCharacter, dnaQuery.data) : undefined,
    [selectedCharacter, dnaQuery.data],
  );

  // Studio keyboard shortcuts: G lineup, S model sheet, R review, J/K next/previous character.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isDnaShortcutBlocked(e)) return;
      const key = e.key.toLowerCase();
      if (key === "g") {
        setStudioMode("lineup");
      } else if (key === "s") {
        setStudioMode("sheet");
      } else if (key === "r") {
        setStudioMode("review");
      } else if ((key === "j" || key === "k") && characters.length > 0) {
        const currentIndex = characters.findIndex(
          (c) => c.code_name === selectedCharacter?.code_name,
        );
        const delta = key === "j" ? 1 : -1;
        const nextChar = characters[(currentIndex + delta + characters.length) % characters.length];
        if (nextChar) handleSelectCharacter(nextChar.code_name);
      } else {
        return;
      }
      e.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [characters, selectedCharacter?.code_name, handleSelectCharacter]);

  const openSheetDialog = useCallback((request: SheetGenerateRequest) => {
    setSheetRequest(request);
  }, []);

  if (storyBibleQuery.isPending || shotsQuery.isPending) {
    return (
      <div
        role="status"
        className="flex h-[calc(100vh-7rem)] items-center justify-center gap-2 text-sm text-muted-foreground"
      >
        <LoaderCircle className="size-5 animate-spin" aria-hidden="true" />
        {t("loading")}
      </div>
    );
  }

  if (storyBibleQuery.isError) {
    return (
      <div className="flex h-[calc(100vh-7rem)] flex-col items-center justify-center gap-3 p-6 text-center">
        <p role="alert" className="text-sm text-destructive">
          {t("errors.storyBible", { message: storyBibleQuery.error?.message ?? "" })}
        </p>
        <Button variant="outline" size="sm" onClick={() => void storyBibleQuery.refetch()}>
          {t("errors.retry")}
        </Button>
      </div>
    );
  }

  if (characters.length === 0) {
    return (
      <div
        data-testid="character-dna-empty"
        className="flex h-[calc(100vh-7rem)] flex-col items-center justify-center gap-3 p-8 text-center"
      >
        <div className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Users className="size-6" aria-hidden="true" />
        </div>
        <h2 className="text-base font-semibold">{t("emptyCast.title")}</h2>
        <p className="max-w-md text-xs text-muted-foreground">{t("emptyCast.description")}</p>
      </div>
    );
  }

  // Without a character in the URL the stage opens on the cast; a card opens its DNA studio.
  if (!searchCharacter) {
    return (
      <CastGallery
        characters={characters}
        shots={shotsQuery.data ?? []}
        onOpen={handleSelectCharacter}
      />
    );
  }

  const rulesCount = activeProfile?.rules?.length ?? 0;
  const refsCount = activeProfile?.references?.length ?? 0;
  const candidateRefsCount = activeReadiness?.candidateRefsCount ?? 0;

  const pillars = activeReadiness
    ? [
        { key: "v2", label: t("readiness.dnaV2"), ok: activeReadiness.isV2, value: null },
        {
          key: "fields",
          label: t("readiness.fields"),
          ok: activeReadiness.fieldsReady,
          value: activeReadiness.approvedFieldsCount,
        },
        {
          key: "refs",
          label: t("readiness.references"),
          ok: activeReadiness.refsReady,
          value: activeReadiness.approvedRefsCount,
        },
        {
          key: "rules",
          label: t("readiness.rules"),
          ok: activeReadiness.rulesReady,
          value: activeReadiness.approvedRulesCount,
        },
      ]
    : [];
  const pillarsPassed = pillars.filter((p) => p.ok).length;
  const totalProposed =
    (activeReadiness?.proposedFieldsCount ?? 0) + (activeReadiness?.proposedRulesCount ?? 0);

  const modeLabel: Record<StudioViewMode, string> = {
    sheet: t("modes.sheet"),
    lineup: t("modes.lineup"),
    review: t("modes.review"),
  };
  const inspectorTabs: Array<{ id: InspectorTab; label: string; count: number | null }> = [
    { id: "spec", label: t("editor.title"), count: null },
    { id: "qc", label: t("rail.rules"), count: rulesCount },
    { id: "references", label: t("rail.references"), count: refsCount },
  ];

  return (
    <div
      data-testid="character-dna-page"
      className="flex h-[calc(100dvh-var(--app-chrome-h))] w-full flex-col gap-2.5 overflow-hidden"
    >
      <header className="glass flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-2">
        <div className="flex items-center gap-3">
          <button
            type="button"
            // Same page, other URL state: unsaved DNA drafts stay in memory for this character.
            onClick={() => void openGallery()}
            data-testid="cast-gallery-back"
            className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground focus-ring"
          >
            <ChevronLeft className="size-4" aria-hidden="true" />
            {t("gallery.back")}
          </button>
          <div className="hidden items-center gap-2 border-r border-border pr-3 text-xs sm:flex">
            <span className="size-2 rounded-full bg-success" aria-hidden="true" />
            <h1 className="font-semibold text-foreground">{t("title")}</h1>
          </div>

          <div
            role="tablist"
            aria-label={t("modes.label")}
            className="inline-flex items-center gap-0.5 rounded-xl border border-border bg-secondary/70 p-1"
          >
            {STUDIO_MODES.map((mode) => (
              <button
                key={mode}
                type="button"
                role="tab"
                aria-selected={studioMode === mode}
                data-testid={`mode-btn-${mode}`}
                onClick={() => setStudioMode(mode)}
                className={cn(
                  "flex items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-medium transition-all",
                  studioMode === mode
                    ? "bg-primary font-semibold text-primary-foreground shadow-xs"
                    : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                )}
              >
                <span>{modeLabel[mode]}</span>
                {mode === "review" && candidateRefsCount > 0 && (
                  <span
                    className={cn(
                      "rounded-full px-1.5 py-0 font-mono text-xs",
                      studioMode === "review"
                        ? "bg-primary-foreground/20 text-primary-foreground"
                        : "border border-warning/30 bg-warning/15 text-warning",
                    )}
                  >
                    {candidateRefsCount}
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>

        <div data-testid="character-readiness-bar" className="flex items-center gap-2.5">
          {selectedCharacter && activeReadiness && (
            <div className="group relative">
              <button
                type="button"
                aria-describedby="character-readiness-details"
                className="flex items-center gap-2 rounded-xl border border-border bg-secondary/70 px-3 py-1.5 text-xs transition-colors hover:bg-accent"
              >
                <span className="flex items-center gap-1" aria-hidden="true">
                  {pillars.map((p) => (
                    <span
                      key={p.key}
                      className={cn("size-1.5 rounded-full", p.ok ? "bg-success" : "bg-warning")}
                    />
                  ))}
                </span>
                <span className="font-medium text-foreground">
                  {t("readiness.ready")}: {pillarsPassed}/4
                </span>
                {totalProposed > 0 && (
                  <span className="font-mono font-medium text-warning">
                    · {t("nav.unmetItems", { count: totalProposed })}
                  </span>
                )}
              </button>

              <div
                id="character-readiness-details"
                role="tooltip"
                className="glass-strong absolute right-0 z-50 mt-2 hidden w-72 space-y-2 rounded-xl p-3.5 text-xs group-focus-within:block group-hover:block"
              >
                <div className="border-b border-border pb-1.5 font-semibold text-foreground">
                  {t("readiness.unmetTitle")}
                </div>
                {pillars.map((p) => (
                  <div key={p.key} className="flex items-center justify-between">
                    <span className="text-muted-foreground">{p.label}</span>
                    <span
                      className={cn(
                        "font-mono font-medium",
                        p.ok ? "text-success" : "text-warning",
                      )}
                    >
                      {p.value ?? (p.ok ? t("readiness.ready") : t("readiness.incomplete"))}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <Button
            size="sm"
            disabled={!activeProfile}
            title={activeProfile ? undefined : t("sheetDialog.blocked.notV2")}
            onClick={() => openSheetDialog({ kind: "face_sheet" })}
            className="rounded-xl text-xs font-semibold"
          >
            {t("references.generateSheet")}
          </Button>
        </div>
      </header>

      {shotsQuery.isError && (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-2 rounded-xl border border-warning/30 bg-warning/10 px-3 py-1.5 text-xs text-warning"
        >
          <span className="flex items-center gap-1.5">
            <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
            {t("errors.shots")}
          </span>
          <Button variant="outline" size="sm" onClick={() => void shotsQuery.refetch()}>
            {t("errors.retry")}
          </Button>
        </div>
      )}

      {selectedCharacter && dnaQuery.isError && (
        <div
          role="alert"
          className="flex shrink-0 items-center justify-between gap-2 rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-1.5 text-xs text-destructive"
        >
          <span className="flex items-center gap-1.5">
            <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
            {t("errors.dna", {
              name: selectedCharacter.display_name,
              message: dnaQuery.error?.message ?? "",
            })}
          </span>
          <Button variant="outline" size="sm" onClick={() => void dnaQuery.refetch()}>
            {t("errors.retry")}
          </Button>
        </div>
      )}

      <SheetJobsStatus
        projectId={projectId}
        jobs={sheetJobs.jobs}
        className="glass shrink-0 rounded-xl px-3 py-2"
      />

      <div className="flex min-h-0 flex-1 overflow-hidden rounded-2xl border border-border bg-card shadow-2xl">
        <CastNavigator
          characters={characters}
          shots={shotsQuery.data ?? []}
          dnaByCode={dnaByCode}
          selectedCodeName={selectedCharacter?.code_name}
          onSelectCharacter={handleSelectCharacter}
          className="h-full w-60 shrink-0"
        />

        {studioMode === "lineup" ? (
          <LineupBoard
            characters={characters}
            shots={shotsQuery.data ?? []}
            dnaByCode={dnaByCode}
            selectedCodeName={selectedCharacter?.code_name}
            onSelectCharacter={(codeName) => {
              handleSelectCharacter(codeName);
              setStudioMode("sheet");
            }}
            className="h-full min-w-0 flex-1"
          />
        ) : studioMode === "review" && selectedCharacter ? (
          <ReviewCompareView
            key={selectedCharacter.code_name}
            projectId={projectId}
            character={selectedCharacter}
            dna={dnaQuery.data}
            className="h-full min-w-0 flex-1"
          />
        ) : selectedCharacter ? (
          <>
            <CharacterStageCanvas
              key={selectedCharacter.code_name}
              projectId={projectId}
              character={selectedCharacter}
              dna={dnaQuery.data}
              onGenerateSheet={openSheetDialog}
              className="h-full min-w-0 flex-1"
            />

            <aside
              aria-label={t("inspector.label")}
              className="flex h-full w-96 shrink-0 flex-col overflow-hidden border-l border-border bg-card xl:w-[410px]"
            >
              <div className="shrink-0 border-b border-border bg-muted/25 p-2.5">
                <div
                  role="tablist"
                  aria-label={t("inspector.label")}
                  className="inline-flex w-full gap-0.5 rounded-xl border border-border bg-secondary/80 p-1"
                >
                  {inspectorTabs.map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={inspectorTab === tab.id}
                      data-testid={`inspector-tab-${tab.id}`}
                      onClick={() => setInspectorTab(tab.id)}
                      className={cn(
                        "flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs transition-all",
                        inspectorTab === tab.id
                          ? "border border-border/60 bg-card font-semibold text-foreground shadow-2xs"
                          : "font-medium text-muted-foreground hover:text-foreground",
                      )}
                    >
                      <span>{tab.label}</span>
                      {tab.count !== null && (
                        <span className="rounded border border-border/60 bg-muted px-1.5 py-0 font-mono text-xs text-foreground/80">
                          {tab.count}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex-1 overflow-hidden" role="tabpanel">
                {inspectorTab === "spec" ? (
                  <DnaSpecEditor
                    key={selectedCharacter.code_name}
                    projectId={projectId}
                    character={selectedCharacter}
                    dna={dnaQuery.data}
                    isLoading={dnaQuery.isPending}
                    draftValues={drafts[selectedCharacter.code_name] ?? NO_DRAFT}
                    onDraftChange={(next) =>
                      setDrafts((prev) => ({ ...prev, [selectedCharacter.code_name]: next }))
                    }
                    activeSection={editorSection}
                    onSectionChange={setEditorSection}
                    castNames={castNames}
                    className="h-full"
                  />
                ) : inspectorTab === "qc" ? (
                  <CharacterRulesMatrix
                    projectId={projectId}
                    character={selectedCharacter}
                    dna={dnaQuery.data}
                    className="h-full"
                  />
                ) : (
                  <CharacterReferencesPanel
                    projectId={projectId}
                    character={selectedCharacter}
                    dna={dnaQuery.data}
                    onGenerateSheet={openSheetDialog}
                    className="h-full border-0"
                  />
                )}
              </div>
            </aside>
          </>
        ) : null}
      </div>

      <LeaveGuardDialog
        open={leaveGuard.blocked}
        title={t("leaveGuard.title")}
        description={t("leaveGuard.description")}
        confirmLabel={t("leaveGuard.confirm")}
        onStay={leaveGuard.stay}
        onLeave={leaveGuard.leave}
      />

      {selectedCharacter && activeProfile && (
        <SheetGenerateDialog
          projectId={projectId}
          character={selectedCharacter}
          profile={activeProfile}
          request={sheetRequest}
          onClose={() => setSheetRequest(null)}
        />
      )}
    </div>
  );
}
