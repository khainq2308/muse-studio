import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const blocker = vi.hoisted(() => ({
  status: "idle" as "idle" | "blocked",
  proceed: vi.fn(),
  reset: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({ useBlocker: () => blocker }));

import { useLeaveGuard } from "@/components/shared/use-leave-guard";

beforeEach(() => {
  blocker.status = "idle";
  blocker.proceed.mockClear();
  blocker.reset.mockClear();
});

describe("useLeaveGuard", () => {
  it("lets the pending navigation continue when the work gets saved while the dialog is open", () => {
    blocker.status = "blocked";
    const { result, rerender } = renderHook(({ dirty }) => useLeaveGuard({ dirty }), {
      initialProps: { dirty: true },
    });
    expect(result.current.blocked).toBe(true);
    expect(blocker.proceed).not.toHaveBeenCalled();

    // The save finished: nothing is left to lose, so the dialog must not linger.
    rerender({ dirty: false });
    expect(blocker.proceed).toHaveBeenCalledTimes(1);
  });

  it("does not proceed while the work is still dirty or nothing is blocked", () => {
    const { rerender } = renderHook(({ dirty }) => useLeaveGuard({ dirty }), {
      initialProps: { dirty: true },
    });
    rerender({ dirty: true });
    rerender({ dirty: false });
    expect(blocker.proceed).not.toHaveBeenCalled();
  });

  it("still stays and leaves on request", () => {
    blocker.status = "blocked";
    const { result } = renderHook(() => useLeaveGuard({ dirty: true }));
    result.current.stay();
    expect(blocker.reset).toHaveBeenCalledTimes(1);
    result.current.leave();
    expect(blocker.proceed).toHaveBeenCalledTimes(1);
  });
});
