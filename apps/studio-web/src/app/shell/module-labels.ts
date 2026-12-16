import type { ProjectModule } from "@/app/project-modules";

/** i18n keys of the navigation label of each project module. */
export const MODULE_TRANSLATION_KEYS = {
  "script-studio": "nav.modules.scriptStudio",
  "character-dna": "nav.modules.characterDna",
  "set-design": "nav.modules.setDesign",
  props: "nav.modules.props",
  "shot-board": "nav.modules.shotBoard",
  "queue-monitor": "nav.modules.queueMonitor",
  "timeline-editor": "nav.modules.timelineEditor",
  deliver: "nav.modules.deliver",
  "workflow-canvas": "nav.modules.workflowCanvas",
  settings: "nav.modules.settings",
} as const satisfies Record<ProjectModule, string>;

/** Workspace destinations, shared by the workspace navigation and the command palette. */
export const WORKSPACE_DESTINATIONS = [
  { to: "/", translationKey: "nav.overview" },
  { to: "/projects", translationKey: "nav.projects" },
  { to: "/connections", translationKey: "nav.connections" },
  { to: "/system", translationKey: "nav.system" },
] as const;
