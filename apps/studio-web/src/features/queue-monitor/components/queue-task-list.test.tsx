import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueueTaskList } from "@/features/queue-monitor/components/queue-task-list";
import type { ProjectShot } from "@/entities/shot/api";
import type { QueuePendingInput, QueueTask, QueueTaskState } from "@/features/queue-monitor/state";

function makeTask(state: QueueTaskState, overrides: Partial<QueueTask> = {}): QueueTask {
  return {
    account_used: null,
    attempt_count: 1,
    connection_id: "connection-1",
    error_category: null,
    error_message_redacted: null,
    external_task_id: null,
    history_log: ["Task accepted."],
    id: `task-${state}`,
    idempotency_key: "idempotency-1",
    max_attempts: 3,
    max_polls: 60,
    model_id: "muse-video-mock-v1",
    next_poll_delay_seconds: 2,
    poll_count: 2,
    priority: 10,
    project_id: "project-1",
    result_asset_id: null,
    retryable: true,
    scene_id: null,
    shot_id: "shot-1",
    state,
    take_id: null,
    task_type: "video",
    ...overrides,
  };
}

afterEach(() => cleanup());

describe("QueueTaskList", () => {
  it("renders generated task fields and does not offer controls for terminal tasks", () => {
    const task = makeTask("succeeded", { result_asset_id: "asset-1" });
    render(
      <QueueTaskList tasks={[task]} busyTaskIds={new Set()} onAction={vi.fn()} onReply={vi.fn()} />,
    );

    expect(screen.getByText(task.id)).toBeTruthy();
    expect(screen.getByText("Thành công")).toBeTruthy();
    expect(screen.getByText("asset-1")).toBeTruthy();
    expect(screen.queryByRole("button", { name: `Tạm dừng tác vụ ${task.id}` })).toBeNull();
    expect(screen.queryByRole("button", { name: `Tiếp tục tác vụ ${task.id}` })).toBeNull();
    expect(screen.queryByRole("button", { name: `Huỷ tác vụ ${task.id}` })).toBeNull();
  });

  it("names the task by its shot and folds technical ids away", () => {
    const task = makeTask("running", { external_task_id: "task_up_1" });
    const shot = { id: "shot-1", sequence_index: 12, title: "Conan nhìn đồng hồ" } as ProjectShot;
    render(
      <QueueTaskList
        tasks={[task]}
        busyTaskIds={new Set()}
        onAction={vi.fn()}
        onReply={vi.fn()}
        shots={new Map([["shot-1", shot]])}
      />,
    );
    expect(screen.getByRole("heading", { name: "Shot 12 · Conan nhìn đồng hồ" })).toBeTruthy();
    expect(screen.getByText(/lần 1\/3/)).toBeTruthy();
    const details = screen.getByText("Chi tiết kỹ thuật").closest("details")!;
    expect(details.open).toBe(false);
    expect(within(details).getByText(task.id)).toBeTruthy();
    expect(within(details).getByText("task_up_1")).toBeTruthy();
    expect(within(details).getByText("connection-1")).toBeTruthy();
  });

  it("offers pause and cancel for active tasks, but requires confirmation before cancel", () => {
    const task = makeTask("running");
    const onAction = vi.fn();
    render(
      <QueueTaskList
        tasks={[task]}
        busyTaskIds={new Set()}
        onAction={onAction}
        onReply={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: `Tạm dừng tác vụ ${task.id}` }));
    expect(onAction).toHaveBeenCalledWith(task.id, "pause");

    fireEvent.click(screen.getByRole("button", { name: `Huỷ tác vụ ${task.id}` }));
    expect(onAction).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Xác nhận hủy" }));
    expect(onAction).toHaveBeenLastCalledWith(task.id, "cancel");
  });

  it("offers resume for paused tasks and disables controls while the task action is pending", () => {
    const task = makeTask("paused");
    render(
      <QueueTaskList
        tasks={[task]}
        busyTaskIds={new Set([task.id])}
        onAction={vi.fn()}
        onReply={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: `Tiếp tục tác vụ ${task.id}` })).toBeDisabled();
    expect(screen.queryByRole("button", { name: `Tạm dừng tác vụ ${task.id}` })).toBeNull();
  });

  it("moves focus to Keep task on open and back to Cancel when dismissed", () => {
    const task = makeTask("running");
    render(
      <QueueTaskList tasks={[task]} busyTaskIds={new Set()} onAction={vi.fn()} onReply={vi.fn()} />,
    );

    const cancel = screen.getByRole("button", { name: `Huỷ tác vụ ${task.id}` });
    cancel.focus();
    fireEvent.click(cancel);

    const dialog = screen.getByRole("alertdialog", {
      name: `Xác nhận hủy tác vụ ${task.id}`,
    });
    expect(dialog).toHaveAccessibleDescription(/Huỷ tác vụ này\?/);
    expect(screen.getByRole("button", { name: "Giữ tác vụ" })).toHaveFocus();

    fireEvent.click(screen.getByRole("button", { name: "Giữ tác vụ" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByRole("button", { name: `Huỷ tác vụ ${task.id}` })).toHaveFocus();
  });

  it("closes a pending cancel confirmation when the task is paused instead", () => {
    const task = makeTask("running");
    const onAction = vi.fn();
    render(
      <QueueTaskList
        tasks={[task]}
        busyTaskIds={new Set()}
        onAction={onAction}
        onReply={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: `Huỷ tác vụ ${task.id}` }));
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: `Tạm dừng tác vụ ${task.id}` }));

    expect(onAction).toHaveBeenCalledWith(task.id, "pause");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("does not reopen a cancel confirmation when its task leaves and returns to the list", () => {
    const task = makeTask("running");
    const other = makeTask("queued", { id: "task-other" });
    const props = { busyTaskIds: new Set<string>(), onAction: vi.fn(), onReply: vi.fn() };
    const { rerender } = render(<QueueTaskList tasks={[task, other]} {...props} />);

    fireEvent.click(screen.getByRole("button", { name: `Huỷ tác vụ ${task.id}` }));
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    rerender(<QueueTaskList tasks={[other]} {...props} />);
    rerender(<QueueTaskList tasks={[task, other]} {...props} />);

    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("dismisses the cancel confirmation with Escape without cancelling", () => {
    const task = makeTask("queued");
    const onAction = vi.fn();
    render(
      <QueueTaskList
        tasks={[task]}
        busyTaskIds={new Set()}
        onAction={onAction}
        onReply={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: `Huỷ tác vụ ${task.id}` }));
    fireEvent.keyDown(screen.getByRole("button", { name: "Giữ tác vụ" }), { key: "Escape" });

    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByRole("button", { name: `Huỷ tác vụ ${task.id}` })).toHaveFocus();
    expect(onAction).not.toHaveBeenCalled();
  });

  it("keeps every concurrently busy task disabled", () => {
    const first = makeTask("running", { id: "task-a" });
    const second = makeTask("running", { id: "task-b" });
    const third = makeTask("running", { id: "task-c" });
    render(
      <QueueTaskList
        tasks={[first, second, third]}
        busyTaskIds={new Set(["task-a", "task-b"])}
        onAction={vi.fn()}
        onReply={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "Tạm dừng tác vụ task-a" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Tạm dừng tác vụ task-b" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Tạm dừng tác vụ task-c" })).toBeEnabled();
  });

  it("labels a task state that this client does not know instead of an empty badge", () => {
    const task = makeTask("running", { state: "archived" as unknown as QueueTaskState });
    render(
      <QueueTaskList tasks={[task]} busyTaskIds={new Set()} onAction={vi.fn()} onReply={vi.fn()} />,
    );

    expect(screen.getByTestId("queue-task-state")).toHaveTextContent(
      "Trạng thái không xác định (archived)",
    );
  });

  describe("awaiting input", () => {
    function awaitingTask(pendingInput: Partial<QueuePendingInput> = {}): QueueTask {
      return makeTask("awaiting_input", {
        pending_input: {
          kind: "question",
          text: "Which style should the shot use?",
          options: ["Cinematic", "Anime"],
          asked_at: 1761200000.5,
          ...pendingInput,
        },
      });
    }

    it("shows the question, kind, asked time and badge, keeps cancel but never offers pause", () => {
      const task = awaitingTask();
      const onAction = vi.fn();
      render(
        <QueueTaskList
          tasks={[task]}
          busyTaskIds={new Set()}
          onAction={onAction}
          onReply={vi.fn()}
        />,
      );

      expect(screen.getByTestId("queue-task-state")).toHaveTextContent("Chờ phản hồi");
      const question = screen.getByRole("region", { name: "Câu hỏi" });
      expect(question).toHaveAccessibleDescription("Which style should the shot use?");
      const askedTime = question.querySelector("time");
      expect(askedTime?.getAttribute("datetime")).toBe(new Date(1761200000500).toISOString());
      expect(screen.queryByRole("button", { name: `Tạm dừng tác vụ ${task.id}` })).toBeNull();
      expect(screen.queryByRole("button", { name: `Tiếp tục tác vụ ${task.id}` })).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: `Huỷ tác vụ ${task.id}` }));
      fireEvent.click(screen.getByRole("button", { name: "Xác nhận hủy" }));
      expect(onAction).toHaveBeenCalledWith(task.id, "cancel");
    });

    it("sends an option as a choice and a trimmed free-text answer as text", () => {
      const task = awaitingTask();
      const onReply = vi.fn();
      render(
        <QueueTaskList
          tasks={[task]}
          busyTaskIds={new Set()}
          onAction={vi.fn()}
          onReply={onReply}
        />,
      );

      const options = screen.getByRole("group", { name: "Các phương án trả lời" });
      fireEvent.click(within(options).getByRole("button", { name: "Anime" }));
      expect(onReply).toHaveBeenLastCalledWith(task.id, { choice: "Anime" }, expect.any(Function));

      const send = screen.getByRole("button", { name: "Gửi câu trả lời" });
      expect(send).toBeDisabled();
      const textbox = screen.getByRole("textbox", { name: "Hoặc viết câu trả lời" });
      fireEvent.change(textbox, { target: { value: "   " } });
      expect(send).toBeDisabled();
      fireEvent.change(textbox, { target: { value: "  Noir, high contrast  " } });
      fireEvent.click(send);
      expect(onReply).toHaveBeenLastCalledWith(
        task.id,
        { text: "Noir, high contrast" },
        expect.any(Function),
      );

      // The draft is cleared only when the backend accepted the answer.
      expect(textbox).toHaveValue("  Noir, high contrast  ");
      const onSuccess = onReply.mock.calls[onReply.mock.calls.length - 1][2] as () => void;
      act(() => onSuccess());
      expect(textbox).toHaveValue("");
    });

    it("answers an approval with its options only, but allows text when it has no options", () => {
      const approval = awaitingTask({ kind: "approval", options: ["Yes", "No"] });
      const { rerender } = render(
        <QueueTaskList
          tasks={[approval]}
          busyTaskIds={new Set()}
          onAction={vi.fn()}
          onReply={vi.fn()}
        />,
      );
      expect(screen.getByRole("region", { name: "Yêu cầu phê duyệt" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Yes" })).toBeEnabled();
      expect(screen.queryByRole("textbox")).toBeNull();

      rerender(
        <QueueTaskList
          tasks={[awaitingTask({ kind: "approval", options: [] })]}
          busyTaskIds={new Set()}
          onAction={vi.fn()}
          onReply={vi.fn()}
        />,
      );
      expect(screen.getByRole("textbox", { name: "Câu trả lời của bạn" })).toBeTruthy();
    });

    it("offers free text for a stalled prompt alongside its options", () => {
      render(
        <QueueTaskList
          tasks={[awaitingTask({ kind: "stalled", options: ["Keep waiting", "Give up"] })]}
          busyTaskIds={new Set()}
          onAction={vi.fn()}
          onReply={vi.fn()}
        />,
      );
      expect(screen.getByRole("region", { name: "Quá trình sinh bị treo" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Keep waiting" })).toBeTruthy();
      expect(screen.getByRole("textbox", { name: "Hoặc viết câu trả lời" })).toBeTruthy();
    });

    it("disables every answer control while the task is busy and shows the reply error", () => {
      const task = awaitingTask();
      render(
        <QueueTaskList
          tasks={[task]}
          busyTaskIds={new Set([task.id])}
          onAction={vi.fn()}
          replyError={{ taskId: task.id, message: "The answer was rejected: bad choice" }}
          onReply={vi.fn()}
        />,
      );

      expect(screen.getByRole("button", { name: "Cinematic" })).toBeDisabled();
      expect(screen.getByRole("button", { name: "Anime" })).toBeDisabled();
      expect(screen.getByRole("textbox")).toBeDisabled();
      expect(screen.getByRole("button", { name: "Gửi câu trả lời" })).toBeDisabled();
      expect(screen.getByRole("button", { name: `Huỷ tác vụ ${task.id}` })).toBeDisabled();
      expect(screen.getByRole("alert")).toHaveTextContent("The answer was rejected: bad choice");
    });

    it("renders provider question text as plain text, never as HTML", () => {
      const html = '<img src=x onerror="alert(1)"><b>bold</b>';
      render(
        <QueueTaskList
          tasks={[awaitingTask({ text: html, asked_at: null })]}
          busyTaskIds={new Set()}
          onAction={vi.fn()}
          onReply={vi.fn()}
        />,
      );

      const question = screen.getByRole("region", { name: "Câu hỏi" });
      expect(question.querySelector("img")).toBeNull();
      expect(question.querySelector("b")).toBeNull();
      expect(question).toHaveTextContent(html);
      expect(question).toHaveTextContent("Không rõ thời điểm hỏi");
    });

    it("explains an awaiting task without a question payload", () => {
      render(
        <QueueTaskList
          tasks={[makeTask("awaiting_input", { pending_input: null })]}
          busyTaskIds={new Set()}
          onAction={vi.fn()}
          onReply={vi.fn()}
        />,
      );
      expect(screen.getByText(/chưa gửi câu hỏi/)).toBeTruthy();
      expect(screen.queryByRole("textbox")).toBeNull();
    });
  });
});
