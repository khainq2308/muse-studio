import { cleanup, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const blocker = vi.hoisted(() => ({
  current: { status: "idle" } as { status: string; reset: () => void; proceed: () => void },
  options: undefined as undefined | Record<string, unknown>,
}));
vi.mock("@tanstack/react-router", () => ({
  useBlocker: (options: Record<string, unknown>) => {
    blocker.options = options;
    return blocker.current;
  },
}));

import { LeaveGuardDialog } from "@/components/shared/leave-guard-dialog";
import { useLeaveGuard } from "@/components/shared/use-leave-guard";

afterEach(() => {
  cleanup();
  blocker.current = { status: "idle", reset: vi.fn(), proceed: vi.fn() };
});

describe("LeaveGuardDialog", () => {
  it("is an alert dialog with Cancel focused; Cancel and Escape stay, the destructive button leaves", async () => {
    const user = userEvent.setup();
    const onStay = vi.fn();
    const onLeave = vi.fn();
    render(<LeaveGuardDialog open onStay={onStay} onLeave={onLeave} />);
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent("Bỏ các thay đổi chưa lưu?");
    expect(screen.getByRole("button", { name: "Hủy" })).toHaveFocus();

    await user.keyboard("{Escape}");
    expect(onStay).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Hủy" }));
    expect(onStay).toHaveBeenCalledTimes(2);
    expect(onLeave).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Bỏ thay đổi và rời đi" }));
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  it("renders nothing while closed and accepts custom copy", () => {
    const { rerender } = render(
      <LeaveGuardDialog open={false} onStay={vi.fn()} onLeave={vi.fn()} />,
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
    rerender(
      <LeaveGuardDialog
        open
        title="Custom title"
        description="Custom body"
        confirmLabel="Go"
        onStay={vi.fn()}
        onLeave={vi.fn()}
      />,
    );
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Custom title");
    expect(screen.getByRole("button", { name: "Go" })).toBeInTheDocument();
  });
});

describe("useLeaveGuard", () => {
  const next = (pathname: string) => ({ current: { pathname: "/a" }, next: { pathname } });

  it("blocks only a pathname change while dirty, and guards reload while dirty", () => {
    renderHook(() => useLeaveGuard({ dirty: true }));
    const shouldBlock = blocker.options!.shouldBlockFn as (args: unknown) => boolean;
    expect(shouldBlock(next("/b"))).toBe(true);
    expect(shouldBlock(next("/a"))).toBe(false);
    expect((blocker.options!.enableBeforeUnload as () => boolean)()).toBe(true);
    expect(blocker.options!.withResolver).toBe(true);
  });

  it("never blocks when clean", () => {
    renderHook(() => useLeaveGuard({ dirty: false }));
    const shouldBlock = blocker.options!.shouldBlockFn as (args: unknown) => boolean;
    expect(shouldBlock(next("/b"))).toBe(false);
    expect((blocker.options!.enableBeforeUnload as () => boolean)()).toBe(false);
  });

  it("maps the blocker to blocked/stay/leave", () => {
    const reset = vi.fn();
    const proceed = vi.fn();
    blocker.current = { status: "blocked", reset, proceed };
    const { result } = renderHook(() => useLeaveGuard({ dirty: true }));
    expect(result.current.blocked).toBe(true);
    result.current.stay();
    result.current.leave();
    expect(reset).toHaveBeenCalledTimes(1);
    expect(proceed).toHaveBeenCalledTimes(1);
  });

  it("does not call the resolver when nothing is blocked", () => {
    const reset = vi.fn();
    const proceed = vi.fn();
    blocker.current = { status: "idle", reset, proceed };
    const { result } = renderHook(() => useLeaveGuard({ dirty: true }));
    expect(result.current.blocked).toBe(false);
    result.current.stay();
    result.current.leave();
    expect(reset).not.toHaveBeenCalled();
    expect(proceed).not.toHaveBeenCalled();
  });
});
