/**
 * Modules inside one project, in production order. Workspace-wide tools (projects list,
 * connections, system maintenance) are top-level routes, not project modules.
 */
export const PROJECT_MODULES = [
  "script-studio",
  "character-dna",
  "set-design",
  "props",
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
 * The production stages in the project bar, in order: script, assets, storyboard, edit & export.
 * A stage may hold several modules, shown as tabs inside it (assets: characters and sets; edit &
 * export: the timeline and the export page); its link opens the first one. The generation queue
 * is reached from its status pill and drawer rather than as a stage; workflow and settings are
 * tool links.
 */
export const PRODUCTION_STAGES = [
  { id: "script", modules: ["script-studio"] },
  { id: "assets", modules: ["character-dna", "set-design", "props"] },
  { id: "board", modules: ["shot-board"] },
  { id: "edit", modules: ["timeline-editor", "deliver"] },
] as const satisfies readonly { id: string; modules: readonly ProjectModule[] }[];

export type ProductionStage = (typeof PRODUCTION_STAGES)[number];
export type ProductionStageId = ProductionStage["id"];

/** The stage a module belongs to, or undefined for tools outside the production order. */
export function stageOfModule(module: ProjectModule | null): ProductionStage | undefined {
  if (!module) return undefined;
  return PRODUCTION_STAGES.find((stage) =>
    (stage.modules as readonly ProjectModule[]).includes(module),
  );
}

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

/** Height of a stage's tab row with its margin; full-height stages leave room for it. */
export const STAGE_TABS_HEIGHT = "3.5rem";

/** True when the module's stage holds several modules and shows them as tabs. */
export function hasStageTabs(module: ProjectModule): boolean {
  return (stageOfModule(module)?.modules.length ?? 0) > 1;
}
