import { Link } from "@tanstack/react-router";
import { FilePenLine, History } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { QueryState } from "@/components/shared/query-state";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { ProjectShot } from "@/entities/shot/api";
import {
  mentionNames,
  mentionSegments,
  revisionStatus,
  scriptScenes,
  shotEntries,
} from "@/features/script-studio/script-document";
import type { ScriptRevision, StoryBibleEntry } from "@/features/script-studio/state";
import { cn } from "@/lib/utils";

const NO_NAMES: string[] = [];

interface ScriptDocumentProps {
  projectId: string;
  /** Project name and logline; empty while the project list loads. */
  title: string;
  description: string;
  shots: readonly ProjectShot[];
  entries: readonly StoryBibleEntry[];
  shotsPending: boolean;
  shotsError: string | null;
  onRetry: () => void;
  /** Saved revisions, or undefined while they load or when they failed to load. */
  revisions: readonly ScriptRevision[] | undefined;
  onReimport: () => void;
  /** Secondary page actions (export, refresh) in the document header. */
  actions?: ReactNode;
  footer?: ReactNode;
}

/** The applied script read back from its shots, as a screenplay page grouped by scene. */
export function ScriptDocument({
  projectId,
  title,
  description,
  shots,
  entries,
  shotsPending,
  shotsError,
  onRetry,
  revisions,
  onReimport,
  actions,
  footer,
}: ScriptDocumentProps) {
  const { t } = useTranslation("script-studio");
  const scenes = useMemo(() => scriptScenes(shots, entries), [entries, shots]);
  const status = useMemo(() => revisionStatus(revisions ?? []), [revisions]);
  const namesByShot = useMemo(
    () => new Map(shots.map((shot) => [shot.id, shotEntries(shot, entries).flatMap(mentionNames)])),
    [entries, shots],
  );

  return (
    <article
      aria-labelledby="script-document-heading"
      data-testid="script-document"
      className="glass min-w-0 rounded-3xl px-5 py-6 sm:px-10 sm:py-8 lg:min-h-[calc(100dvh-8rem)]"
    >
      <div className="flex flex-wrap items-center gap-2">
        {revisions && (
          <span
            data-testid="script-revision-status"
            className="inline-flex items-center gap-1.5 rounded-full border border-border px-3 py-1 text-xs text-muted-foreground"
          >
            <span
              className={cn(
                "size-1.5 rounded-full",
                status.anyApplied ? "bg-success" : "bg-muted-foreground",
              )}
              aria-hidden="true"
            />
            {status.anyApplied ? t("document.scriptApplied") : t("document.noAppliedRevision")}
          </span>
        )}
        {status.pendingDraft && (
          <span className="rounded-full border border-warning/40 bg-warning/10 px-3 py-1 text-xs text-warning">
            {t("document.pendingDraft", { version: status.pendingDraft.version_number })}
          </span>
        )}
        {shots.length > 0 && (
          <span className="rounded-full border border-border px-3 py-1 text-xs text-muted-foreground">
            {t("document.scenesCount", { count: scenes.length })} ·{" "}
            {t("document.shotsCount", { count: shots.length })}
          </span>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {revisions && revisions.length > 0 && <RevisionHistory revisions={revisions} />}
          <Button
            type="button"
            size="sm"
            className="rounded-full"
            onClick={onReimport}
            aria-label={shots.length > 0 ? t("document.reimport") : t("document.import")}
          >
            <FilePenLine aria-hidden="true" />
            {/* Short label so the toolbar stays on one line next to the status chips. */}
            {shots.length > 0 ? t("document.reimportShort") : t("document.import")}
          </Button>
          {actions}
        </div>
      </div>

      <h2
        id="script-document-heading"
        className="mt-6 text-3xl font-semibold tracking-tight break-words sm:text-4xl"
      >
        {title || t("title")}
      </h2>
      {description && <p className="mt-2 max-w-prose text-muted-foreground">{description}</p>}

      <div className="mt-6">
        <QueryState
          isLoading={shotsPending}
          isError={Boolean(shotsError)}
          hasData={shots.length > 0}
          isEmpty={shots.length === 0}
          loadingMessage={t("loading")}
          errorMessage={shotsError ?? ""}
          emptyTitle={t("document.emptyTitle")}
          emptyDescription={
            status.pendingDraft
              ? t("document.emptyWithDraft", { version: status.pendingDraft.version_number })
              : t("document.emptyDescription")
          }
          onRetry={onRetry}
        >
          {scenes.map((scene) => (
            <section
              key={scene.sceneId}
              aria-labelledby={`script-scene-${scene.sceneId}`}
              data-testid={`script-scene-${scene.number}`}
            >
              <h3
                id={`script-scene-${scene.sceneId}`}
                className="mt-7 mb-3 flex items-center gap-3 font-mono text-xs font-semibold tracking-widest text-muted-foreground uppercase after:h-px after:flex-1 after:bg-border"
              >
                {scene.location
                  ? t("document.sceneWithLocation", {
                      number: scene.number,
                      location: scene.location,
                    })
                  : t("document.scene", { number: scene.number })}
              </h3>
              <ol className="space-y-3">
                {scene.shots.map((shot) => (
                  <ScriptBeat
                    key={shot.id}
                    projectId={projectId}
                    shot={shot}
                    names={namesByShot.get(shot.id) ?? NO_NAMES}
                  />
                ))}
              </ol>
            </section>
          ))}
        </QueryState>
      </div>
      {footer}
    </article>
  );
}

function ScriptBeat({
  projectId,
  shot,
  names,
}: {
  projectId: string;
  shot: ProjectShot;
  names: string[];
}) {
  const { t } = useTranslation("script-studio");
  const text = shot.action.trim() || shot.title;
  const segments = useMemo(() => mentionSegments(text, names), [names, text]);
  return (
    <li
      data-testid={`script-beat-${shot.id}`}
      className="grid max-w-3xl grid-cols-[4rem_minmax(0,1fr)] gap-3 text-base leading-relaxed"
    >
      <Link
        to="/projects/$projectId/$module"
        params={{ projectId, module: "shot-board" }}
        search={{ shot: shot.id }}
        aria-label={t("document.openShot", { number: shot.sequence_index, title: shot.title })}
        className="pt-1 font-mono text-xs text-selection uppercase hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        {t("document.shotNumber", { number: shot.sequence_index })}
      </Link>
      <div className="min-w-0 break-words">
        <p>
          {segments.map((segment, index) =>
            segment.mention ? (
              <span key={index} className="font-medium text-selection">
                {segment.text}
              </span>
            ) : (
              segment.text
            ),
          )}
        </p>
        {shot.dialogue.trim() && (
          <p className="mt-1 text-sm text-muted-foreground italic">“{shot.dialogue.trim()}”</p>
        )}
      </div>
    </li>
  );
}

function RevisionHistory({ revisions }: { revisions: readonly ScriptRevision[] }) {
  const { t, i18n } = useTranslation("script-studio");
  const ordered = [...revisions].sort((a, b) => b.version_number - a.version_number);
  const formatter = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="rounded-full">
          <History aria-hidden="true" />
          {t("document.revisions", { count: revisions.length })}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(24rem,calc(100vw-2rem))] p-2">
        <ol data-testid="script-revision-history" className="max-h-96 space-y-1 overflow-y-auto">
          {ordered.map((revision) => {
            const created = new Date(revision.created_at);
            return (
              <li key={revision.id} className="rounded-xl p-3 hover:bg-accent/40">
                <div className="flex items-center gap-2 text-sm">
                  <span className="font-mono font-semibold">v{revision.version_number}</span>
                  <span
                    className={cn(
                      "rounded-full px-2 text-xs",
                      revision.is_approved
                        ? "bg-success/15 text-success"
                        : "bg-warning/15 text-warning",
                    )}
                  >
                    {revision.is_approved ? t("document.everApplied") : t("document.draft")}
                  </span>
                  {!Number.isNaN(created.getTime()) && (
                    <time
                      dateTime={revision.created_at}
                      className="ml-auto text-xs text-muted-foreground"
                    >
                      {formatter.format(created)}
                    </time>
                  )}
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {t("document.revisionCounts", {
                    scenes: revision.detected_scenes,
                    shots: revision.detected_shots,
                    characters: revision.detected_characters,
                  })}
                </p>
                {revision.diff_summary && (
                  <p className="mt-1 line-clamp-3 text-xs break-words">{revision.diff_summary}</p>
                )}
              </li>
            );
          })}
        </ol>
        <p className="px-3 pt-1 pb-2 text-xs text-muted-foreground">
          {t("document.revisionsHint")}
        </p>
      </PopoverContent>
    </Popover>
  );
}
