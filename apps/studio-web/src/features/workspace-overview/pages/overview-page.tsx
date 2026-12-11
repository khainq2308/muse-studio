import { isReferenceImageJobWaiting } from "@/entities/reference-image/state";
import { isSetImageJob } from "@/entities/story-bible/set-target";
import { useStoryBible } from "@/entities/story-bible/api";
import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { QueryState } from "@/components/shared/query-state";
import { useProjectExportHistory } from "@/entities/export/api";
import { useConnections } from "@/entities/connection/api";
import { useProjects, type ProjectListItem } from "@/entities/project/api";
import { projectShotsQueryOptions, type ProjectShot } from "@/entities/shot/api";
import { groupShotsByScene } from "@/entities/shot/order";
import { useReferenceImageJobList } from "@/entities/reference-image/api";
import { useRecentProjectTasks } from "@/entities/task/api";
import {
  attentionCount,
  connectionAttention,
  imageQuestionAttention,
  projectAttention,
  type AttentionItem,
} from "@/features/workspace-overview/attention";
import {
  AttentionInbox,
  type AttentionGap,
} from "@/features/workspace-overview/components/attention-inbox";
import {
  OverviewAmbient,
  OverviewHero,
} from "@/features/workspace-overview/components/overview-hero";
import {
  ProjectProgressCard,
  type ProgressState,
} from "@/features/workspace-overview/components/project-progress-card";
import {
  deriveNextStep,
  posterFrame,
  shouldReadExports,
  summarizeProgress,
  type NextStep,
} from "@/features/workspace-overview/progress";
import { authErrorMessage } from "@/lib/api/errors";
import { useSessionStore } from "@/lib/stores/session-store";
import { compareNewestFirst } from "@/lib/time";

/**
 * Projects whose shot lists are loaded for progress. The API has no project summary endpoint,
 * so each card costs one `GET /projects/{id}/shots`; older projects stay on the Projects page.
 */
export const RECENT_PROJECT_LIMIT = 4;

export function OverviewPage() {
  const { t } = useTranslation("workspace-overview");
  const activeAdminToken = useSessionStore((state) => state.adminToken);
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const projectQuery = useProjects();

  const allProjects = projectQuery.data ?? [];
  const recentProjects = [...allProjects]
    .sort((a, b) => compareNewestFirst(a.last_activity_at, b.last_activity_at))
    .slice(0, RECENT_PROJECT_LIMIT);

  const shotQueries = useQueries({
    queries: recentProjects.map((project) => projectShotsQueryOptions(sessionVersion, project.id)),
  });

  // `heroStep` is the hero project's next step enriched with its queue, the connections and its
  // export history; every other card only knows its shots.
  function progressState(index: number, heroStep?: NextStep | null): ProgressState {
    const query = shotQueries[index];
    if (!query || query.isPending) return { status: "loading" };
    if (query.isError) {
      return {
        status: "error",
        message: authErrorMessage(query.error, activeAdminToken, "shots"),
        onRetry: () => void query.refetch(),
      };
    }
    return {
      status: "ready",
      progress: summarizeProgress(query.data),
      nextStep: (index === 0 && heroStep) || deriveNextStep(query.data),
      posterAssetId: posterFrame(query.data),
    };
  }

  const hero = recentProjects[0];
  const heroShotsQuery = shotQueries[0];
  const heroState = hero ? progressState(0) : null;
  const connections = useConnectionAttention();
  const noProjects = projectQuery.isSuccess && allProjects.length === 0;

  return (
    <div className="relative isolate space-y-4">
      <OverviewAmbient assetId={heroState?.status === "ready" ? heroState.posterAssetId : null} />
      <h1 className="sr-only">{t("title")}</h1>

      <QueryState
        isLoading={projectQuery.isPending}
        isError={projectQuery.isError}
        isEmpty={allProjects.length === 0}
        hasData={allProjects.length > 0}
        loadingMessage={t("loadingProjects")}
        errorMessage={authErrorMessage(projectQuery.error, activeAdminToken, "projects")}
        emptyTitle={t("noProjectsTitle")}
        emptyDescription={t("noProjectsDescription")}
        onRetry={() => void projectQuery.refetch()}
      >
        {hero && heroState && heroShotsQuery && (
          <HeroAndInbox
            project={hero}
            state={heroState}
            shotsQuery={heroShotsQuery}
            connections={connections}
          >
            {(heroStep) => (
              <section
                aria-labelledby="overview-projects-heading"
                className="glass min-w-0 space-y-3 rounded-3xl p-4"
              >
                <div className="flex items-baseline justify-between gap-2 px-1">
                  <h2
                    id="overview-projects-heading"
                    className="text-lg font-semibold tracking-tight"
                  >
                    {t("projects.title")}
                  </h2>
                  {allProjects.length > recentProjects.length ? (
                    <Link
                      to="/projects"
                      className="text-xs text-muted-foreground hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    >
                      {t("viewAllCount", { count: allProjects.length })}
                    </Link>
                  ) : (
                    <span className="font-mono text-xs tracking-widest text-muted-foreground uppercase">
                      {t("projects.recent")}
                    </span>
                  )}
                </div>
                <ul
                  aria-label={t("recentlyUpdated")}
                  className="grid grid-cols-1 gap-3 sm:grid-cols-2 2xl:grid-cols-4"
                >
                  {recentProjects.map((project, index) => (
                    <ProjectProgressCard
                      key={project.id}
                      project={project}
                      state={progressState(index, heroStep)}
                    />
                  ))}
                  <li className="min-h-72">
                    <Link
                      to="/projects"
                      className="flex h-full min-h-72 flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-border text-sm text-muted-foreground transition-colors hover:border-foreground/40 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    >
                      <Plus className="size-7" aria-hidden="true" />
                      {t("projects.newProject")}
                    </Link>
                  </li>
                </ul>
              </section>
            )}
          </HeroAndInbox>
        )}
      </QueryState>

      {/* Connections matter before the first project too: nothing generates without one. */}
      {noProjects && (connections.items.length > 0 || connections.gap) && (
        <AttentionInbox
          projectId={null}
          items={connections.items}
          generating={null}
          gaps={connections.gap ? [connections.gap] : []}
          loading={false}
        />
      )}
    </div>
  );
}

