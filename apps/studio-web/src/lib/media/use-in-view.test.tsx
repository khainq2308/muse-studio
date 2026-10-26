import { act, cleanup, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useInView } from "@/lib/media/use-in-view";

type Callback = (
  entries: Array<Pick<IntersectionObserverEntry, "target" | "isIntersecting">>,
) => void;

const observers: Array<{ margin: string; callback: Callback; targets: Set<Element> }> = [];

class FakeIntersectionObserver {
  private readonly record: { margin: string; callback: Callback; targets: Set<Element> };
  constructor(callback: Callback, options?: IntersectionObserverInit) {
    this.record = { margin: options?.rootMargin ?? "", callback, targets: new Set() };
    observers.push(this.record);
  }
  observe(element: Element) {
    this.record.targets.add(element);
  }
  unobserve(element: Element) {
    this.record.targets.delete(element);
  }
  disconnect() {
    this.record.targets.clear();
  }
}

function emit(margin: string, isIntersecting: boolean) {
  const record = observers.find((candidate) => candidate.margin === margin)!;
  act(() => {
    record.callback([...record.targets].map((target) => ({ target, isIntersecting })));
  });
}

function Probe({ once }: { once: boolean }) {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const inView = useInView(element, "50px", { once });
  return (
    <div ref={setElement} data-testid="probe">
      {String(inView)}
    </div>
  );
}

beforeEach(() => {
  observers.length = 0;
  vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("useInView", () => {
  it("stays true after the element was seen when once is set", () => {
    render(<Probe once />);
    expect(screen.getByTestId("probe")).toHaveTextContent("false");
    emit("50px", true);
    expect(screen.getByTestId("probe")).toHaveTextContent("true");
    emit("50px", false);
    expect(screen.getByTestId("probe")).toHaveTextContent("true");
  });

  it("turns false again when the element leaves and once is off", () => {
    render(<Probe once={false} />);
    emit("50px", true);
    expect(screen.getByTestId("probe")).toHaveTextContent("true");
    emit("50px", false);
    expect(screen.getByTestId("probe")).toHaveTextContent("false");
  });

  it("shares one observer per root margin and disconnects when the last element goes", () => {
    const { unmount } = render(
      <>
        <Probe once={false} />
        <Probe once={false} />
      </>,
    );
    expect(observers).toHaveLength(1);
    expect(observers[0]!.targets.size).toBe(2);
    unmount();
    expect(observers[0]!.targets.size).toBe(0);
  });

  it("reports visible at once without IntersectionObserver", () => {
    vi.unstubAllGlobals();
    vi.stubGlobal("IntersectionObserver", undefined);
    render(<Probe once />);
    expect(screen.getByTestId("probe")).toHaveTextContent("true");
  });
});
