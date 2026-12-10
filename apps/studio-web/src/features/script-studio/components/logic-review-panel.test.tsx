import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LogicReviewPanel } from "@/features/script-studio/components/logic-review-panel";
import { issuesForScriptWriter } from "@/features/script-studio/logic-review";
import i18n from "@/lib/i18n";
import type { LogicReview } from "@/features/script-studio/api";

afterEach(() => cleanup());

const CONNECTIONS = [{ id: "conn-1", name: "Gateway" }];
const LABELS = new Map([["shot-4", { code: "2.1", title: "Hana bước ra" }]]);

function renderPanel(review: LogicReview | undefined, onStart = vi.fn()) {
  render(
    <LogicReviewPanel
      review={review}
      connections={CONNECTIONS}
      shotLabels={LABELS}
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
    expect(list).toHaveTextContent("Shot 2.1 · Hana bước ra");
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
  it("copies the issues as a message for the script writer, with script shot codes", () => {
    const text = issuesForScriptWriter(
      [
        {
          shot_id: "shot-4",
          shot_number: 4,
          category: "set",
          severity: "blocker",
          problem: "Bối cảnh không có cửa nào.",
          fix: "Thêm 'staff door on the RIGHT' vào SET.",
        },
      ],
      LABELS,
      i18n.getFixedT("vi", "script-studio") as never,
    );
    const [intro, line] = text.split("\n");
    expect(intro).toContain("Hãy sửa đúng các lỗi này");
    expect(line).toBe(
      "- SHOT 2.1 (Bối cảnh): Bối cảnh không có cửa nào. Gợi ý sửa: Thêm 'staff door on the RIGHT' vào SET.",
    );
  });
});
