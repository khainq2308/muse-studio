import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TakeCompare } from "@/features/shot-board/components/take-compare";
import { makeComparison, makeTake } from "@/features/shot-board/test-fixtures";

afterEach(() => cleanup());

const takeA = makeTake({
  id: "take-a",
  take_number: 1,
  asset_id: "",
  first_frame_asset_id: null,
  last_frame_asset_id: null,
  seam_verdict: "match",
  seam_similarity: 0.97,
  clip_check: { state: "done", verdict: "pass", samples: [], issues: [] },
});
const takeB = makeTake({
  id: "take-b",
  take_number: 2,
  asset_id: "",
  first_frame_asset_id: null,
  last_frame_asset_id: null,
  seam_verdict: "drift",
  seam_similarity: 0.41,
  continuity_flagged: true,
  clip_check: {
    state: "done",
    verdict: "review",
    samples: [{ time: 2.4, verdict: "review", issues: ["phone in the left hand"] }],
    issues: ["phone in the left hand"],
  },
});

function renderCompare(onSelect = vi.fn()) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TakeCompare
        comparison={makeComparison(takeA, takeB)}
        selectingTakeId={null}
        canSelect
        onSelect={onSelect}
        onSwap={vi.fn()}
        onClose={vi.fn()}
        takes={
          new Map([
            ["take-a", takeA],
            ["take-b", takeB],
          ])
        }
      />
    </QueryClientProvider>,
  );
  return onSelect;
}

describe("TakeCompare", () => {
  it("lists each take's checks with the times of the issues", () => {
    renderCompare();

    const [a, b] = screen.getAllByTestId("compare-checklist");
    expect(a).toHaveTextContent("Đạt 3/3");
    expect(a).toHaveTextContent("Khớp khung đầu");
    expect(a).toHaveTextContent("Nhân vật giữ đúng");
    expect(b).toHaveTextContent("Đạt 0/3");
    expect(b).toHaveTextContent("Không bắt đầu từ khung đầu");
    expect(within(b).getByText("Ở 2.4s: phone in the left hand")).toBeInTheDocument();
  });

  it("says a check was never run instead of counting it", () => {
    const unchecked = makeTake({ ...takeA, seam_verdict: null, clip_check: null });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TakeCompare
          comparison={makeComparison(unchecked, takeB)}
          selectingTakeId={null}
          canSelect
          onSelect={vi.fn()}
          onSwap={vi.fn()}
          onClose={vi.fn()}
          takes={new Map([["take-a", unchecked]])}
        />
      </QueryClientProvider>,
    );
    const [a] = screen.getAllByTestId("compare-checklist");
    expect(a).toHaveTextContent("Chưa đo.");
    expect(a).toHaveTextContent("Chưa kiểm tra.");
    expect(a).toHaveTextContent("Đạt 1/1");
  });

  it("picks take A or B with keys 1 and 2", async () => {
    const user = userEvent.setup();
    const onSelect = renderCompare();
    // The heading takes focus when the comparison opens, so keys reach the compare view.
    await user.keyboard("2");
    expect(onSelect).toHaveBeenLastCalledWith("take-b");
    await user.keyboard("1");
    expect(onSelect).toHaveBeenLastCalledWith("take-a");
  });
});
