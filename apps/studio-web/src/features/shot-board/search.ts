/** Tabs of the shot inspector. Takes are always on the stage, under the viewer. */
export const SHOT_BOARD_TABS = ["prompt", "details", "continuity"] as const;
export type ShotBoardTab = (typeof SHOT_BOARD_TABS)[number];

/** Default inspector tab: the compiled prompt the next take will be generated from. */
export const DEFAULT_SHOT_BOARD_TAB: ShotBoardTab = "prompt";

/** `focus`: one shot large with its takes; `board`: every shot as a storyboard grid. */
export const SHOT_BOARD_LAYOUTS = ["focus", "board"] as const;
export type ShotBoardLayout = (typeof SHOT_BOARD_LAYOUTS)[number];

/**
 * Shot stage navigation state kept in the URL (`?shot=<id>&tab=<tab>&layout=board`), so a
 * selected shot deep-links and survives a reload. Every key is optional: without `tab` the
 * prompt is shown; without `layout` the stage opens on the storyboard, unless a `shot` is named,
 * which opens that shot in the focus view (links to one shot keep working as before).
 */
export interface ShotBoardSearch {
  shot?: string;
  tab?: ShotBoardTab;
  layout?: ShotBoardLayout;
  /** `failed`: open the retry of failed shots once (from the queue drawer), then drop the key. */
  retry?: "failed";
}

/** The layout a URL opens: an explicit `layout`, else focus for a named shot, else the board. */
export function shotBoardLayout(search: ShotBoardSearch): ShotBoardLayout {
  return search.layout ?? (search.shot ? "focus" : "board");
}

export function isShotBoardTab(value: unknown): value is ShotBoardTab {
  return typeof value === "string" && (SHOT_BOARD_TABS as readonly string[]).includes(value);
}

/**
 * Route `validateSearch`: keeps only well-formed values. Every key is always returned
 * (possibly `undefined`) because the router merges the validated result over the raw search;
 * an omitted key would let a malformed raw value through. Links from before the redesign
 * (`?tab=takes`) fall back to the default tab.
 */
export function validateShotBoardSearch(search: Record<string, unknown>): ShotBoardSearch {
  // The router's default parser JSON-decodes values, so a numeric-looking ID arrives as a number.
  const shot = typeof search.shot === "number" ? String(search.shot) : search.shot;
  return {
    shot: typeof shot === "string" && shot.trim() ? shot : undefined,
    tab: isShotBoardTab(search.tab) ? search.tab : undefined,
    layout: search.layout === "board" || search.layout === "focus" ? search.layout : undefined,
    retry: search.retry === "failed" ? "failed" : undefined,
  };
}
