import { useParams } from "@tanstack/react-router";
import { isProjectModule, type ProjectModule } from "@/app/project-modules";

export interface ShellContext {
  /** Set inside `/projects/$projectId/...`; workspace pages have no active project. */
  projectId: string | null;
  module: ProjectModule | null;
}

/** Where the shell is: which project and module the URL points at, if any. */
export function useShellContext(): ShellContext {
  const params = useParams({ strict: false });
  const projectId = typeof params.projectId === "string" ? params.projectId : null;
  const module =
    typeof params.module === "string" && isProjectModule(params.module) ? params.module : null;
  return { projectId, module };
}
