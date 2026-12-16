import type { ReactNode } from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QueueTask } from "@/entities/task/state";

const mocks = vi.hoisted(() => ({
  tasks: vi.fn(),
  shots: vi.fn(),
  images: vi.fn(() => ({ data: undefined as unknown })),
  bible: vi.fn(() => ({ data: undefined as unknown })),
}));

// The usage block has its own test (account-usage.test.tsx).
vi.mock("@/app/shell/account-usage", () => ({ AccountUsage: () => null }));

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    params,
    search,
    children,
    ...rest
  }: {
    to: string;
    params?: Record<string, string>;
    search?: Record<string, string>;
    children: ReactNode;
  } & Record<string, unknown>) => (
    <a
      href={to
        .replace("$projectId", params?.projectId ?? "")
        .replace("$module", params?.module ?? "")}
      data-search={search ? JSON.stringify(search) : undefined}
      {...rest}
    >
      {children}
    </a>
  ),
}));
vi.mock("@/entities/task/api", () => ({ useRecentProjectTasks: mocks.tasks }));
vi.mock("@/entities/shot/api", () => ({ useProjectShots: mocks.shots }));
vi.mock("@/entities/reference-image/api", () => ({
  useReferenceImageJobList: mocks.images,
}));
vi.mock("@/entities/story-bible/api", () => ({ useStoryBible: mocks.bible }));

import { QueueControl } from "@/app/shell/queue-control";

function task(id: string, state: QueueTask["state"], shotId: string | null): QueueTask {
  return {
    id,
    state,
    shot_id: shotId,
    model_id: "model-x",
    attempt_count: 1,
    max_attempts: 3,
  } as QueueTask;
}

function page(items: QueueTask[], active = 0, awaiting = 0) {
  return {
    items,
    summary: { active_tasks: active, awaiting_input_tasks: awaiting },
  };
}

function tasksResult(overrides: Record<string, unknown>) {
  return {
    isPending: false,
    isError: false,
    data: page([]),
    refetch: vi.fn(),
    ...overrides,
  };
}

beforeEach(() => {
  mocks.shots.mockReturnValue({
    data: [{ id: "shot-a", sequence_index: 1, title: "Arrival" }],
  });
});

afterEach(() => {
  cleanup();
  mocks.tasks.mockReset();
  mocks.shots.mockReset();
});

async function openDrawer() {
  const user = userEvent.setup();
  await user.click(screen.getByTestId("queue-pill"));
  return { user, drawer: await screen.findByRole("dialog") };
}

