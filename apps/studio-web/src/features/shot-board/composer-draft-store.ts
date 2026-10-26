import { create } from "zustand";

interface ComposerDraftState {
  /**
   * Unsaved composer text per project and shot. An entry exists only while the user has edited
   * the action; without one the composer follows the shot's saved action. In memory only, so a
   * draft survives switching shots and modules but not a reload.
   */
  drafts: Record<string, string>;
  setDraft: (projectId: string, shotId: string, text: string) => void;
  clearDraft: (projectId: string, shotId: string) => void;
  /**
   * Drops the project's drafts whose shot is not in `shotIds` (deleted or re-imported shots), so
   * a stale draft cannot keep arming the unload prompt. Other projects' drafts are kept.
   */
  pruneProjectDrafts: (projectId: string, shotIds: Iterable<string>) => void;
}

export function composerDraftKey(projectId: string, shotId: string): string {
  return `${projectId}:${shotId}`;
}

export const useComposerDraftStore = create<ComposerDraftState>((set) => ({
  drafts: {},
  setDraft: (projectId, shotId, text) =>
    set((state) => {
      const key = composerDraftKey(projectId, shotId);
      return state.drafts[key] === text ? state : { drafts: { ...state.drafts, [key]: text } };
    }),
  clearDraft: (projectId, shotId) =>
    set((state) => {
      const key = composerDraftKey(projectId, shotId);
      if (!(key in state.drafts)) return state;
      const drafts = { ...state.drafts };
      delete drafts[key];
      return { drafts };
    }),
  pruneProjectDrafts: (projectId, shotIds) =>
    set((state) => {
      const live = new Set(Array.from(shotIds, (id) => composerDraftKey(projectId, id)));
      const prefix = composerDraftKey(projectId, "");
      const stale = Object.keys(state.drafts).filter(
        (key) => key.startsWith(prefix) && !live.has(key),
      );
      if (stale.length === 0) return state;
      const drafts = { ...state.drafts };
      for (const key of stale) delete drafts[key];
      return { drafts };
    }),
}));

/** The composer's text: the user's draft if there is one, otherwise the saved action. */
export function composerText(draft: string | undefined, savedAction: string): string {
  return draft ?? savedAction;
}

/** True when an unsaved draft differs from the saved action (ignoring surrounding spaces). */
export function isComposerDraftDirty(draft: string | undefined, savedAction: string): boolean {
  return draft !== undefined && draft.trim() !== savedAction.trim();
}
