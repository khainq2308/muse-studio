import { useEffect, useRef } from "react";
import { isEditableTarget, isImeComposing, isInsideOverlay, isMediaTarget } from "@/lib/keyboard";
import { useOpenOverlayStore } from "@/lib/stores/open-overlay-store";

interface UseEscapeToCloseWorkspaceOptions {
  /** Only the focus layout listens; the storyboard has nothing to close. */
  enabled: boolean;
  /** Page state that must not be abandoned: an open editor, a dirty composer, a dialog. */
  blocked?: boolean;
  onClose: () => void;
}

/**
 * Escape closes the shot workspace back to the storyboard, but only when nothing else could be
 * the intended target: not while typing, composing with an IME, inside a dialog, menu, listbox or
 * media controls, and not while any inline overlay or form is open or any edit is unsaved.
 */
export function useEscapeToCloseWorkspace({
  enabled,
  blocked = false,
  onClose,
}: UseEscapeToCloseWorkspaceOptions): void {
  const latest = useRef({ blocked, onClose });
  latest.current = { blocked, onClose };

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (isImeComposing(event)) return;
      const target = event.target;
      if (isEditableTarget(target) || isInsideOverlay(target) || isMediaTarget(target)) return;
      if (latest.current.blocked) return;
      if (Object.keys(useOpenOverlayStore.getState().open).length > 0) return;
      // A modal that is open elsewhere in the document owns Escape even if focus drifted out.
      if (document.querySelector("[role=dialog], [role=alertdialog]")) return;
      event.preventDefault();
      latest.current.onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled]);
}
