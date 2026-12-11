/**
 * Modules inside one project, in production order. Workspace-wide tools (projects list,
 * connections, system maintenance) are top-level routes, not project modules.
 */
export const PROJECT_MODULES = [
  "script-studio",
  "character-dna",
  "set-design",
  "shot-board",
  "queue-monitor",
  "timeline-editor",
  "deliver",
  "workflow-canvas",
  "settings",
] as const;

export type ProjectModule = (typeof PROJECT_MODULES)[number];

export function isProjectModule(module: string): module is ProjectModule {
  return (PROJECT_MODULES as readonly string[]).includes(module);
}

/**
 * The production stages in the project bar, in order. The generation queue is reached from its
 * status pill and drawer rather than as a stage; workflow and settings are tool links.
 */
export const PIPELINE_STAGES = [
  "script-studio",
  "character-dna",
  "set-design",
  "shot-board",
  "timeline-editor",
  "deliver",
] as const satisfies readonly ProjectModule[];

/**
 * Project module URLs from before the workspace/project split, mapped to their new home so
 * bookmarks keep working. `connections` became workspace-wide; project backups and the old
 * project/revision page now live under the project's settings.
 */
export type LegacyModuleTarget =
  { kind: "workspace"; to: "/connections" } | { kind: "project"; module: ProjectModule };

export const LEGACY_PROJECT_MODULES: Record<string, LegacyModuleTarget> = {
  connections: { kind: "workspace", to: "/connections" },
  projects: { kind: "project", module: "settings" },
  "system-ops": { kind: "project", module: "settings" },
};

export function legacyModuleTarget(module: string): LegacyModuleTarget | undefined {
  return Object.prototype.hasOwnProperty.call(LEGACY_PROJECT_MODULES, module)
    ? LEGACY_PROJECT_MODULES[module]
    : undefined;
}
