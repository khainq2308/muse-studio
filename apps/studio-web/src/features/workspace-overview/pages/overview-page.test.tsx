import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

import { OverviewPage } from "@/features/workspace-overview/pages/overview-page";

// Real hooks, queries and components; only fetch is stubbed, routed by path.

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const PROJECT = {
  id: "proj-1",
  name: "Paper Moon",
  aspect_ratio: "16:9",
  fps: 24,
  updated_at: "2026-10-20T10:00:00Z",
  last_activity_at: "2026-10-20T10:00:00Z",
};

function makeShot(overrides: Record<string, unknown> = {}) {
  return {
    id: "shot-1",
    scene_id: "scene-1",
    sequence_index: 1,
    title: "Arrival",
    generation_state: "not_started",
    approval_state: "draft",
    selected_take_id: null,
    lint_report: [],
    last_frame_asset_id: null,
    ...overrides,
  };
}

const CONNECTION = { id: "c1", name: "Mock", enabled: true, health_state: "healthy" };
const EMPTY_TASKS = {
  items: [],
  summary: { active_tasks: 0, awaiting_input_tasks: 0 },
};

type Routes = Record<string, () => Response | Promise<Response>>;

function stubApi(routes: Routes) {
  const fetchMock = vi.fn<typeof fetch>(async (input) => {
    const path = new URL(String(input)).pathname;
    const handler = routes[path];
    if (!handler) throw new Error(`Unexpected request: ${path}`);
    return handler();
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function paths(fetchMock: ReturnType<typeof stubApi>) {
  return fetchMock.mock.calls.map(([input]) => new URL(String(input)).pathname);
}

function mount() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <OverviewPage />
    </QueryClientProvider>,
  );
  return queryClient;
}

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("OverviewPage", () => {
  it("shows a loading state while the projects are fetched", () => {
    stubApi({ "/api/v1/projects": () => new Promise<Response>(() => undefined) });
    mount();
    expect(screen.getByRole("status")).toHaveTextContent("Đang tải danh sách dự án");
  });

  it("shows an error with a retry when the projects fail to load", async () => {
    const fetchMock = stubApi({ "/api/v1/projects": () => json({ detail: "boom" }, 500) });
    mount();

    const alert = await screen.findByRole("alert");
    fireEvent.click(within(alert).getByRole("button"));
    await waitFor(() =>
      expect(paths(fetchMock).filter((p) => p === "/api/v1/projects")).toHaveLength(2),
    );
  });

  it("shows the empty state, and still warns that no connection is enabled", async () => {
    stubApi({
      "/api/v1/projects": () => json([]),
      "/api/v1/connections": () => json([]),
    });
    mount();

    expect(await screen.findByText("Chưa có dự án nào")).toBeInTheDocument();
    expect(
      await screen.findByText(/Chưa có kết nối nhà cung cấp nào đang bật/),
    ).toBeInTheDocument();
  });

  it("shows the hero, next step, what needs the user and the project card", async () => {
    stubApi({
      "/api/v1/projects": () => json([PROJECT]),
      "/api/v1/connections": () =>
        json([{ ...CONNECTION, health_state: "auth_error", name: "Provider A" }]),
      "/api/v1/projects/proj-1/shots": () =>
        json([
          makeShot({ id: "s1", sequence_index: 1, generation_state: "blocked_reference" }),
          makeShot({ id: "s2", sequence_index: 2, selected_take_id: "t2" }),
        ]),
      "/api/v1/queue/tasks": () => json(EMPTY_TASKS),
    });
    mount();

    const hero = await screen.findByTestId("overview-hero");
    expect(within(hero).getByRole("heading", { name: "Paper Moon" })).toBeInTheDocument();
    await waitFor(() => expect(hero).toHaveTextContent("Bước tiếp theo: Xử lý 1 shot bị chặn"));
    expect(within(hero).getByRole("link", { name: /Mở shot bị chặn đầu tiên/ })).toHaveAttribute(
      "data-search",
      JSON.stringify({ shot: "s1", tab: "details" }),
    );

    const inbox = await screen.findByTestId("overview-inbox");
    await waitFor(() => expect(inbox).toHaveTextContent("Kết nối Provider A cần kiểm tra"));
    expect(inbox).toHaveTextContent("Bị chặn: thiếu ảnh tham chiếu");
    expect(screen.getByRole("list", { name: "Cập nhật gần đây" })).toBeInTheDocument();
  });

  it("continues the project with the most recent work, not the most recent settings edit", async () => {
    const edited = {
      ...PROJECT,
      id: "proj-2",
      name: "Settings Only",
      updated_at: "2026-10-25T10:00:00Z",
      last_activity_at: "2026-10-25T10:00:00Z",
    };
    const worked = { ...PROJECT, last_activity_at: "2026-11-02T08:00:00Z" };
    stubApi({
      "/api/v1/projects": () => json([edited, worked]),
      "/api/v1/connections": () => json([CONNECTION]),
      "/api/v1/projects/proj-1/shots": () => json([makeShot({ id: "s1", sequence_index: 1 })]),
      "/api/v1/projects/proj-2/shots": () => json([]),
      "/api/v1/queue/tasks": () => json(EMPTY_TASKS),
    });
    mount();

    const hero = await screen.findByTestId("overview-hero");
    expect(within(hero).getByRole("heading", { name: "Paper Moon" })).toBeInTheDocument();
  });

  it("points the hero at Deliver once every shot has a take and an export succeeded", async () => {
    const fetchMock = stubApi({
      "/api/v1/projects": () => json([PROJECT]),
      "/api/v1/connections": () => json([CONNECTION]),
      "/api/v1/projects/proj-1/shots": () => json([makeShot({ id: "s1", selected_take_id: "t1" })]),
      "/api/v1/queue/tasks": () => json(EMPTY_TASKS),
      "/api/v1/projects/proj-1/timeline/exports": () =>
        json([{ export_id: "e1", state: "succeeded", sequence_id: "seq" }]),
    });
    mount();

    const hero = await screen.findByTestId("overview-hero");
    await waitFor(() => expect(hero).toHaveTextContent("Bước tiếp theo: Tải MP4 của bạn"));
    expect(within(hero).getByRole("link", { name: /Mở stage Xuất/ })).toHaveAttribute(
      "href",
      "/projects/proj-1/deliver",
    );
    expect(paths(fetchMock)).toContain("/api/v1/projects/proj-1/timeline/exports");
  });

  it("does not read the export history while shots still need work", async () => {
    const fetchMock = stubApi({
      "/api/v1/projects": () => json([PROJECT]),
      "/api/v1/connections": () => json([CONNECTION]),
      "/api/v1/projects/proj-1/shots": () => json([makeShot()]),
      "/api/v1/queue/tasks": () => json(EMPTY_TASKS),
    });
    mount();

    const hero = await screen.findByTestId("overview-hero");
    await waitFor(() => expect(hero).toHaveTextContent("1 shot cần chọn take"));
    expect(paths(fetchMock)).not.toContain("/api/v1/projects/proj-1/timeline/exports");
  });

  it("asks the user to answer a provider question before anything else", async () => {
    stubApi({
      "/api/v1/projects": () => json([PROJECT]),
      "/api/v1/connections": () => json([CONNECTION]),
      "/api/v1/projects/proj-1/shots": () =>
        json([makeShot({ generation_state: "blocked_reference" })]),
      "/api/v1/queue/tasks": () =>
        json({ items: [], summary: { active_tasks: 1, awaiting_input_tasks: 1 } }),
    });
    mount();

    const hero = await screen.findByTestId("overview-hero");
    await waitFor(() =>
      expect(hero).toHaveTextContent("Bước tiếp theo: Trả lời 1 câu hỏi của nhà cung cấp"),
    );
  });

  it("sends the hero to Connections when no connection is usable and shots need a take", async () => {
    stubApi({
      "/api/v1/projects": () => json([PROJECT]),
      "/api/v1/connections": () =>
        json([{ ...CONNECTION, health_state: "auth_error", name: "Provider A" }]),
      "/api/v1/projects/proj-1/shots": () => json([makeShot()]),
      "/api/v1/queue/tasks": () => json(EMPTY_TASKS),
    });
    mount();

    const hero = await screen.findByTestId("overview-hero");
    await waitFor(() =>
      expect(hero).toHaveTextContent("Bước tiếp theo: Sửa kết nối trước khi sinh media"),
    );
    expect(within(hero).getByRole("link", { name: /Mở Kết nối/ })).toHaveAttribute(
      "href",
      "/connections",
    );
    // The project card carries the same next step and link.
    const card = screen.getByRole("listitem", { name: "Paper Moon" });
    expect(within(card).getByRole("link", { name: /Mở Kết nối/ })).toHaveAttribute(
      "href",
      "/connections",
    );
  });
});
