import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowRight, Plus } from "lucide-react";
import { useState } from "react";
import { TakeMedia } from "@/components/shared/take-media";
import { useTranslation } from "react-i18next";
import { QueryState } from "@/components/shared/query-state";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useCreateProject, useProjects } from "@/entities/project/api";
import { projectShotsQueryOptions } from "@/entities/shot/api";
import { POSTER_MAX_BYTES, posterFrame } from "@/entities/shot/poster";
import {
  PROJECT_ASPECT_RATIO_OPTIONS,
  PROJECT_CREATE_DEFAULTS,
  PROJECT_FPS_OPTIONS,
  PROJECT_LANGUAGE_OPTIONS,
  PROJECT_STYLE_PRESET_OPTIONS,
} from "@/entities/project/options";
import { actionErrorMessage, authErrorMessage } from "@/lib/api/errors";
import { formatDateTime, formatRelativeTime } from "@/lib/i18n/formatters";
import { parseMediaAspect } from "@/lib/media/aspect";
import { useInView } from "@/lib/media/use-in-view";
import { useSessionStore } from "@/lib/stores/session-store";
import { compareNewestFirst } from "@/lib/time";

/** Workspace-level project list: find a project, open it, or create a new one. */
export function ProjectsPage() {
  const { t } = useTranslation("projects");
  const activeAdminToken = useSessionStore((state) => state.adminToken);
  const projectsQuery = useProjects();
  const createMutation = useCreateProject();

  const [created, setCreated] = useState<{ projectId: string; name: string } | null>(null);
  const [showNewForm, setShowNewForm] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newAspectRatio, setNewAspectRatio] = useState<string>(
    PROJECT_CREATE_DEFAULTS.aspect_ratio,
  );
  const [newFps, setNewFps] = useState<number>(PROJECT_CREATE_DEFAULTS.fps);
  const [newStylePreset, setNewStylePreset] = useState<string>(
    PROJECT_CREATE_DEFAULTS.style_preset,
  );
  const [newLanguage, setNewLanguage] = useState<string>(PROJECT_CREATE_DEFAULTS.language);

  // Most recently changed first, so the project in progress is at the top.
  const projects = [...(projectsQuery.data ?? [])].sort((a, b) =>
    compareNewestFirst(a.last_activity_at, b.last_activity_at),
  );

  return (
    <div data-testid="projects-page" className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3 px-1 pt-2">
        <div className="min-w-0">
          <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{t("title")}</h1>
          <p className="mt-1 max-w-prose text-sm text-muted-foreground">{t("description")}</p>
        </div>
        <Button
          type="button"
          className="rounded-full"
          onClick={() => {
            createMutation.reset();
            setShowNewForm(true);
          }}
        >
          <Plus aria-hidden="true" />
          {t("newProject")}
        </Button>
      </div>

      {created && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-success/30 bg-success/10 px-4 py-3 text-xs text-foreground"
        >
          <span>{t("createdNotice", { name: created.name, projectId: created.projectId })}</span>
          <Link
            to="/projects/$projectId/$module"
            params={{ projectId: created.projectId, module: "script-studio" }}
            className="font-semibold text-primary underline underline-offset-4"
          >
            {t("startWithScript")}
          </Link>
        </div>
      )}

      {/* While a create request is in flight the dialog stays open: closing and reopening it
          would reset the mutation, drop its success handling and allow a duplicate project. */}
      <Dialog
        open={showNewForm}
        onOpenChange={(open) => {
          if (!createMutation.isPending) setShowNewForm(open);
        }}
      >
        <DialogContent className="sm:max-w-xl" closeLabel={t("form.cancel")}>
          <DialogHeader>
            <DialogTitle>{t("form.title")}</DialogTitle>
            <DialogDescription className="break-all text-xs">{t("form.hint")}</DialogDescription>
          </DialogHeader>
          <form
            aria-label={t("form.title")}
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (!newName.trim() || createMutation.isPending) return;
              createMutation.mutate(
                {
                  name: newName.trim(),
                  description: newDescription.trim(),
                  aspect_ratio: newAspectRatio,
                  fps: newFps,
                  language: newLanguage,
                  style_preset: newStylePreset,
                  output_profile: PROJECT_CREATE_DEFAULTS.output_profile,
                },
                {
                  onSuccess: (created) => {
                    setNewName("");
                    setNewDescription("");
                    setShowNewForm(false);
                    setCreated({ projectId: created.id, name: created.name });
                  },
                },
              );
            }}
          >
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="space-y-1 text-xs font-medium sm:col-span-2">
                <span>{t("form.name")}</span>
                <input
                  required
                  value={newName}
                  onChange={(event) => setNewName(event.target.value)}
                  placeholder={t("form.namePlaceholder")}
                  className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </label>
              <label className="space-y-1 text-xs font-medium">
                <span>{t("form.stylePreset")}</span>
                <select
                  value={newStylePreset}
                  onChange={(event) => setNewStylePreset(event.target.value)}
                  className="h-9 w-full rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {PROJECT_STYLE_PRESET_OPTIONS.map((preset) => (
                    <option key={preset} value={preset}>
                      {preset}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-xs font-medium sm:col-span-3">
                <span>{t("form.description")}</span>
                <input
                  value={newDescription}
                  onChange={(event) => setNewDescription(event.target.value)}
                  placeholder={t("form.descriptionPlaceholder")}
                  className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </label>
              <label className="space-y-1 text-xs font-medium">
                <span>{t("form.aspectRatio")}</span>
                <select
                  value={newAspectRatio}
                  onChange={(event) => setNewAspectRatio(event.target.value)}
                  className="h-9 w-full rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {PROJECT_ASPECT_RATIO_OPTIONS.map((ratio) => (
                    <option key={ratio} value={ratio}>
                      {ratio}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-xs font-medium">
                <span>{t("form.frameRate")}</span>
                <select
                  value={newFps}
                  onChange={(event) => setNewFps(Number(event.target.value))}
                  className="h-9 w-full rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {PROJECT_FPS_OPTIONS.map((value) => (
                    <option key={value} value={value}>
                      {t("form.fpsUnit", { value })}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-xs font-medium">
                <span>{t("form.language")}</span>
                <select
                  value={newLanguage}
                  onChange={(event) => setNewLanguage(event.target.value)}
                  className="h-9 w-full rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {PROJECT_LANGUAGE_OPTIONS.map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </label>
              <div className="space-y-1 text-xs font-medium sm:col-span-3">
                <span>{t("form.outputProfile")}</span>
                <p className="text-xs font-normal text-muted-foreground">
                  <span className="font-mono text-foreground">
                    {PROJECT_CREATE_DEFAULTS.output_profile}
                  </span>{" "}
                  — {t("form.outputProfileHint")}
                </p>
              </div>
            </div>

            {createMutation.isError && (
              <p role="alert" className="text-xs text-destructive">
                {actionErrorMessage(
                  createMutation.error,
                  activeAdminToken,
                  t("actions.createProject"),
                )}
              </p>
            )}

            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={createMutation.isPending}
                onClick={() => setShowNewForm(false)}
              >
                {t("form.cancel")}
              </Button>
              <Button
                type="submit"
                size="sm"
                disabled={!newName.trim() || createMutation.isPending}
              >
                {createMutation.isPending ? t("form.submitting") : t("form.submit")}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <section
        aria-label={t("allProjects.title", { count: projects.length })}
        className="glass space-y-3 rounded-3xl p-4"
      >
        <h2 className="px-1 text-lg font-semibold tracking-tight">
          {t("allProjects.title", { count: projects.length })}
        </h2>
        <QueryState
          isLoading={projectsQuery.isPending}
          isError={projectsQuery.isError}
          isEmpty={projects.length === 0}
          hasData={projects.length > 0}
          loadingMessage={t("allProjects.loading")}
          errorMessage={authErrorMessage(
            projectsQuery.error,
            activeAdminToken,
            t("resources.projects"),
          )}
          emptyTitle={t("allProjects.emptyTitle")}
          emptyDescription={t("allProjects.emptyDescription")}
          onRetry={() => void projectsQuery.refetch()}
        >
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
            {projects.map((item) => (
              <li
                key={item.id}
                className="flex min-w-0 flex-col overflow-hidden rounded-2xl border border-border bg-[var(--glass-strong)]"
              >
                <ProjectPoster projectId={item.id} aspectRatio={item.aspect_ratio} />
                <div className="flex flex-1 flex-col gap-3 p-4">
                  <div className="min-w-0 space-y-1">
                    <p className="truncate text-base font-semibold">{item.name}</p>
                    <p className="font-mono text-xs text-muted-foreground">
                      {item.aspect_ratio} · {item.fps} fps · {item.style_preset}
                    </p>
                    {item.description && (
                      <p className="line-clamp-2 text-xs text-muted-foreground">
                        {item.description}
                      </p>
                    )}
                    <p className="text-xs text-muted-foreground">
                      <time
                        dateTime={item.last_activity_at}
                        title={formatDateTime(item.last_activity_at)}
                      >
                        {t("allProjects.updated", {
                          time: formatRelativeTime(item.last_activity_at),
                        })}
                      </time>
                    </p>
                  </div>
                  <div className="mt-auto flex flex-wrap items-center gap-2">
                    <Link
                      to="/projects/$projectId/$module"
                      params={{ projectId: item.id, module: "shot-board" }}
                      aria-label={t("allProjects.openAria", { name: item.name })}
                      className="inline-flex h-8 items-center gap-1.5 rounded-full bg-primary px-3.5 text-xs font-semibold text-primary-foreground transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    >
                      {t("allProjects.open")}
                      <ArrowRight className="size-3.5" aria-hidden="true" />
                    </Link>
                    <Link
                      to="/projects/$projectId/$module"
                      params={{ projectId: item.id, module: "settings" }}
                      aria-label={t("allProjects.settingsAria", { name: item.name })}
                      className="inline-flex h-8 items-center rounded-full border border-border px-3.5 text-xs font-medium hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    >
                      {t("allProjects.settings")}
                    </Link>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </QueryState>
      </section>
    </div>
  );
}

/**
 * The project's poster frame, as on the overview: its first take's frame, or its first drawn
 * first frame. Shots are read only once the card nears the viewport, so a long list does not
 * load every project. Without a frame, the output frame is drawn to the project's aspect ratio.
 */
function ProjectPoster({ projectId, aspectRatio }: { projectId: string; aspectRatio: string }) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const inView = useInView(element);
  const shots = useQuery({
    ...projectShotsQueryOptions(sessionVersion, projectId),
    enabled: inView,
  });
  const poster = shots.data ? posterFrame(shots.data) : null;
  return (
    <div
      ref={setElement}
      className="relative grid h-40 place-items-center overflow-hidden bg-[var(--media-well)]"
    >
      {poster ? (
        <TakeMedia assetId={poster} label="" maxBytes={POSTER_MAX_BYTES} variant="cover" />
      ) : (
        <AspectFrame ratio={parseMediaAspect(aspectRatio).ratio} />
      )}
    </div>
  );
}

/** The project's output frame drawn to its aspect ratio, when it has no frame yet. */
function AspectFrame({ ratio }: { ratio: string }) {
  return (
    <span
      aria-hidden="true"
      className="block max-h-24 max-w-[60%] rounded-md border border-white/30 bg-white/5"
      style={{ aspectRatio: ratio, height: "6rem" }}
    />
  );
}

export default ProjectsPage;
