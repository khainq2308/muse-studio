import { useBlocker } from "@tanstack/react-router";
import { useEffect } from "react";

export interface LeaveGuard {
  /** A navigation is waiting for the user's decision. */
  blocked: boolean;
  /** Cancel the navigation and stay on the page. */
  stay: () => void;
  /** Discard the unsaved work and continue the navigation. */
  leave: () => void;
}

/**
 * Blocks leaving the page (another route, another project, a reload or tab close) while `dirty`
 * work would be lost. In-app navigations that only change the search string stay on the same
 * pathname and are not blocked; the page asks for those itself. Render a `LeaveGuardDialog`
 * from the returned state.
 */
export function useLeaveGuard({
  dirty,
  unloadDirty = false,
}: {
  dirty: boolean;
  /**
   * Work that only a reload or tab close would lose (for example a draft the page keeps in
   * memory across in-app navigation). It arms the browser's beforeunload prompt but never
   * blocks in-app navigation.
   */
  unloadDirty?: boolean;
}): LeaveGuard {
  const blocker = useBlocker({
    shouldBlockFn: ({ current, next }) => {
      if (!dirty) return false;
      return next.pathname !== current.pathname;
    },
    enableBeforeUnload: () => dirty || unloadDirty,
    withResolver: true,
  });
  // Saving while the dialog is open leaves nothing to lose: let the pending navigation continue
  // instead of leaving a stale "discard changes?" dialog on screen.
  const blockedStatus = blocker.status === "blocked";
  const { proceed } = blocker;
  useEffect(() => {
    if (!dirty && blockedStatus) proceed?.();
  }, [dirty, blockedStatus, proceed]);
  return {
    blocked: blocker.status === "blocked",
    stay: () => {
      if (blocker.status === "blocked") blocker.reset();
    },
    leave: () => {
      if (blocker.status === "blocked") blocker.proceed();
    },
  };
}
