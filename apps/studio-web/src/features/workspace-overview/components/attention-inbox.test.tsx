import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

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
    search?: Record<string, string | undefined>;
    children: ReactNode;
  } & Record<string, unknown>) => {
    const query = new URLSearchParams(
      Object.entries(search ?? {}).filter((entry): entry is [string, string] => !!entry[1]),
    ).toString();
    return (
      <a
        href={
          to
            .replace("$projectId", params?.projectId ?? "")
            .replace("$module", params?.module ?? "") + (query ? `?${query}` : "")
        }
        {...rest}
      >
        {children}
      </a>
    );
  },
}));

import type { AttentionItem, AttentionShot } from "@/features/workspace-overview/attention";
import {
  ATTENTION_VISIBLE_LIMIT,
  AttentionInbox,
} from "@/features/workspace-overview/components/attention-inbox";

afterEach(cleanup);

function shot(index: number): AttentionShot {
  return {
    id: `shot-${index}`,
    scene_id: "scene-1",
    sequence_index: index,
    title: `Shot title ${index}`,
    generation_state: "not_started",
    lint_report: [],
    selected_take_id: null,
    last_frame_asset_id: null,
    first_frame_asset_id: null,
  };
}

describe("AttentionInbox", () => {
  it("says nothing is waiting only when every source loaded", () => {
    render(<AttentionInbox projectId="p1" items={[]} generating={0} gaps={[]} loading={false} />);
    expect(screen.getByText("Không có việc nào đang chờ bạn.")).toBeInTheDocument();
  });

  it("shows a loading status and never claims an empty list while loading", () => {
    render(<AttentionInbox projectId="p1" items={[]} generating={null} gaps={[]} loading />);
    expect(screen.getByRole("status")).toHaveTextContent("Đang tải việc cần làm");
    expect(screen.queryByText("Không có việc nào đang chờ bạn.")).toBeNull();
  });

  it("reports a failed source with a retry and does not claim the list is empty", () => {
    const onRetry = vi.fn();
    render(
      <AttentionInbox
        projectId="p1"
        items={[]}
        generating={null}
        gaps={[{ source: "tasks", onRetry }]}
        loading={false}
      />,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Không tải được hàng đợi");
    fireEvent.click(within(alert).getByRole("button", { name: "Thử tải lại hàng đợi" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Không có việc nào đang chờ bạn.")).toBeNull();
  });

  it("lists items with their reason and collapses the overflow into a link", () => {
    const items: AttentionItem[] = [
      { kind: "no_connection" },
      ...Array.from({ length: ATTENTION_VISIBLE_LIMIT + 2 }, (_, index) => ({
        kind: "needs_take" as const,
        shot: shot(index + 1),
      })),
    ];
    render(
      <AttentionInbox projectId="p1" items={items} generating={2} gaps={[]} loading={false} />,
    );

    expect(screen.getByText(/Chưa có kết nối nhà cung cấp nào đang bật/)).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(ATTENTION_VISIBLE_LIMIT);
    expect(screen.getByRole("link", { name: "Và 3 việc khác" })).toHaveAttribute(
      "href",
      "/projects/p1/shot-board",
    );
    expect(
      screen.getByRole("link", { name: /2 task đang chờ chạy hoặc đang sinh/ }),
    ).toHaveAttribute("href", "/projects/p1/queue-monitor");
  });

  it("shows shots without a take as one row that opens the storyboard's batch launch", () => {
    const shots = [shot(1), { ...shot(2), first_frame_asset_id: "ast_f2" }, shot(3)];
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AttentionInbox
          projectId="p1"
          items={[{ kind: "needs_takes", shots }]}
          generating={0}
          gaps={[]}
          loading={false}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByText("3 việc")).toBeInTheDocument();
    const row = screen.getByRole("link", { name: /3 shot chưa chọn take/ });
    expect(row).toHaveAttribute("href", "/projects/p1/shot-board?layout=board");
    expect(row).toHaveTextContent("Sinh hàng loạt");
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
  });
});
