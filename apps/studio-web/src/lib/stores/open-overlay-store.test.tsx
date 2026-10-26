import { cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  useHasOpenOverlay,
  useOpenOverlayStore,
  useRegisterOpenOverlay,
} from "@/lib/stores/open-overlay-store";

afterEach(() => {
  cleanup();
  useOpenOverlayStore.setState({ open: {} });
});

function Overlay({ active }: { active?: boolean }) {
  useRegisterOpenOverlay(active);
  return null;
}

describe("open overlay store", () => {
  it("registers while mounted and unregisters on unmount", () => {
    const { result } = renderHook(() => useHasOpenOverlay());
    expect(result.current).toBe(false);
    const first = render(<Overlay />);
    const second = render(<Overlay />);
    expect(result.current).toBe(true);
    first.unmount();
    expect(result.current).toBe(true);
    second.unmount();
    expect(result.current).toBe(false);
  });

  it("only registers while active", () => {
    const { result } = renderHook(() => useHasOpenOverlay());
    const view = render(<Overlay active={false} />);
    expect(result.current).toBe(false);
    view.rerender(<Overlay active />);
    expect(result.current).toBe(true);
    view.rerender(<Overlay active={false} />);
    expect(result.current).toBe(false);
  });
});
