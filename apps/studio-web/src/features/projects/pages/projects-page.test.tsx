import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROJECT_ASPECT_RATIO_OPTIONS } from "@/entities/project/options";
import { ProjectsPage } from "@/features/projects/pages/projects-page";
import { useSessionStore } from "@/lib/stores/session-store";

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    params,
    "aria-label": ariaLabel,
  }: {
    children: ReactNode;
    params?: { projectId: string; module: string };
    "aria-label"?: string;
  }) => (
    <a
      href={params ? `/projects/${params.projectId}/${params.module}` : "/"}
      aria-label={ariaLabel}
    >
      {children}
    </a>
  ),
}));

const BACKEND_ASPECT_RATIO = /^(16:9|9:16|1:1|21:9)$/;

function project(overrides: Record<string, unknown> = {}) {
  return {
    id: "proj_a",
    name: "Neon Horizon",
    description: "",
    aspect_ratio: "16:9",
    fps: 24,
    style_preset: "2d_anime_cinematic",
    language: "vi",
    output_profile: "1080p_h264",
    current_revision_num: 1,
    asset_count: 0,
    created_at: "2026-10-01T00:00:00Z",
    updated_at: "2026-10-01T00:00:00Z",
    last_activity_at: "2026-10-01T00:00:00Z",
    ...overrides,
  };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

interface Recorded {
  method: string;
  url: string;
  body: unknown;
}

function stubApi(
  options: { createStatus?: number; duplicateStatus?: number; createPending?: Promise<void> } = {},
) {
  const calls: Recorded[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ method, url, body });
      if (method === "POST" && url.endsWith("/api/v1/projects/proj_a/duplicate")) {
        if (options.duplicateStatus && options.duplicateStatus >= 400) {
          return json({ detail: "Original project not found." }, options.duplicateStatus);
        }
        return json(project({ id: "proj_copy", name: "Neon Horizon (Copy)" }), 201);
      }
      if (method === "POST" && url.endsWith("/api/v1/projects")) {
        if (options.createPending) await options.createPending;
        if (options.createStatus && options.createStatus >= 400) {
          return json({ detail: "Project name cannot be blank." }, options.createStatus);
        }
        return json(project({ id: "proj_new", name: "Glass Citadel" }), 201);
      }
      if (url.includes("/revisions")) return json([]);
      if (url.endsWith("/api/v1/projects")) return json([project()]);
      return json([]);
    }),
  );
  return calls;
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ProjectsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  useSessionStore.setState({ adminToken: "token" });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ProjectsPage", () => {
  it("only offers aspect ratios the backend accepts", async () => {
    stubApi();
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Dự án mới" }));

    const form = screen.getByRole("form", { name: "Tạo dự án mới" });
    const options = within(within(form).getByLabelText("Tỉ lệ khung hình (Aspect ratio)"))
      .getAllByRole("option")
      .map((option) => option.getAttribute("value"));
    expect(options).toEqual([...PROJECT_ASPECT_RATIO_OPTIONS]);
    for (const value of options) expect(value).toMatch(BACKEND_ASPECT_RATIO);
    expect(within(form).queryByRole("option", { name: "4k_h264" })).toBeNull();
    expect(within(form).getByText(/bước xuất chưa áp dụng cấu hình xuất/i)).toBeVisible();
  });

  it("creates a project with a valid body and points to the script as the first step", async () => {
    const calls = stubApi();
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Dự án mới" }));
    const form = screen.getByRole("form", { name: "Tạo dự án mới" });
    await userEvent.type(within(form).getByLabelText("Tên dự án"), "Glass Citadel");
    await userEvent.selectOptions(
      within(form).getByLabelText("Tỉ lệ khung hình (Aspect ratio)"),
      "21:9",
    );
    await userEvent.click(within(form).getByRole("button", { name: "Tạo dự án" }));

    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("Đã tạo dự án Glass Citadel (proj_new).");
    expect(within(status).getByRole("link", { name: /Bắt đầu với kịch bản/ })).toHaveAttribute(
      "href",
      "/projects/proj_new/script-studio",
    );

    const post = calls.find((call) => call.method === "POST" && call.url.endsWith("/projects"));
    expect(post?.body).toEqual({
      name: "Glass Citadel",
      description: "",
      aspect_ratio: "21:9",
      fps: 24,
      language: "vi",
      style_preset: "2d_anime_cinematic",
      output_profile: "1080p_h264",
    });
    expect((post?.body as { aspect_ratio: string }).aspect_ratio).toMatch(BACKEND_ASPECT_RATIO);
  });

  it("lists projects with the most recent work first, each opening inside the project", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        json([
          project({
            id: "proj_old",
            name: "Old Cut",
            updated_at: "2026-10-20T00:00:00Z",
            last_activity_at: "2026-10-20T00:00:00Z",
          }),
          // Settings last edited earlier, but its shots changed most recently.
          project({
            id: "proj_new",
            name: "New Cut",
            updated_at: "2026-09-01T00:00:00Z",
            last_activity_at: "2026-11-02T00:00:00Z",
          }),
        ]),
      ),
    );
    renderPage();

    const list = await screen.findByRole("region", { name: /Tất cả dự án/ });
    const opens = await within(list).findAllByRole("link", { name: /^Mở / });
    expect(opens[0]).toHaveAccessibleName("Mở New Cut");
    expect(opens[0]).toHaveAttribute("href", "/projects/proj_new/shot-board");
    expect(within(list).getByRole("link", { name: "Cài đặt Old Cut" })).toHaveAttribute(
      "href",
      "/projects/proj_old/settings",
    );
  });

  it("shows each project's first frame as its poster, and the aspect frame without one", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/api/v1/projects")) {
        return json([project(), project({ id: "proj_blank", name: "Blank" })]);
      }
      if (url.endsWith("/api/v1/projects/proj_a/shots")) {
        return json([
          {
            id: "s1",
            scene_id: "sc1",
            sequence_index: 1,
            selected_take_id: null,
            last_frame_asset_id: null,
            first_frame_asset_id: "ast_first",
          },
        ]);
      }
      if (url.endsWith("/api/v1/projects/proj_blank/shots")) return json([]);
      return new Response(new Blob(["png"], { type: "image/png" }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    renderPage();

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).includes("/api/v1/assets/ast_first/download"),
        ),
      ).toBe(true),
    );
    // Nothing else is downloaded for the project without a frame.
    expect(
      fetchMock.mock.calls.filter(([input]) => String(input).includes("/assets/")),
    ).toHaveLength(1);
  });

  it("shows a create mutation error inside the form", async () => {
    stubApi({ createStatus: 422 });
    renderPage();

    await userEvent.click(screen.getByRole("button", { name: "Dự án mới" }));
    const form = screen.getByRole("form", { name: "Tạo dự án mới" });
    await userEvent.type(within(form).getByLabelText("Tên dự án"), "X");
    await userEvent.click(within(form).getByRole("button", { name: "Tạo dự án" }));
    await waitFor(() =>
      expect(within(form).getByRole("alert")).toHaveTextContent(
        "Không thể tạo dự án: Project name cannot be blank.",
      ),
    );
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("keeps the create dialog open while the project is being created", async () => {
    let finish!: () => void;
    const calls = stubApi({ createPending: new Promise<void>((resolve) => (finish = resolve)) });
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Dự án mới" }));
    const form = screen.getByRole("form", { name: "Tạo dự án mới" });
    await userEvent.type(within(form).getByLabelText("Tên dự án"), "Glass Citadel");
    await userEvent.click(within(form).getByRole("button", { name: "Tạo dự án" }));

    // Escape and Cancel cannot close it, so the request cannot be orphaned and sent twice.
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("form", { name: "Tạo dự án mới" })).toBeInTheDocument();
    expect(within(form).getByRole("button", { name: "Hủy" })).toBeDisabled();

    finish();
    expect(await screen.findByRole("status")).toHaveTextContent(/Glass Citadel/);
    expect(screen.queryByRole("form", { name: "Tạo dự án mới" })).toBeNull();
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
  });
});
