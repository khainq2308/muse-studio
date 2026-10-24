import { Link } from "@tanstack/react-router";
import { Check, ChevronsUpDown, FolderOpen } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ProjectModule } from "@/app/project-modules";
import { WORKSPACE_DESTINATIONS } from "@/app/shell/module-labels";
import { projectInitials } from "@/app/shell/project-initials";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useProjects } from "@/entities/project/api";

/**
 * The open project and a menu to jump to another one (staying on the same module, as the
 * project is a context rather than a destination) or back to the workspace pages.
 */
export function ProjectSwitcher({
  projectId,
  module,
}: {
  projectId: string;
  module: ProjectModule | null;
}) {
  const { t } = useTranslation();
  const projectsQuery = useProjects();
  const projects = projectsQuery.data ?? [];
  const active = projects.find((project) => project.id === projectId);
  const name = active?.name || projectId;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t("shell.switchProject", { project: name })}
        data-testid="project-switcher"
        className="flex min-w-0 items-center gap-2.5 rounded-xl border border-border py-1 pr-2 pl-1 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <span
          aria-hidden="true"
          className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-secondary font-mono text-xs font-semibold text-foreground"
        >
          {projectInitials(name)}
        </span>
        <span className="min-w-0">
          <span className="block max-w-24 truncate text-sm leading-tight font-semibold sm:max-w-40">
            {name}
          </span>
          {active && (
            <span className="hidden truncate font-mono text-xs leading-tight text-muted-foreground sm:block">
              {active.aspect_ratio} · {active.fps} fps
            </span>
          )}
        </span>
        <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72">
        <DropdownMenuLabel>{t("shell.projects")}</DropdownMenuLabel>
        <DropdownMenuGroup>
          {projects.map((project) => (
            <DropdownMenuItem key={project.id} asChild>
              <Link
                to="/projects/$projectId/$module"
                params={{ projectId: project.id, module: module ?? "shot-board" }}
              >
                <span
                  aria-hidden="true"
                  className="flex size-6 shrink-0 items-center justify-center rounded-md bg-secondary font-mono text-xs"
                >
                  {projectInitials(project.name || project.id)}
                </span>
                <span className="min-w-0 flex-1 truncate">{project.name || project.id}</span>
                {project.id === projectId && <Check aria-hidden="true" />}
              </Link>
            </DropdownMenuItem>
          ))}
          <DropdownMenuItem asChild>
            <Link to="/projects">
              <FolderOpen aria-hidden="true" />
              {t("shell.allProjects")}
            </Link>
          </DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>{t("nav.workspace")}</DropdownMenuLabel>
        {WORKSPACE_DESTINATIONS.filter(({ to }) => to !== "/projects").map(
          ({ to, translationKey }) => (
            <DropdownMenuItem key={to} asChild>
              <Link to={to}>{t(translationKey)}</Link>
            </DropdownMenuItem>
          ),
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
