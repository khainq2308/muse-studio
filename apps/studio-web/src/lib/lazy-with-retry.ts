import { lazy, type ComponentType, type LazyExoticComponent } from "react";
import { useOpenOverlayStore } from "@/lib/stores/open-overlay-store";

/** Messages browsers and bundlers use when a code-split chunk cannot be loaded. */
const CHUNK_ERROR_PATTERN =
  /failed to fetch dynamically imported module|importing a module script failed|error loading dynamically imported module|loading (?:css )?chunk [\w-]+ failed|unable to preload css/i;

/** True for a failed dynamic import: a stale deploy, a dropped connection or a blocked chunk. */
export function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === "ChunkLoadError" || CHUNK_ERROR_PATTERN.test(error.message);
}

export interface LoadWithRetryOptions {
  /** Reloads the page; the default is `window.location.reload()`. */
  reload?: () => void;
  /**
   * Whether this page load already is a reload. The auto-reload happens once per page load so a
   * chunk that stays unreachable ends in the error page instead of a reload loop. The default
   * reads the Navigation Timing entry, so no storage is needed for the guard.
   */
  alreadyReloaded?: () => boolean;
  /**
   * Whether in-memory work (an open form or dialog) would be lost by a reload. The default is
   * "any registered inline overlay is open".
   */
  hasUnsavedWork?: () => boolean;
}

let reloadRequested = false;

function navigationWasReload(): boolean {
  if (typeof performance === "undefined" || !performance.getEntriesByType) return true;
  const entry = performance.getEntriesByType("navigation")[0] as
    PerformanceNavigationTiming | undefined;
  return entry?.type === "reload";
}

function isOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

function overlayIsOpen(): boolean {
  return Object.keys(useOpenOverlayStore.getState().open).length > 0;
}

/** Test hook: forget that this page already asked for a reload. */
export function resetLazyReloadGuard(): void {
  reloadRequested = false;
}

/**
 * Runs a dynamic import. A chunk-load failure is retried once; if it fails again the page is
 * reloaded once (a new deploy usually replaced the chunk's hashed file name) and the promise
 * stays pending while the reload happens. Anything else, or a second failure after a reload,
 * is thrown to the route error boundary. The reload is skipped while offline (the browser would
 * replace the app with its own error page and drop in-memory state) and while unsaved work is
 * open; the error boundary's "Reload page" action stays available for the user to decide.
 */
export async function loadWithRetry<T>(
  factory: () => Promise<T>,
  options: LoadWithRetryOptions = {},
): Promise<T> {
  try {
    return await factory();
  } catch (firstError) {
    if (!isChunkLoadError(firstError)) throw firstError;
    try {
      return await factory();
    } catch (secondError) {
      if (!isChunkLoadError(secondError)) throw secondError;
      const alreadyReloaded = options.alreadyReloaded ?? navigationWasReload;
      const unsaved = options.hasUnsavedWork ?? overlayIsOpen;
      if (reloadRequested || isOffline() || unsaved() || alreadyReloaded()) throw secondError;
      reloadRequested = true;
      (options.reload ?? (() => window.location.reload()))();
      return new Promise<T>(() => undefined);
    }
  }
}

/** `React.lazy` whose import survives a stale-deploy chunk failure. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- same bound as React.lazy
export function lazyWithRetry<T extends ComponentType<any>>(
  factory: () => Promise<{ default: T }>,
): LazyExoticComponent<T> {
  return lazy(() => loadWithRetry(factory));
}
