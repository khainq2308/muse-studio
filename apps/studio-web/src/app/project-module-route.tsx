import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { LoaderCircle } from "lucide-react";
import { Suspense, useCallback, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { LeaveGuardDialog } from "@/components/shared/leave-guard-dialog";
import { useLeaveGuard } from "@/components/shared/use-leave-guard";
import ModuleLoadingFallback from "@/app/module-loading-fallback";
import NotFoundPage from "@/app/not-found-page";
import { hasStageTabs, isProjectModule, STAGE_TABS_HEIGHT } from "@/app/project-modules";
import { StageTabs } from "@/app/shell/stage-tabs";
import { useProjects } from "@/entities/project/api";
import type { ScriptStudioView } from "@/features/script-studio";
import type { ShotBoardNavigateOptions, ShotBoardSearch } from "@/features/shot-board";
import type { WorkflowNavigationTarget } from "@/features/workflow-canvas";
import { lazyWithRetry } from "@/lib/lazy-with-retry";

const QueueMonitorPage = lazyWithRetry(() => import("@/features/queue-monitor"));
const ScriptStudioPage = lazyWithRetry(() => import("@/features/script-studio"));
const CharacterDnaPage = lazyWithRetry(() => import("@/features/character-dna"));
const SetDesignPage = lazyWithRetry(() => import("@/features/set-design"));
const PropsPage = lazyWithRetry(() => import("@/features/props"));
const ShotBoardPage = lazyWithRetry(() => import("@/features/shot-board"));
const WorkflowCanvasPage = lazyWithRetry(() => import("@/features/workflow-canvas"));
const TimelineEditorPage = lazyWithRetry(() =>
  import("@/features/timeline-editor").then((m) => ({ default: m.default })),
);
const DeliverPage = lazyWithRetry(() =>
  import("@/features/timeline-editor").then((m) => ({ default: m.DeliverPage })),
);
const ProjectSettingsPage = lazyWithRetry(() =>
  import("@/features/projects").then((m) => ({ default: m.ProjectSettingsPage })),
);
const ProjectDataPage = lazyWithRetry(() =>
  import("@/features/system-ops").then((m) => ({ default: m.ProjectDataPage })),
);

export default function ProjectModuleRoute() {
  const { t } = useTranslation();
  const { projectId, module } = useParams({ from: "/_shell/projects/$projectId/$module" });
  // The API has no GET /api/v1/projects/{project_id}; the unpaginated project list is the
  // contract for checking that a deep-linked project exists.
  const projectsQuery = useProjects();
  if (projectsQuery.isPending) {
    return (
      <p role="status" className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
        <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
        {t("projectRoute.loading")}
      </p>
    );
  }

  const activeProject = projectsQuery.data?.find((project) => project.id === projectId);

  // Only a successful list proves absence. On auth/network errors the module renders and
  // surfaces its own error state instead of claiming the project does not exist.
  if (projectsQuery.isSuccess && !activeProject) {
    return (
      <section
        data-testid="project-not-found"
        data-project-id={projectId}
        className="rounded-xl border border-border bg-card p-6"
      >
        <NotFoundPage
          headingLevel={2}
          title={t("projectRoute.notFoundTitle")}
          message={t("projectRoute.notFoundMessage", { projectId })}
        />
      </section>
    );
  }

  // The router rejects unknown modules before rendering; this narrows the type.
  if (!isProjectModule(module)) return <NotFoundPage headingLevel={2} />;

  // Remount per project so no local UI state (filters, open editors) leaks across projects.
  const content = (
    <Suspense fallback={<ModuleLoadingFallback />}>
      {module === "script-studio" ? (
        <ScriptStudioModule key={projectId} projectId={projectId} />
      ) : module === "character-dna" ? (
        <CharacterDnaPage key={projectId} projectId={projectId} />
      ) : module === "set-design" ? (
        <SetDesignPage key={projectId} projectId={projectId} />
      ) : module === "props" ? (
        <PropsPage key={projectId} projectId={projectId} />
      ) : module === "queue-monitor" ? (
        <QueueMonitorPage key={projectId} projectId={projectId} />
      ) : module === "shot-board" ? (
        <ShotBoardModule key={projectId} projectId={projectId} />
      ) : module === "workflow-canvas" ? (
        <WorkflowCanvasModule key={projectId} projectId={projectId} />
      ) : module === "timeline-editor" ? (
        <EditStageModule key={projectId} projectId={projectId} />
      ) : module === "deliver" ? (
        <DeliverStageModule key={projectId} projectId={projectId} />
      ) : (
        <div key={projectId} className="space-y-8">
          <ProjectSettingsPage projectId={projectId} />
          <div className="border-t border-border pt-6">
            <ProjectDataPage projectId={projectId} />
          </div>
        </div>
      )}
    </Suspense>
  );

  // The project name, format and module navigation live in the app shell's project bar.
  return (
    <>
      <section
        data-testid="project-module-route"
        data-project-id={projectId}
        data-module={module}
        // Full-height stages size themselves from --app-chrome-h; the tab row is chrome too.
        style={
          hasStageTabs(module)
            ? ({
                "--app-chrome-h": `calc(var(--app-header-pt) + var(--app-header-h) + var(--app-main-pt) + var(--app-main-pb) + ${STAGE_TABS_HEIGHT})`,
              } as CSSProperties)
            : undefined
        }
      >
        <StageTabs projectId={projectId} module={module} />
        {content}
      </section>
    </>
  );
}

/** Connects Script & Story Bible to its URL state (`?view=script|bible`) with an unsaved guard. */
function ScriptStudioModule({ projectId }: { projectId: string }) {
  const { t } = useTranslation("script-studio");
  const { view } = useSearch({ from: "/_shell/projects/$projectId/$module" });
  const navigate = useNavigate();
  const [dirty, setDirty] = useState(false);
  const guard = useLeaveGuard({ dirty });
  const onViewChange = useCallback(
    (next: ScriptStudioView, options?: { replace?: boolean }) =>
      void navigate({
        to: "/projects/$projectId/$module",
        params: { projectId, module: "script-studio" },
        search: { view: next },
        replace: options?.replace ?? false,
      }),
    [navigate, projectId],
  );
  return (
    <>
      <LeaveGuardDialog
        open={guard.blocked}
        title={t("leaveTitle")}
        description={t("leaveBody")}
        confirmLabel={t("leaveConfirm")}
        onStay={guard.stay}
        onLeave={guard.leave}
      />
      <ScriptStudioPage
        projectId={projectId}
        view={view}
        onViewChange={onViewChange}
        onDirtyChange={setDirty}
      />
    </>
  );
}

/** Connects the Shot Board to its URL state (`?shot=<id>&tab=<tab>`). */
function ShotBoardModule({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const search = useSearch({ from: "/_shell/projects/$projectId/$module" });
  const navigate = useNavigate();
  // An open shot editor with unsaved changes blocks leaving the stage (another module, another
  // project, reload); switching shots inside the board is confirmed by the page itself.
  const [dirty, setDirty] = useState(false);
  // A composer draft survives switching modules, so it only arms the reload/close-tab prompt.
  const [unsavedWork, setUnsavedWork] = useState(false);
  const guard = useLeaveGuard({ dirty, unloadDirty: unsavedWork });
  const onSearchChange = useCallback(
    (next: ShotBoardSearch, options?: ShotBoardNavigateOptions) =>
      void navigate({
        to: "/projects/$projectId/$module",
        params: { projectId, module: "shot-board" },
        search: next,
        replace: options?.replace ?? false,
      }),
    [navigate, projectId],
  );
  return (
    <>
      <LeaveGuardDialog
        open={guard.blocked}
        title={t("leaveGuard.shotEditTitle")}
        description={t("leaveGuard.shotEditBody")}
        confirmLabel={t("leaveGuard.confirm")}
        onStay={guard.stay}
        onLeave={guard.leave}
      />
      <ShotBoardPage
        projectId={projectId}
        search={search}
        onSearchChange={onSearchChange}
        onDirtyChange={setDirty}
        onUnsavedWorkChange={setUnsavedWork}
      />
    </>
  );
}

/**
 * Connects the workflow canvas to its URL state (`?run=<run_id>`), guards unsaved graph edits
 * and opens the stages a node's output points to (Queue Monitor, a shot, Deliver).
 */
function WorkflowCanvasModule({ projectId }: { projectId: string }) {
  const { t } = useTranslation("workflow-canvas");
  const { run } = useSearch({ from: "/_shell/projects/$projectId/$module" });
  const navigate = useNavigate();
  const [dirty, setDirty] = useState(false);
  const guard = useLeaveGuard({ dirty });
  const onSelectedRunChange = useCallback(
    (next: string | undefined) =>
      void navigate({
        to: "/projects/$projectId/$module",
        params: { projectId, module: "workflow-canvas" },
        search: next ? { run: next } : {},
        replace: true,
      }),
    [navigate, projectId],
  );
  const onNavigate = useCallback(
    (target: WorkflowNavigationTarget) =>
      void navigate({
        to: "/projects/$projectId/$module",
        params: { projectId, module: target.module },
        search: target.module === "shot-board" ? { shot: target.shotId } : {},
      }),
    [navigate, projectId],
  );
  return (
    <>
      <LeaveGuardDialog
        open={guard.blocked}
        title={t("graph.leaveTitle")}
        description={t("graph.leaveBody")}
        confirmLabel={t("graph.leaveConfirm")}
        onStay={guard.stay}
        onLeave={guard.leave}
      />
      <WorkflowCanvasPage
        projectId={projectId}
        selectedRunId={run}
        onSelectedRunChange={onSelectedRunChange}
        onDirtyChange={setDirty}
        onNavigate={onNavigate}
      />
    </>
  );
}

/** Opens another module of the same project. */
function useOpenModule(projectId: string) {
  const navigate = useNavigate();
  return useCallback(
    (module: "shot-board" | "timeline-editor") =>
      void navigate({ to: "/projects/$projectId/$module", params: { projectId, module } }),
    [navigate, projectId],
  );
}

/**
 * The Edit stage with a guard: unsaved clip edits live only in the page, so leaving the stage
 * (another module, another project, reload) asks before discarding them.
 */
function EditStageModule({ projectId }: { projectId: string }) {
  const { t } = useTranslation("timeline-editor");
  const openModule = useOpenModule(projectId);
  const [dirty, setDirty] = useState(false);
  const guard = useLeaveGuard({ dirty });
  return (
    <>
      {/* Modal, so nothing can be edited while the leave is pending; Cancel has focus. */}
      <LeaveGuardDialog
        open={guard.blocked}
        title={t("timeline.leaveTitle")}
        description={t("timeline.leaveBody")}
        confirmLabel={t("timeline.leaveConfirm")}
        onStay={guard.stay}
        onLeave={guard.leave}
      />
      <TimelineEditorPage
        projectId={projectId}
        onDirtyChange={setDirty}
        onOpenShots={() => openModule("shot-board")}
      />
    </>
  );
}

function DeliverStageModule({ projectId }: { projectId: string }) {
  const openModule = useOpenModule(projectId);
  return <DeliverPage projectId={projectId} onOpenEdit={() => openModule("timeline-editor")} />;
}
