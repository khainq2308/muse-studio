import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextEpisodeName } from "@/features/projects/episode";
import { ProjectSettingsPage } from "@/features/projects/pages/project-settings-page";
import { useSessionStore } from "@/lib/stores/session-store";

const navigate = vi.fn();

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigate,
  Link: ({
    children,
    params,
  }: {
    children: ReactNode;
    params?: { projectId: string; module: string };
  }) => <a href={params ? `/projects/${params.projectId}/${params.module}` : "/"}>{children}</a>,
}));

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
  options: { createStatus?: number; duplicateStatus?: number; referencesDropped?: number } = {},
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
        const includeContent = Boolean((body as { include_content?: boolean })?.include_content);
        return json(
          {
            ...project({ id: "proj_copy", name: "Neon Horizon (Copy)" }),
            include_content: includeContent,
            copied: includeContent
              ? {
                  story_bible_entries: 3,
                  script_revisions: 2,
                  scenes: 1,
                  shots: 4,
                  reference_assets: 2,
                  references_dropped: options.referencesDropped ?? 0,
                }
              : {
                  story_bible_entries: 0,
                  script_revisions: 0,
                  scenes: 0,
                  shots: 0,
                  reference_assets: 0,
                  references_dropped: 0,
                },
          },
          201,
        );
      }
      if (method === "POST" && url.endsWith("/api/v1/projects")) {
        if (options.createStatus && options.createStatus >= 400) {
          return json({ detail: "Project name cannot be blank." }, options.createStatus);
        }
        return json(project({ id: "proj_new", name: "Glass Citadel" }), 201);
      }
      if (method === "PATCH" && url.endsWith("/api/v1/projects/proj_a")) {
        return json(project(body as Record<string, unknown>));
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
      <ProjectSettingsPage projectId="proj_a" />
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

describe("ProjectSettingsPage", () => {
  it("shows the project profile without workspace-level project creation", async () => {
    stubApi();
    renderPage();

    expect(
      await screen.findByRole("region", { name: "Hồ sơ dự án đang hoạt động" }),
    ).toHaveTextContent("Neon Horizon");
    expect(screen.queryByRole("button", { name: "Dự án mới" })).toBeNull();
  });

  it("states that duplication copies only project settings", async () => {
    stubApi();
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Nhân bản cài đặt" }));

    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("Đã nhân bản cài đặt dự án thành Neon Horizon (Copy)");
    expect(status).toHaveTextContent(
      "Chỉ sao chép cấu hình cài đặt; Story Bible, các shot và asset không được sao chép.",
    );
    expect(status).not.toHaveTextContent(/cloned Story Bible/i);
  });

  it("keeps the settings-only duplicate request body-less", async () => {
    const calls = stubApi();
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Nhân bản cài đặt" }));
    await screen.findByRole("status");
    expect(calls.filter((call) => call.url.endsWith("/duplicate")).map((c) => c.body)).toEqual([
      undefined,
    ]);
  });

  it("duplicates with content and reports what was copied and what was not", async () => {
    const calls = stubApi();
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Nhân bản kèm nội dung" }));

    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("Đã nhân bản dự án kèm nội dung thành Neon Horizon (Copy)");
    expect(status).toHaveTextContent(
      "3 mục Story Bible, 2 revision kịch bản, 1 scene, 4 shot, 2 ảnh tham chiếu",
    );
    expect(status).toHaveTextContent(
      "Take, media đã sinh, tác vụ, bản xuất, timeline và workflow không được sao chép.",
    );
    expect(status).not.toHaveTextContent("Chỉ sao chép cấu hình cài đặt");
    expect(calls.filter((call) => call.url.endsWith("/duplicate")).map((c) => c.body)).toEqual([
      { include_content: true, story_bible_only: false },
    ]);
  });

  it("warns when referenced images could not be copied", async () => {
    stubApi({ referencesDropped: 2 });
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Nhân bản kèm nội dung" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "2 ảnh tham chiếu không sao chép được (không thuộc dự án, thiếu file hoặc không phải ảnh); bản sao không còn tham chiếu tới chúng.",
    );
  });

  it("shows a duplicate mutation error", async () => {
    stubApi({ duplicateStatus: 404 });
    renderPage();

    await userEvent.click(screen.getByRole("button", { name: "Nhân bản cài đặt" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Không thể nhân bản dự án: Original project not found.",
    );
  });

  it("edits the profile and sends only the changed settings, warning about existing media", async () => {
    const calls = stubApi();
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole("button", { name: "Sửa cài đặt" }));
    const form = screen.getByTestId("project-profile-form");
    expect(screen.getByRole("button", { name: "Lưu cài đặt" })).toBeDisabled();
    await user.selectOptions(screen.getByLabelText("Tỉ lệ khung hình (Aspect ratio)"), "9:16");
    await user.selectOptions(screen.getByLabelText("Tốc độ khung hình (Frame rate)"), "30");
    expect(form).toHaveTextContent("giữ tỉ lệ, fps và phong cách cũ");
    await user.click(screen.getByRole("button", { name: "Lưu cài đặt" }));
    await vi.waitFor(() =>
      expect(calls.filter((call) => call.method === "PATCH")).toEqual([
        {
          method: "PATCH",
          url: expect.stringMatching(/\/api\/v1\/projects\/proj_a$/),
          body: { aspect_ratio: "9:16", fps: 30 },
        },
      ]),
    );
    expect(await screen.findByRole("button", { name: "Sửa cài đặt" })).toBeInTheDocument();
  });

  it("starts a new episode that keeps the Story Bible and opens its script import", async () => {
    const calls = stubApi();
    renderPage();
    await screen.findByRole("region", { name: "Hồ sơ dự án đang hoạt động" });
    await userEvent.click(screen.getByRole("button", { name: "Tạo tập mới" }));

    const dialog = await screen.findByTestId("new-episode-dialog");
    const name = within(dialog).getByLabelText("Tên tập");
    expect(name).toHaveValue("Neon Horizon – Tập 2");
    expect(within(dialog).getByRole("region", { name: "Giữ lại" })).toHaveTextContent(
      "Ảnh tham chiếu và ảnh style",
    );
    await userEvent.clear(name);
    await userEvent.type(name, "Neon Horizon – Tập 7");
    await userEvent.click(within(dialog).getByRole("button", { name: "Tạo tập" }));

    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith({
        to: "/projects/$projectId/$module",
        params: { projectId: "proj_copy", module: "script-studio" },
        search: { view: "import" },
      }),
    );
    expect(calls.filter((call) => call.url.endsWith("/duplicate")).map((c) => c.body)).toEqual([
      { include_content: false, story_bible_only: true, name: "Neon Horizon – Tập 7" },
    ]);
  });
});

describe("nextEpisodeName", () => {
  it("counts up an episode number and starts at 2 otherwise", () => {
    expect(nextEpisodeName("Conan – Tập 2", "Tập")).toBe("Conan – Tập 3");
    expect(nextEpisodeName("Neon Episode 9", "Episode")).toBe("Neon Episode 10");
    expect(nextEpisodeName("Conan TV (v3)", "Tập")).toBe("Conan TV (v3) – Tập 2");
  });
});
