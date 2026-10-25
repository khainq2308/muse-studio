import { useBlocker, useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { LoaderCircle } from "lucide-react";
import { lazy, Suspense, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import ModuleLoadingFallback from "@/app/module-loading-fallback";
import NotFoundPage from "@/app/not-found-page";
import { isProjectModule } from "@/app/project-modules";
import { useProjects } from "@/entities/project/api";
import type { ScriptStudioView } from "@/features/script-studio";
import type { ShotBoardNavigateOptions, ShotBoardSearch } from "@/features/shot-board";

const QueueMonitorPage = lazy(() => import("@/features/queue-monitor"));
const ScriptStudioPage = lazy(() => import("@/features/script-studio"));
const ShotBoardPage = lazy(() => import("@/features/shot-board"));
const WorkflowCanvasPage = lazy(() => import("@/features/workflow-canvas"));
const TimelineEditorPage = lazy(() =>
  import("@/features/timeline-editor").then((m) => ({ default: m.default })),
);
const DeliverPage = lazy(() =>
  import("@/features/timeline-editor").then((m) => ({ default: m.DeliverPage })),
);
const ProjectSettingsPage = lazy(() =>
  import("@/features/projects").then((m) => ({ default: m.ProjectSettingsPage })),
);
const ProjectDataPage = lazy(() =>
  import("@/features/system-ops").then((m) => ({ default: m.ProjectDataPage })),
);

export default function ProjectModuleRoute() {
  const { projectId, module } = useParams({ from: "/_shell/projects/$projectId/$module" });
  // The API has no GET /api/v1/projects/{project_id}; the unpaginated project list is the
  // contract for checking that a deep-linked project exists.
  const projectsQuery = useProjects();
  if (projectsQuery.isPending) {
    return (
      <p role="status" className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
        <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
        Loading project...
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
          title="Project not found"
          message={`No project with ID "${projectId}" exists, or it has been deleted.`}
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
      ) : module === "queue-monitor" ? (
        <QueueMonitorPage key={projectId} projectId={projectId} />
      ) : module === "shot-board" ? (
        <ShotBoardModule key={projectId} projectId={projectId} />
      ) : module === "workflow-canvas" ? (
        <WorkflowCanvasPage key={projectId} projectId={projectId} />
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
      <section data-testid="project-module-route" data-project-id={projectId} data-module={module}>
        {content}
      </section>
    </>
  );
}

/** Connects Script & Story Bible to its URL state (`?view=script|bible`) with an unsaved guard. */
function ScriptStudioModule({ projectId }: { projectId: string }) {
  const { t } = useTranslation("script-studio");
  const { t: tCommon } = useTranslation();
  const { view } = useSearch({ from: "/_shell/projects/$projectId/$module" });
  const navigate = useNavigate();
  const [dirty, setDirty] = useState(false);
  const blocker = useBlocker({
    shouldBlockFn: ({ current, next }) => {
      if (!dirty) return false;
      return next.pathname !== current.pathname;
    },
    enableBeforeUnload: () => dirty,
    withResolver: true,
  });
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
      <Dialog
        open={blocker.status === "blocked"}
        onOpenChange={(open) => {
          if (!open && blocker.status === "blocked") blocker.reset();
        }}
      >
        <DialogContent role="alertdialog" showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{t("leaveTitle")}</DialogTitle>
            <DialogDescription>{t("leaveBody")}</DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="outline" autoFocus>
                {tCommon("actions.cancel")}
              </Button>
            </DialogClose>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                if (blocker.status === "blocked") blocker.proceed();
              }}
            >
              {t("leaveConfirm")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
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
  const search = useSearch({ from: "/_shell/projects/$projectId/$module" });
  const navigate = useNavigate();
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
  return <ShotBoardPage projectId={projectId} search={search} onSearchChange={onSearchChange} />;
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
  const { t: tCommon } = useTranslation();
  const openModule = useOpenModule(projectId);
  const [dirty, setDirty] = useState(false);
  const blocker = useBlocker({
    shouldBlockFn: ({ current, next }) => {
      if (!dirty) return false;
      return next.pathname !== current.pathname;
    },
    enableBeforeUnload: () => dirty,
    withResolver: true,
  });
  return (
    <>
      {/* Modal, so nothing can be edited while the leave is pending; Cancel has focus. */}
      <Dialog
        open={blocker.status === "blocked"}
        onOpenChange={(open) => {
          if (!open && blocker.status === "blocked") blocker.reset();
        }}
      >
        <DialogContent role="alertdialog" showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>{t("timeline.leaveTitle")}</DialogTitle>
            <DialogDescription>{t("timeline.leaveBody")}</DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <DialogClose asChild>
              <Button type="button" variant="outline" autoFocus>
                {tCommon("actions.cancel")}
              </Button>
            </DialogClose>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                if (blocker.status === "blocked") blocker.proceed();
              }}
            >
              {t("timeline.leaveConfirm")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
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
