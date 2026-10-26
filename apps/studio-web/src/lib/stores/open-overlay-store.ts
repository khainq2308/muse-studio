import { useEffect, useId } from "react";
import { create } from "zustand";

interface OpenOverlayState {
  /** IDs of the inline overlays and forms that are currently open. In memory only. */
  open: Record<string, true>;
  add: (id: string) => void;
  remove: (id: string) => void;
}

/**
 * A page-level "something is open" signal. Inline confirmations, forms and review panels
 * register here while they are mounted so a global shortcut (Escape closes the workspace) can
 * stay out of their way without every page threading one boolean prop per overlay.
 */
export const useOpenOverlayStore = create<OpenOverlayState>((set) => ({
  open: {},
  add: (id) => set((state) => (state.open[id] ? state : { open: { ...state.open, [id]: true } })),
  remove: (id) =>
    set((state) => {
      if (!state.open[id]) return state;
      const next = { ...state.open };
      delete next[id];
      return { open: next };
    }),
}));

/** True while at least one registered overlay is open. */
export function useHasOpenOverlay(): boolean {
  return useOpenOverlayStore((state) => Object.keys(state.open).length > 0);
}

/** Registers the calling component as an open overlay while `active` is true. */
export function useRegisterOpenOverlay(active = true): void {
  const id = useId();
  useEffect(() => {
    if (!active) return;
    useOpenOverlayStore.getState().add(id);
    return () => useOpenOverlayStore.getState().remove(id);
  }, [active, id]);
}
