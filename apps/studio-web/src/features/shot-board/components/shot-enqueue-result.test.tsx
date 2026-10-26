import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: unknown }) => <a href="/">{children as string}</a>,
}));

import { ShotEnqueueResult } from "@/features/shot-board/components/shot-generate-confirm";
import { makeEnqueuedTask, makeQueueTask } from "@/features/shot-board/test-fixtures";
import type { QueueTask } from "@/entities/task/state";

afterEach(cleanup);

function renderResult(
  task = makeEnqueuedTask({ id: "tsk_1", created_new: true }),
  liveTask?: QueueTask,
  onRetry?: () => void,
) {
  return render(
    <ShotEnqueueResult
      projectId="project-1"
      task={task}
      liveTask={liveTask}
      onDismiss={() => {}}
      onRetry={onRetry}
    />,
  );
}

describe("ShotEnqueueResult follows the live task state", () => {
  it("shows a localized state, never the raw enum, while the task is active", () => {
    renderResult(undefined, makeQueueTask({ id: "tsk_1", state: "running" }));
    const result = screen.getByTestId("shot-enqueue-result");
    expect(result).toHaveTextContent("Đã đưa tác vụ video vào hàng đợi: tsk_1");
    expect(result).toHaveTextContent("Đang chạy");
    expect(result).not.toHaveTextContent("running");
    expect(result).not.toHaveTextContent("queued");
  });

  it("falls back to the enqueue snapshot, localized, before the task list has it", () => {
    renderResult();
    const result = screen.getByTestId("shot-enqueue-result");
    expect(result).toHaveTextContent("Đang chờ");
    expect(result).not.toHaveTextContent("(trạng thái: queued)");
  });

  it("disappears once a newly created task succeeded (the take card shows the result)", () => {
    renderResult(undefined, makeQueueTask({ id: "tsk_1", state: "succeeded" }));
    expect(screen.queryByTestId("shot-enqueue-result")).toBeNull();
  });

  it("points to the latest-generation card when a new task failed instead of claiming it is queued", () => {
    renderResult(undefined, makeQueueTask({ id: "tsk_1", state: "failed" }));
    const result = screen.getByTestId("shot-enqueue-result");
    expect(result).toHaveTextContent("Thất bại");
    expect(result).toHaveTextContent("Lần sinh gần nhất");
    expect(result).not.toHaveTextContent("vào hàng đợi");
  });

  it("keeps the matched wording for a deduplicated task and follows its live state", () => {
    renderResult(
      makeEnqueuedTask({ id: "tsk_1", created_new: false, state: "queued" }),
      makeQueueTask({ id: "tsk_1", state: "succeeded" }),
    );
    const result = screen.getByTestId("shot-enqueue-result");
    expect(result).toHaveTextContent("trùng với tác vụ đã có: tsk_1");
    expect(result).toHaveTextContent("Thành công");
    expect(result).toHaveTextContent("Không có lượt sinh mới nào được bắt đầu.");
  });

  it("offers a new task only when the matched task ended badly", () => {
    const onRetry = vi.fn();
    renderResult(
      makeEnqueuedTask({ id: "tsk_1", created_new: false, state: "queued" }),
      makeQueueTask({ id: "tsk_1", state: "failed" }),
      onRetry,
    );
    expect(screen.getByRole("button", { name: "Bắt đầu tác vụ mới" })).toBeInTheDocument();
  });
});
