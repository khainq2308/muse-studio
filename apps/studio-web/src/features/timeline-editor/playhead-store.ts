import { useSyncExternalStore } from "react";

/**
 * The Edit stage's playhead position in timeline seconds. A tiny external store (UI-only state)
 * so that playback can move it every animation frame without re-rendering the whole page: only
 * the viewer, the timeline playhead and the timecode subscribe.
 */
export interface PlayheadStore {
  get: () => number;
  set: (seconds: number) => void;
  subscribe: (listener: () => void) => () => void;
}

export function createPlayheadStore(initialSeconds = 0): PlayheadStore {
  let current = initialSeconds;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set: (seconds) => {
      const next = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
      if (next === current) return;
      current = next;
      listeners.forEach((listener) => listener());
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export function usePlayhead(store: PlayheadStore): number {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
