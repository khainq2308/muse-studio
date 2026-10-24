/**
 * Views of the Script stage, kept in the URL as `?view=`: the script page read back from the
 * applied shots, or the import desk. The Story Bible is always beside the script page.
 */
export const SCRIPT_STUDIO_VIEWS = ["script", "import"] as const;
export type ScriptStudioView = (typeof SCRIPT_STUDIO_VIEWS)[number];

/** Unknown values, including the retired `bible` view, fall back to the derived default. */
export function parseScriptStudioView(value: unknown): ScriptStudioView | undefined {
  return typeof value === "string" && (SCRIPT_STUDIO_VIEWS as readonly string[]).includes(value)
    ? (value as ScriptStudioView)
    : undefined;
}

/**
 * View shown when the URL names none: an empty project starts at the import desk; a project
 * that already has a Story Bible or shots opens on its script. A Story Bible that failed to load
 * also opens on the script, where its error and Retry are shown.
 */
export function defaultScriptStudioView(state: {
  hasEntries: boolean;
  hasShots: boolean;
  bibleFailed: boolean;
}): ScriptStudioView {
  return state.hasEntries || state.hasShots || state.bibleFailed ? "script" : "import";
}
