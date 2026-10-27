import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: unknown }) => <a href="/">{children as string}</a>,
}));

import { RetryFailedDialog } from "@/features/shot-board/components/retry-failed-dialog";
import { makeConnection, makeShot } from "@/features/shot-board/test-fixtures";
import { ApiError } from "@/lib/api/client";

afterEach(cleanup);

const shots = [
  makeShot({ id: "shot-1", sequence_index: 1, title: "Hero enters", generation_state: "failed" }),
  makeShot({ id: "shot-2", sequence_index: 2, title: "Chase", generation_state: "failed" }),
  makeShot({ id: "shot-3", sequence_index: 3, title: "Rooftop" }),
];
const failed = shots.slice(0, 2);

function renderDialog(overrides: Partial<Parameters<typeof RetryFailedDialog>[0]> = {}) {
  const onConfirm = vi.fn();
  const onOpenChange = vi.fn();
  render(
    <RetryFailedDialog
      open
      onOpenChange={onOpenChange}
      projectId="project-1"
      shots={shots}
      failedShots={failed}
      connection={makeConnection({
        id: "conn-live",
        name: "Live gateway",
        provider_type: "muse2api",
      })}
      modelId="veo-3"
      taskType="video"
      isRetrying={false}
      result={null}
      error={null}
      onConfirm={onConfirm}
      {...overrides}
    />,
  );
  return { onConfirm, onOpenChange };
}

describe("RetryFailedDialog", () => {
  it("names the live provider, the connection, the actual model and the quota warning before anything is sent", async () => {
    const user = userEvent.setup();
    const { onConfirm } = renderDialog();

    const dialog = screen.getByRole("alertdialog", { name: "Thử lại 2 shot lỗi?" });
    expect(dialog).toHaveTextContent("Live gateway");
    expect(dialog).toHaveTextContent("Nhà cung cấp thật (muse2api)");
    expect(within(dialog).getByTestId("retry-failed-model")).toHaveTextContent(
      "Mô hình: veo-3 · áp dụng cho mọi shot thử lại, thay cho mô hình của lần sinh trước.",
    );
    expect(within(dialog).getByTestId("retry-failed-quota")).toHaveTextContent(
      "có thể tốn quota của nhà cung cấp",
    );
    expect(onConfirm).not.toHaveBeenCalled();
    // Focus starts on the safe choice.
    expect(within(dialog).getByRole("button", { name: "Hủy" })).toHaveFocus();

    await user.click(within(dialog).getByRole("button", { name: "Xác nhận và thử lại" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("labels a mock connection as costing nothing and blocks confirming without a connection", () => {
    renderDialog({ connection: makeConnection() });
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Mock studio");
    expect(screen.getByRole("alertdialog")).toHaveTextContent("không tốn chi phí nhà cung cấp");
    cleanup();

    renderDialog({ connection: undefined });
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Hãy chọn một kết nối");
    expect(screen.getByRole("button", { name: "Xác nhận và thử lại" })).toBeDisabled();
  });

  it("blocks confirming without a model or for a non-video output, and says why", () => {
    renderDialog({ modelId: "   " });
    expect(screen.getByRole("alertdialog")).toHaveTextContent(
      "Nhập model ID trong Cài đặt sinh media trước khi thử lại.",
    );
    expect(screen.queryByTestId("retry-failed-model")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Xác nhận và thử lại" })).toBeDisabled();
    cleanup();

    const { onConfirm } = renderDialog({ taskType: "image" });
    expect(screen.getByRole("alertdialog")).toHaveTextContent("chỉ xuất video");
    expect(screen.getByRole("button", { name: "Xác nhận và thử lại" })).toBeDisabled();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("disables confirming while the request is pending", () => {
    renderDialog({ isRetrying: true });
    expect(screen.getByRole("button", { name: "Đang thử lại…" })).toBeDisabled();
  });

  it("reports how many tasks the backend enqueued and what was not retried", async () => {
    const user = userEvent.setup();
    const { rerender } = (() => {
      const onConfirm = vi.fn();
      const view = render(
        <RetryFailedDialog
          open
          onOpenChange={() => undefined}
          projectId="project-1"
          shots={shots}
          failedShots={failed}
          connection={makeConnection()}
          modelId="muse-video-mock-v1"
          taskType="video"
          isRetrying={false}
          result={null}
          error={null}
          onConfirm={onConfirm}
        />,
      );
      return view;
    })();
    await user.click(screen.getByRole("button", { name: "Xác nhận và thử lại" }));
    rerender(
      <RetryFailedDialog
        open
        onOpenChange={() => undefined}
        projectId="project-1"
        shots={shots}
        // The shots refreshed: nothing is failed any more, but the outcome still talks about 2.
        failedShots={[]}
        connection={makeConnection()}
        modelId="muse-video-mock-v1"
        taskType="video"
        isRetrying={false}
        result={{ retried_count: 1, new_task_ids: ["task-1"] }}
        error={null}
        onConfirm={() => undefined}
      />,
    );
    const result = screen.getByTestId("retry-failed-result");
    expect(result).toHaveTextContent("Đã đưa 1 tác vụ thử lại vào hàng đợi.");
    expect(result).toHaveTextContent("1 shot lỗi không được thử lại.");
  });

  it("shows the shots a 422 refused, inline, and keeps the confirmation open", () => {
    renderDialog({
      error: new ApiError({
        status: 422,
        detail: {
          code: "retry_precondition_failed",
          shots: [{ shot_id: "shot-2", message: "Missing reference" }],
        },
      }),
    });
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Chưa có tác vụ nào được tạo");
    expect(alert).toHaveTextContent("Shot 2 · Chase: Missing reference");
    expect(screen.getByRole("button", { name: "Xác nhận và thử lại" })).toBeEnabled();
  });

  it("warns not to rerun everything after a partially applied retry", () => {
    renderDialog({
      error: new ApiError({
        status: 422,
        detail: {
          code: "retry_partially_applied",
          message: "Shot shot-2 could not be re-enqueued",
          new_task_ids: ["task-1"],
        },
      }),
    });
    expect(screen.getByRole("alert")).toHaveTextContent("Đã tạo 1 tác vụ trước khi dừng");
  });

  it("explains a rejected admin token", () => {
    renderDialog({ error: new ApiError({ status: 401, detail: "Unauthorized" }) });
    expect(screen.getByRole("alert")).toHaveTextContent("thử lại các shot lỗi");
  });
});
