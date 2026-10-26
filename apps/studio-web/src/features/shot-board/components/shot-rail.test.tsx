import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/features/shot-board/components/take-media", () => ({
  TakeMedia: ({ assetId }: { assetId: string | null }) => (
    <div data-testid="rail-media" data-asset-id={assetId ?? ""} />
  ),
}));

import { ShotRail } from "@/features/shot-board/components/shot-rail";
import { useComposerDraftStore } from "@/features/shot-board/composer-draft-store";
import { makeShot } from "@/features/shot-board/test-fixtures";

beforeEach(() => useComposerDraftStore.setState({ drafts: {} }));
afterEach(cleanup);

const shots = [
  makeShot({ id: "s1", sequence_index: 1, title: "One", scene_id: "scene-1" }),
  makeShot({
    id: "s2",
    sequence_index: 2,
    title: "Two",
    scene_id: "scene-1",
    generation_state: "blocked_reference",
  }),
  makeShot({ id: "s3", sequence_index: 3, title: "Three", scene_id: "scene-2" }),
];

function renderRail(selectedShotId: string | undefined, filter: "all" | "blocked" = "all") {
  const onSelect = vi.fn();
  render(
    <main>
      <ShotRail
        projectId="p1"
        shots={shots}
        selectedShotId={selectedShotId}
        filter={filter}
        onSelect={onSelect}
      />
      <textarea aria-label="workspace field" />
    </main>,
  );
  return { onSelect };
}

const card = (id: string) => screen.getByTestId(`shot-card-${id}`);

describe("ShotRail", () => {
  it("makes the open shot the only tab stop and marks it current", () => {
    renderRail("s2");
    expect(card("s2")).toHaveAttribute("tabindex", "0");
    expect(card("s2")).toHaveAttribute("aria-current", "true");
    expect(card("s1")).toHaveAttribute("tabindex", "-1");
    expect(card("s3")).toHaveAttribute("tabindex", "-1");
  });

  it("falls back to the first visible shot as tab stop when the open shot is filtered out", () => {
    renderRail("s1", "blocked");
    expect(screen.queryByTestId("shot-card-s1")).toBeNull();
    expect(card("s2")).toHaveAttribute("tabindex", "0");
  });

  it("moves focus with arrows, Home, End and paging without changing the selection", async () => {
    const user = userEvent.setup();
    const { onSelect } = renderRail("s1");
    card("s1").focus();

    await user.keyboard("{ArrowDown}");
    expect(card("s2")).toHaveFocus();
    await user.keyboard("{End}");
    expect(card("s3")).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(card("s2")).toHaveFocus();
    await user.keyboard("{Home}");
    expect(card("s1")).toHaveFocus();
    await user.keyboard("{PageDown}");
    expect(card("s3")).toHaveFocus();
    await user.keyboard("{PageUp}");
    expect(card("s1")).toHaveFocus();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("opens the focused shot with Enter", async () => {
    const user = userEvent.setup();
    const { onSelect } = renderRail("s1");
    card("s1").focus();
    await user.keyboard("{ArrowDown}{Enter}");
    expect(onSelect).toHaveBeenCalledWith("s2");
  });

  it("keeps the selection ring on a selected blocked shot and the red border", () => {
    renderRail("s2");
    const frame = card("s2").querySelector("span")!;
    expect(frame.className).toContain("shot-selected");
    expect(frame.className).toContain("border-destructive");
    expect(frame.className).not.toContain("border-primary");
    expect(card("s1").querySelector("span")!.className).not.toContain("shot-selected");
  });

  it("scrolls the open shot into view when it changes", () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const { rerender } = render(
      <ShotRail
        projectId="p1"
        shots={shots}
        selectedShotId="s1"
        filter="all"
        onSelect={() => undefined}
      />,
    );
    scroll.mockClear();
    rerender(
      <ShotRail
        projectId="p1"
        shots={shots}
        selectedShotId="s3"
        filter="all"
        onSelect={() => undefined}
      />,
    );
    expect(scroll).toHaveBeenCalledWith({ block: "nearest", behavior: "smooth" });
  });

  it("wraps shots in cv-auto items and offers a skip link that leaves the rail", () => {
    renderRail("s1");
    expect(card("s1").closest("li")!.className).toContain("cv-auto");
    fireEvent.click(screen.getByRole("button", { name: /Skip to workspace|Chuyển tới/ }));
    expect(screen.getByLabelText("workspace field")).toHaveFocus();
  });

  it("marks only shots with an unsaved draft of this project, with a text alternative", () => {
    renderRail("s1");
    expect(screen.queryByTestId("shot-draft-marker")).toBeNull();
    const { setDraft } = useComposerDraftStore.getState();
    act(() => {
      setDraft("p1", "s2", "A changed action");
      // Other project, and a draft equal to the saved action, are not unsaved changes.
      setDraft("p2", "s3", "Elsewhere");
      setDraft("p1", "s3", shots[2]!.action);
    });
    expect(screen.getAllByTestId("shot-draft-marker")).toHaveLength(1);
    expect(card("s2").querySelector('[data-testid="shot-draft-marker"]')).not.toBeNull();
    expect(card("s2")).toHaveTextContent("Nháp chưa lưu");
    expect(card("s1")).not.toHaveTextContent("Nháp chưa lưu");
    act(() => useComposerDraftStore.getState().clearDraft("p1", "s2"));
    expect(screen.queryByTestId("shot-draft-marker")).toBeNull();
  });

  it("keeps other items unmarked while another shot's draft is typed", () => {
    renderRail("s1");
    const before = card("s1");
    act(() => useComposerDraftStore.getState().setDraft("p1", "s2", "a"));
    act(() => useComposerDraftStore.getState().setDraft("p1", "s2", "ab"));
    expect(card("s1")).toBe(before);
    expect(screen.getAllByTestId("shot-draft-marker")).toHaveLength(1);
  });

  it("has a localized skip-to-workspace button", () => {
    renderRail("s1");
    expect(screen.getByRole("button", { name: "Chuyển tới vùng làm việc" })).toBeInTheDocument();
  });
});