describe("QueueControl", () => {
  it("shows a loading state while the queue is fetched", async () => {
    mocks.tasks.mockReturnValue(tasksResult({ isPending: true, data: undefined }));
    render(<QueueControl projectId="p1" current={false} />);
    const { drawer } = await openDrawer();
    expect(within(drawer).getByRole("status")).toHaveTextContent("Đang tải hàng đợi");
  });

  it("shows an error with a retry that refetches", async () => {
    const refetch = vi.fn();
    mocks.tasks.mockReturnValue(tasksResult({ isError: true, data: undefined, refetch }));
    render(<QueueControl projectId="p1" current={false} />);
    const { user, drawer } = await openDrawer();
    expect(within(drawer).getByRole("alert")).toHaveTextContent("Không tải được hàng đợi");
    await user.click(within(drawer).getByRole("button", { name: "Thử lại" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("shows an empty state when the project has no tasks", async () => {
    mocks.tasks.mockReturnValue(tasksResult({}));
    render(<QueueControl projectId="p1" current={false} />);
    const { drawer } = await openDrawer();
    expect(within(drawer).getByText("Chưa có tác vụ nào trong dự án này.")).toBeInTheDocument();
    expect(screen.getByTestId("queue-pill")).toHaveAccessibleName(/Hàng đợi/);
  });

  it("counts every success in the done heading and says how many are not listed", async () => {
    mocks.tasks.mockReturnValue(
      tasksResult({
        data: page(Array.from({ length: 6 }, (_, i) => task(`t${i}`, "succeeded", `shot-${i}`))),
      }),
    );
    render(<QueueControl projectId="p1" current={false} />);
    const { drawer } = await openDrawer();
    expect(within(drawer).getByRole("heading", { name: "Xong gần đây 6" })).toBeInTheDocument();
    expect(within(drawer).getAllByRole("listitem")).toHaveLength(5);
    expect(
      within(drawer).getByText("và 1 tác vụ khác: xem trên trang hàng đợi"),
    ).toBeInTheDocument();
  });

  it("lists active tasks by group, links rows and summarises the pill", async () => {
    mocks.tasks.mockReturnValue(
      tasksResult({
        data: page(
          [
            task("t3", "awaiting_input", "shot-a"),
            task("t2", "running", "shot-b"),
            task("t1", "failed", "shot-c"),
          ],
          2,
          1,
        ),
      }),
    );
    render(<QueueControl projectId="p1" current={false} />);

    expect(screen.getByTestId("queue-pill")).toHaveAccessibleName(
      "Mở hàng đợi sinh media: 1 cần phản hồi, 1 đang chạy, 1 lỗi",
    );
    const { drawer } = await openDrawer();
    expect(within(drawer).getByRole("heading", { name: /Cần bạn/ })).toBeInTheDocument();
    expect(within(drawer).getByRole("heading", { name: /Đang chạy/ })).toBeInTheDocument();
    expect(within(drawer).getByRole("heading", { name: /Lỗi/ })).toBeInTheDocument();

    const reply = within(drawer).getByRole("link", { name: /Arrival · Trả lời/ });
    expect(reply).toHaveAttribute("href", "/projects/p1/queue-monitor");
    const shotRow = within(drawer).getByRole("link", { name: /shot-b · Mở shot/ });
    expect(shotRow).toHaveAttribute("data-search", JSON.stringify({ shot: "shot-b" }));
    expect(within(drawer).getByRole("link", { name: "Mở trang hàng đợi" })).toHaveAttribute(
      "href",
      "/projects/p1/queue-monitor",
    );
  });

  it("says why a task failed and links the retry of failed shots", async () => {
    mocks.tasks.mockReturnValue(
      tasksResult({
        data: page([
          {
            ...task("t1", "failed", "shot-c"),
            error_message_redacted: "Provider timed out after 3 polls",
          } as QueueTask,
          task("t2", "poll_timeout", "shot-d"),
        ]),
      }),
    );
    render(<QueueControl projectId="p1" current={false} />);

    const { drawer } = await openDrawer();
    expect(within(drawer).getByText("Provider timed out after 3 polls")).toBeInTheDocument();
    const retry = within(drawer).getByTestId("queue-retry-failed");
    // Only the failed shot counts: a poll timeout may still be running upstream.
    expect(retry).toHaveTextContent("Thử lại 1 shot lỗi");
    expect(retry).toHaveAttribute("href", "/projects/p1/shot-board");
    expect(retry).toHaveAttribute(
      "data-search",
      JSON.stringify({ layout: "board", retry: "failed" }),
    );
  });

  it("offers no retry when the only failures are poll timeouts", async () => {
    mocks.tasks.mockReturnValue(
      tasksResult({ data: page([task("t2", "poll_timeout", "shot-d")]) }),
    );
    render(<QueueControl projectId="p1" current={false} />);
    const { drawer } = await openDrawer();
    expect(within(drawer).getByRole("heading", { name: /Lỗi/ })).toBeInTheDocument();
    expect(within(drawer).queryByTestId("queue-retry-failed")).not.toBeInTheDocument();
  });

  it("marks the pill as the current page only on the queue page", () => {
    mocks.tasks.mockReturnValue(tasksResult({}));
    const { rerender } = render(<QueueControl projectId="p1" current />);
    expect(screen.getByTestId("queue-pill")).toHaveAttribute("aria-current", "page");
    rerender(<QueueControl projectId="p1" current={false} />);
    expect(screen.getByTestId("queue-pill")).not.toHaveAttribute("aria-current");
  });

  it("counts an image model's question as needing the operator and links to the storyboard", async () => {
    mocks.tasks.mockReturnValue(tasksResult({}));
    mocks.images.mockReturnValue({
      data: {
        items: [
          {
            id: "rij_1",
            target_kind: "shot_first_frame",
            state: "awaiting_input",
            stale: false,
            question: { kind: "question", text: "Wider?", options: [] },
          },
          { id: "rij_2", target_kind: "shot_first_frame", state: "queued", stale: false },
        ],
      },
    });
    render(<QueueControl projectId="p1" current={false} />);
    expect(screen.getByTestId("queue-pill")).toHaveAccessibleName(
      "Mở hàng đợi sinh media: 1 cần phản hồi, 1 đang chạy",
    );
    const { drawer } = await openDrawer();
    const link = within(drawer).getByTestId("queue-image-questions");
    expect(link).toHaveTextContent("Model ảnh đang hỏi bạn về 1 ảnh");
    expect(link).toHaveAttribute("href", "/projects/p1/shot-board");
    expect(link).toHaveAttribute("data-search", JSON.stringify({ layout: "board" }));
    mocks.images.mockReturnValue({ data: undefined });
  });

  it("links a set view's question to its location and camera on the set stage", async () => {
    mocks.tasks.mockReturnValue(tasksResult({}));
    mocks.images.mockReturnValue({
      data: {
        items: [
          {
            id: "rij_9",
            target_kind: "set_view",
            target_id: "cam_0000000b",
            state: "awaiting_input",
            stale: false,
            question: { kind: "question", text: "Which side?", options: [] },
          },
        ],
      },
    });
    mocks.bible.mockReturnValue({
      data: [
        {
          id: "bib_lib",
          entry_type: "location",
          code_name: "loc_library",
          mutable_attributes: { set: { cameras: [{ id: "cam_0000000b", label: "C2" }] } },
        },
      ],
    });
    render(<QueueControl projectId="p1" current={false} />);
    const { drawer } = await openDrawer();
    const link = within(drawer).getByTestId("queue-image-questions");
    expect(link).toHaveTextContent("Trả lời ở stage Bối cảnh");
    expect(link).toHaveAttribute("href", "/projects/p1/set-design");
    expect(link).toHaveAttribute(
      "data-search",
      JSON.stringify({ set: "loc_library", cam: "cam_0000000b" }),
    );
    mocks.images.mockReturnValue({ data: undefined });
    mocks.bible.mockReturnValue({ data: undefined });
  });

  it("lists the running first-frame batch in the drawer, with the shot being drawn", async () => {
    mocks.tasks.mockReturnValue(tasksResult({}));
    mocks.shots.mockReturnValue({ data: [{ id: "shot-a", sequence_index: 14, title: "Arrival" }] });
    const frame = (id: string, state: string, extra: Record<string, unknown> = {}) => ({
      id,
      target_kind: "shot_first_frame",
      target_id: `t-${id}`,
      batch_id: "rib_1",
      state,
      stale: false,
      question: null,
      ...extra,
    });
    mocks.images.mockReturnValue({
      data: {
        items: [
          frame("j3", "queued"),
          frame("j2", "running", { target_id: "shot-a" }),
          frame("j1", "succeeded"),
        ],
      },
    });
    render(<QueueControl projectId="p1" current={false} />);
    const { drawer } = await openDrawer();
    const section = within(drawer).getByTestId("queue-image-work");
    expect(section).toHaveTextContent("Khung đầu: xong 1/3 · 0 lỗi");
    expect(section).toHaveTextContent("Đang vẽ: Shot 14 · Arrival");
    expect(within(section).getByRole("link")).toHaveAttribute(
      "data-search",
      JSON.stringify({ layout: "board" }),
    );
    // No video task: the drawer must not claim the queue is empty.
    expect(within(drawer).queryByText("Chưa có tác vụ nào trong dự án này.")).toBeNull();
    mocks.images.mockReturnValue({ data: undefined });
  });
});