/** Connection problems, or the failure to read them, for the "Needs you" list. */
interface ConnectionState {
  items: AttentionItem[];
  gap: AttentionGap | null;
  loading: boolean;
}

function useConnectionAttention(): ConnectionState {
  const connectionQuery = useConnections();
  const items = useMemo(
    () => (connectionQuery.data ? connectionAttention(connectionQuery.data) : []),
    [connectionQuery.data],
  );
  return {
    items,
    gap: connectionQuery.isError
      ? { source: "connections", onRetry: () => void connectionQuery.refetch() }
      : null,
    loading: connectionQuery.isPending,
  };
}

/**
 * The project to continue across the top, then what needs the user in it beside the project
 * posters (`children`). Reads that project's queue; its shots come from the page.
 */
function HeroAndInbox({
  project,
  state,
  shotsQuery,
  connections,
  children,
}: {
  project: ProjectListItem;
  state: ProgressState;
  shotsQuery: UseQueryResult<ProjectShot[]>;
  connections: ConnectionState;
  /** Receives the hero project's enriched next step so its card agrees with the hero. */
  children: (heroStep: NextStep | null) => ReactNode;
}) {
  const tasksQuery = useRecentProjectTasks(project.id);
  const imageJobs = useReferenceImageJobList(project.id);
  // Only read to say which location a waiting set image question is about.
  const setQuestion = (imageJobs.data?.items ?? []).some(
    (job) => isSetImageJob(job) && isReferenceImageJobWaiting(job),
  );
  const bible = useStoryBible(project.id, { enabled: setQuestion });
  const imageItems = useMemo(
    () => imageQuestionAttention(imageJobs.data?.items ?? [], bible.data ?? []),
    [imageJobs.data, bible.data],
  );
  const shots = shotsQuery.data;
  const tasks = tasksQuery.data;
  const projectItems = useMemo(
    () => (shots && tasks ? projectAttention(shots, tasks) : null),
    [shots, tasks],
  );

  // Next step with what is already loaded: provider questions from the queue summary and
  // connection problems from the connections list (no extra requests). The export history is
  // one more GET, read only for this hero project and only once every shot has a take, so it
  // is not fetched per card (the API has no project summary endpoint).
  const nextStepContext = useMemo(
    () => ({
      awaitingInput: tasks?.summary.awaiting_input_tasks,
      connectionProblem: connections.items.length > 0,
    }),
    [tasks?.summary.awaiting_input_tasks, connections.items.length],
  );
  const exportsQuery = useProjectExportHistory(
    project.id,
    shots !== undefined && shouldReadExports(shots, nextStepContext),
  );
  const heroStep = useMemo(
    () =>
      shots ? deriveNextStep(shots, { ...nextStepContext, exports: exportsQuery.data }) : null,
    [shots, nextStepContext, exportsQuery.data],
  );
  const heroState: ProgressState =
    state.status === "ready" && heroStep ? { ...state, nextStep: heroStep } : state;

  // Shots are not polled here; refresh them when a task finishes so a new take, failure or
  // unblocked shot shows up together with the queue that reported it.
  const activeTasks = tasks?.summary.active_tasks;
  const previousActive = useRef(activeTasks);
  const { refetch: refetchShots } = shotsQuery;
  useEffect(() => {
    const before = previousActive.current;
    previousActive.current = activeTasks;
    if (before !== undefined && activeTasks !== undefined && activeTasks < before) {
      void refetchShots();
    }
  }, [activeTasks, refetchShots]);

  const gaps: AttentionGap[] = [
    ...(connections.gap ? [connections.gap] : []),
    ...(shotsQuery.isError
      ? [{ source: "shots" as const, onRetry: () => void shotsQuery.refetch() }]
      : []),
    ...(tasksQuery.isError
      ? [{ source: "tasks" as const, onRetry: () => void tasksQuery.refetch() }]
      : []),
  ];
  const loading = connections.loading || shotsQuery.isPending || tasksQuery.isPending;
  const items = [...connections.items, ...imageItems, ...(projectItems?.items ?? [])];
  const complete = gaps.length === 0 && !loading;

  return (
    <>
      <OverviewHero
        project={project}
        state={heroState}
        sceneCount={shots ? groupShotsByScene(shots).length : null}
        attentionCount={complete ? attentionCount(items) : null}
        generating={projectItems ? projectItems.generating : null}
      />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
        <AttentionInbox
          projectId={project.id}
          items={items}
          generating={projectItems ? projectItems.generating : null}
          gaps={gaps}
          loading={loading}
        />
        {children(heroStep)}
      </div>
    </>
  );
}

export default OverviewPage;
