import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LogicReviewPanel } from "@/features/script-studio/components/logic-review-panel";
import type { LogicReview } from "@/features/script-studio/api";

afterEach(() => cleanup());

const CONNECTIONS = [{ id: "conn-1", name: "Gateway" }];
const TITLES = new Map([["shot-4", "Hana bước ra"]]);

function renderPanel(review: LogicReview | undefined, onStart = vi.fn()) {
  render(
    <LogicReviewPanel
      review={review}
      connections={CONNECTIONS}
      shotTitles={TITLES}
      isStarting={false}
      errorMessage={null}
      onStart={onStart}
    />,
  );
  return onStart;
}

describe("LogicReviewPanel", () => {
  it("starts a review on the connection", () => {
    const onStart = renderPanel({ state: "none", current: false, issues: [] });
    fireEvent.click(screen.getByRole("button", { name: /Rà logic/ }));
    expect(onStart).toHaveBeenCalledWith("conn-1");
  });

  it("lists each issue with its shot, category and suggested fix, and flags a stale review", () => {
    renderPanel({
      state: "done",
      current: false,
      shots: 6,
      issues: [
        {
          shot_id: "shot-4",
          shot_number: 4,
          category: "set",
          severity: "blocker",
          problem: "Bối cảnh không có cửa nào.",
          fix: "Thêm 'staff door on the RIGHT' vào SET.",
        },
      ],
    });
    expect(screen.getByTestId("logic-review-status")).toHaveTextContent("1 lỗi cần xem.");
    const list = screen.getByTestId("logic-review-issues");
    expect(list).toHaveTextContent("Shot #4 Hana bước ra");
    expect(list).toHaveTextContent("Bối cảnh");
    expect(list).toHaveTextContent("Bối cảnh không có cửa nào.");
    expect(list).toHaveTextContent("Gợi ý sửa: Thêm 'staff door on the RIGHT' vào SET.");
    expect(screen.getByTestId("logic-review-stale")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Rà lại/ })).toBeEnabled();
  });

  it("waits while a review runs", () => {
    renderPanel({ state: "running", current: false, issues: [] });
    expect(screen.getByTestId("logic-review-status")).toHaveTextContent("Đang rà kịch bản…");
    expect(screen.getByRole("button", { name: /Rà lại/ })).toBeDisabled();
  });
});
