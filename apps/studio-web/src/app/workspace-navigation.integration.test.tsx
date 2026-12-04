import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routeTree } from "@/app/router";
import { makeConnection, makeShot } from "@/features/shot-board/test-fixtures";
import { useSessionStore } from "@/lib/stores/session-store";

// The real route tree with an in-memory history; only fetch is stubbed. Covers the
// workspace/project split: workspace routes, legacy redirects and overview next steps.

const LINT_BLOCKER = {
  code: "MISSING_REF",
  severity: "blocker" as const,
  message: "Reference missing",
  field: null,
};

function project(id: string, name: string, updatedAt: string) {
  return {
    id,
    name,
    description: "",
    aspect_ratio: "16:9",
    fps: 24,
    style_preset: "2d_anime_cinematic",
    language: "vi",
    output_profile: "1080p_h264",
    current_revision_num: 1,
    asset_count: 0,
    created_at: updatedAt,
    updated_at: updatedAt,
    last_activity_at: updatedAt,
  };
}

const PROJECTS = [
  project("project-old", "Old Cut", "2026-09-01T00:00:00Z"),
  project("project-1", "Neon Horizon", "2026-10-20T00:00:00Z"),
];

const SHOTS: Record<string, unknown[]> = {
  "project-1": [
    makeShot({ id: "shot-1", sequence_index: 1, title: "Hero enters", selected_take_id: "t-1" }),
    makeShot({ id: "shot-2", sequence_index: 2, title: "Chase", lint_report: [LINT_BLOCKER] }),
  ],
  "project-old": [],
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

interface StubOptions {
  projects?: unknown[];
  shots?: Record<string, unknown[]>;
  connections?: unknown[];
  /** Queue page for `GET /queue/tasks`, or a status to fail with. */
  tasks?: unknown[] | number;
}

function queuePage(items: unknown[]) {
  return {
    items,
    total: items.length,
    limit: 100,
    offset: 0,
    has_more: false,
    summary: {
      total_tasks: items.length,
      active_tasks: items.filter((item) =>
        ["queued", "running", "paused", "awaiting_input"].includes(
          (item as { state: string }).state,
        ),
      ).length,
      failed_tasks: 0,
      awaiting_input_tasks: items.filter(
        (item) => (item as { state: string }).state === "awaiting_input",
      ).length,
    },
  };
}

function stubApi(options: StubOptions = {}) {
  const projects = options.projects ?? PROJECTS;
  const shotsByProject = options.shots ?? SHOTS;
  const fetchMock = vi.fn<typeof fetch>(async (input) => {
    const { pathname } = new URL(String(input));
    if (pathname === "/healthz") return json(200, { status: "ok" });
    if (pathname === "/api/v1/projects") return json(200, projects);
    const shots = /^\/api\/v1\/projects\/([^/]+)\/shots$/.exec(pathname);
    if (shots?.[1] && shots[1] in shotsByProject) return json(200, shotsByProject[shots[1]]);
    if (pathname === "/api/v1/connections") {
      return json(200, options.connections ?? [makeConnection()]);
    }
    if (pathname === "/api/v1/queue/tasks") {
      const tasks = options.tasks ?? [];
      return typeof tasks === "number"
        ? json(tasks, { detail: "Queue unavailable", category: "internal", retryable: false })
        : json(200, queuePage(tasks));
    }
    if (/^\/api\/v1\/queue\/shots\/[^/]+\/takes$/.test(pathname)) return json(200, []);
    return json(404, { detail: "Not mocked" });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function mount(url: string) {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [url] }),
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

beforeEach(() => {
  useSessionStore.getState().setAdminToken("test-token");
  // jsdom does not implement scrolling; the router restores scroll on navigation.
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useSessionStore.getState().clearAdminToken();
});

describe("Workspace navigation", () => {
  it("shows the next step of the most recent project and opens the blocked shot's lint tab", async () => {
    stubApi();
    const user = userEvent.setup();
    const router = mount("/");

    const recent = await screen.findByRole("list", { name: "Cập nhật gần đây" });
    // Project posters, then the card that starts a new project.
    const items = within(recent).getAllByRole("listitem");
    expect(
      within(items[items.length - 1]!).getByRole("link", { name: "Dự án mới" }),
    ).toHaveAttribute("href", "/projects");
    const cards = items.slice(0, -1);
    expect(cards.map((card) => card.getAttribute("aria-label"))).toEqual([
      "Neon Horizon",
      "Old Cut",
    ]);

    const active = cards[0]!;
    expect(await within(active).findByText("Xử lý 1 shot bị chặn")).toBeVisible();
    expect(within(active).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "1");
    expect(await within(cards[1]!).findByText("Nhập kịch bản")).toBeVisible();

    await user.click(within(active).getByRole("link", { name: /Mở shot bị chặn đầu tiên/ }));
    await waitFor(() =>
      expect(router.state.location.href).toBe(
        "/projects/project-1/shot-board?shot=shot-2&tab=prompt",
      ),
    );
    const panel = await screen.findByTestId("shot-workspace-shot-2");
    expect(await within(panel).findByRole("tab", { name: /^Prompt & lint/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("limits progress to the four most recent projects and isolates a failing card", async () => {
    const many = [
      project("p1", "One", "2026-10-01T00:00:00Z"),
      project("p2", "Two", "2026-10-02T00:00:00Z"),
      project("p3", "Three", "2026-10-03T00:00:00Z"),
      project("p4", "Four", "2026-10-04T00:00:00Z"),
      project("p5", "Five", "2026-10-05T00:00:00Z"),
    ];
    let threeFails = true;
    const shotRequests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input) => {
        const { pathname } = new URL(String(input));
        if (pathname === "/healthz") return json(200, { status: "ok" });
        if (pathname === "/api/v1/projects") return json(200, many);
        if (pathname === "/api/v1/connections") return json(200, [makeConnection()]);
        const shots = /^\/api\/v1\/projects\/([^/]+)\/shots$/.exec(pathname);
        if (shots?.[1]) {
          shotRequests.push(shots[1]);
          if (shots[1] === "p3" && threeFails) return json(500, { detail: "boom" });
          return json(200, []);
        }
        return json(404, { detail: "Not mocked" });
      }),
    );
    const user = userEvent.setup();
    mount("/");

    const recent = await screen.findByRole("list", { name: "Cập nhật gần đây" });
    expect(
      within(recent)
        .getAllByRole("listitem")
        .slice(0, -1)
        .map((card) => card.getAttribute("aria-label")),
    ).toEqual(["Five", "Four", "Three", "Two"]);
    expect(screen.getByRole("link", { name: "Xem tất cả 5 dự án" })).toHaveAttribute(
      "href",
      "/projects",
    );
    // The oldest project is not loaded at all.
    await waitFor(() => expect(new Set(shotRequests)).toEqual(new Set(["p5", "p4", "p3", "p2"])));

    const failing = within(recent).getByRole("listitem", { name: "Three" });
    expect(await within(failing).findByRole("alert")).toBeVisible();
    for (const name of ["Five", "Four", "Two"]) {
      expect(
        await within(within(recent).getByRole("listitem", { name })).findByText("Nhập kịch bản"),
      ).toBeVisible();
    }

    threeFails = false;
    const before = shotRequests.length;
    await user.click(
      within(failing).getByRole("button", { name: "Thử tải lại tiến độ của Three" }),
    );
    expect(await within(failing).findByText("Nhập kịch bản")).toBeVisible();
    expect(shotRequests.slice(before)).toEqual(["p3"]);
  });

  it("keeps workspace tools in the header and marks the current one", async () => {
    stubApi();
    mount("/system");

    const nav = await screen.findByRole("navigation", { name: "Không gian làm việc" });
    const links = within(nav).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual([
      "Tổng quan",
      "Dự án",
      "Kết nối",
      "Hệ thống",
    ]);
    expect(within(nav).getByRole("link", { name: "Hệ thống" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(within(nav).getByRole("link", { name: "Tổng quan" })).not.toHaveAttribute(
      "aria-current",
    );
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Hệ thống & bảo trì" })).toBeVisible(),
    );
    expect(screen.queryByRole("navigation", { name: "Project modules" })).toBeNull();
  });

  it.each([
    ["/projects/project-1/connections", "/connections"],
    ["/projects/project-1/system-ops", "/projects/project-1/settings"],
    ["/projects/project-1/projects", "/projects/project-1/settings"],
    ["/projects/project-1", "/projects/project-1/shot-board"],
  ])("redirects the pre-split URL %s to %s", async (from, to) => {
    stubApi();
    const router = mount(from);
    await waitFor(() => expect(router.state.location.pathname).toBe(to));
  });

  it("opens project settings with the project's backups, inside the project navigation", async () => {
    stubApi();
    mount("/projects/project-1/settings");

    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: /Project settings|Cài đặt dự án/i }),
      ).toBeVisible(),
    );
    expect(screen.getByRole("heading", { name: "Sao lưu & asset" })).toBeVisible();
    const nav = screen.getByRole("navigation", { name: /Project modules|Module dự án/i });
    expect(within(nav).getByRole("link", { name: "Cài đặt dự án" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    // Only the open module is the current page. Inside a project the shell shows the project
    // switcher instead of the workspace navigation.
    const current = document.querySelectorAll('[aria-current="page"]');
    expect([...current].map((element) => element.getAttribute("aria-label"))).toEqual([
      "Cài đặt dự án",
    ]);
    expect(screen.getByTestId("project-switcher")).toHaveTextContent("Neon Horizon");
    expect(screen.queryByRole("navigation", { name: "Không gian làm việc" })).toBeNull();
  });
});

describe("Overview: continue and needs you", () => {
  function queueTask(shotId: string, state: string) {
    return {
      id: `task-${shotId}-${state}`,
      project_id: "project-1",
      shot_id: shotId,
      scene_id: null,
      state,
      task_type: "video",
      connection_id: "conn-mock",
      model_id: "muse-video-mock-v1",
      attempt_count: 1,
      max_attempts: 3,
      poll_count: 0,
      max_polls: 10,
      priority: 50,
      retryable: true,
      error_category: null,
      error_message_redacted: null,
      external_task_id: null,
      account_used: null,
      result_asset_id: null,
      take_id: null,
      idempotency_key: `idem-${shotId}`,
      next_poll_delay_seconds: 2,
      history_log: [],
      pending_input: null,
    };
  }

  it("continues the latest project and lists what needs the user, each linking to its fix", async () => {
    stubApi({ tasks: [queueTask("shot-9", "running")] });
    mount("/");

    const hero = await screen.findByTestId("overview-hero");
    expect(within(hero).getByRole("heading", { level: 2 })).toHaveTextContent("Neon Horizon");
    expect(within(hero).getByRole("link", { name: "Mở storyboard" })).toHaveAttribute(
      "href",
      "/projects/project-1/shot-board?layout=board",
    );

    const inbox = screen.getByTestId("overview-inbox");
    const blocked = await within(inbox).findByRole("link", { name: /Shot 2 · Chase/ });
    expect(blocked).toHaveTextContent("Bị chặn: prompt có lỗi chặn");
    expect(blocked).toHaveAttribute(
      "href",
      "/projects/project-1/shot-board?shot=shot-2&tab=prompt",
    );
    // Running work is shown apart and not counted as something to do.
    expect(
      within(inbox).getByRole("link", { name: /1 task đang chờ chạy hoặc đang sinh/ }),
    ).toHaveAttribute("href", "/projects/project-1/queue-monitor");
    expect(inbox).toHaveTextContent("1 việc");
    const stats = within(hero).getAllByRole("definition");
    expect(stats.map((stat) => stat.textContent)).toEqual(["1 / 2 shot", "1", "1"]);
  });

  it("never claims there is nothing to do when the queue could not be read", async () => {
    stubApi({ tasks: 500 });
    mount("/");

    const inbox = await screen.findByTestId("overview-inbox");
    expect(await within(inbox).findByRole("alert")).toHaveTextContent("Không tải được hàng đợi");
    expect(within(inbox).getByRole("button", { name: "Thử tải lại hàng đợi" })).toBeEnabled();
    expect(inbox).not.toHaveTextContent("Không có việc nào đang chờ bạn.");
    expect(inbox).not.toHaveTextContent(/\d việc/);
    const stats = within(screen.getByTestId("overview-hero")).getAllByRole("definition");
    expect(stats[2]).toHaveTextContent("—");
  });

  it("warns about connections before there is any project", async () => {
    stubApi({ projects: [], connections: [makeConnection({ enabled: false })] });
    mount("/");

    expect(await screen.findByText("Chưa có dự án nào")).toBeVisible();
    const warning = await within(await screen.findByTestId("overview-inbox")).findByRole("link", {
      name: /Chưa có kết nối nhà cung cấp nào đang bật/,
    });
    expect(warning).toHaveAttribute("href", "/connections");
  });

  it("shows five items and links the rest to the Shot stage", async () => {
    // Failed shots are listed one by one (shots without a take would be grouped into one row).
    const many = Array.from({ length: 7 }, (_, index) =>
      makeShot({
        id: `shot-${index + 1}`,
        sequence_index: index + 1,
        title: `Beat ${index + 1}`,
        generation_state: "failed",
      }),
    );
    stubApi({ shots: { "project-1": many, "project-old": [] } });
    mount("/");

    const inbox = await screen.findByTestId("overview-inbox");
    await within(inbox).findByText("Shot 1 · Beat 1");
    expect(within(inbox).getAllByRole("listitem")).toHaveLength(5);
    expect(within(inbox).getByRole("link", { name: "Và 2 việc khác" })).toHaveAttribute(
      "href",
      "/projects/project-1/shot-board",
    );
    expect(inbox).toHaveTextContent("7 việc");
  });
});
