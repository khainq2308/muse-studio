import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: unknown }) => <a href="/">{children as string}</a>,
}));

import {
  makeComparison,
  makeConnection,
  makeFlagResult,
  makeSelection,
  makeShot,
  makeQueueTask,
  makeTake,
  makeTaskPage,
} from "@/features/shot-board/test-fixtures";
import { useComposerDraftStore } from "@/features/shot-board/composer-draft-store";
import { useGenerationSettingsStore } from "@/features/shot-board/generation-settings-store";
import { chooseConnection } from "@/features/shot-board/test-actions";
import { ShotBoardHarness } from "@/features/shot-board/test-harness";
import { useSessionStore } from "@/lib/stores/session-store";

// Exercises the real hooks, API client and object-URL lifecycle; only fetch and the
// URL.createObjectURL/revokeObjectURL statics are stubbed.

interface RecordedRequest {
  method: string;
  pathname: string;
  search: string;
  token: string | null;
  body: unknown;
}

type Handler = (
  request: RecordedRequest,
) => { status: number; body: unknown } | Response | undefined;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function binary(type: string): Response {
  return new Response(new Uint8Array([1, 2, 3, 4]), {
    status: 200,
    headers: { "content-type": type, "content-length": "4" },
  });
}

function stubApi(handler: Handler) {
  const requests: RecordedRequest[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      const request: RecordedRequest = {
        method: init?.method ?? "GET",
        pathname: url.pathname,
        search: url.search,
        token: new Headers(init?.headers).get("X-Studio-Admin-Token"),
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      };
      requests.push(request);
      const handled = handler(request);
      // The board polls the project's recent tasks; default to an empty page (the real shape)
      // unless the test answers that request itself.
      const response =
        request.method === "GET" &&
        request.pathname === "/api/v1/queue/tasks" &&
        (!handled || (!(handled instanceof Response) && Array.isArray(handled.body)))
          ? { status: 200, body: makeTaskPage() }
          : handled;
      if (!response) return json(404, { detail: "Not mocked", category: "not_found" });
      if (response instanceof Response) return response;
      return json(response.status, response.body);
    }),
  );
  return requests;
}

function stubObjectUrls() {
  let next = 0;
  const create = vi.fn<(object: Blob | MediaSource) => string>(() => `blob:media-${++next}`);
  const revoke = vi.fn<(url: string) => void>();
  const NativeURL = globalThis.URL;
  vi.stubGlobal(
    "URL",
    class extends NativeURL {
      static createObjectURL = create;
      static revokeObjectURL = revoke;
    },
  );
  return { create, revoke };
}

const shots = [
  makeShot({ id: "shot-1", sequence_index: 1, title: "Hero enters", next_shot_id: "shot-2" }),
  makeShot({
    id: "shot-2",
    sequence_index: 2,
    title: "Chase",
    continuity_mode: "frame_chain",
    previous_shot_id: "shot-1",
  }),
];

const takeOne = makeTake({
  id: "take-1",
  take_number: 1,
  asset_id: "video-1",
  first_frame_asset_id: "frame-1-first",
  last_frame_asset_id: "frame-1-last",
  is_selected: true,
  created_at: "2026-10-23T10:15:30Z",
});
const takeTwo = makeTake({
  id: "take-2",
  take_number: 2,
  task_id: "task-2",
  asset_id: "video-2",
  model_id: "muse-video-v2",
  prompt_hash: "hash-2",
  last_frame_asset_id: "frame-2-last",
  continuity_flagged: true,
  director_notes: "Scarf switches shoulders.",
  created_at: "2026-10-23T10:20:00Z",
});

function baseHandler(extra?: Handler): Handler {
  return (request) => {
    const custom = extra?.(request);
    if (custom) return custom;
    const { method, pathname } = request;
    if (pathname === "/api/v1/projects/project-1/shots") return { status: 200, body: shots };
    if (pathname === "/api/v1/connections") return { status: 200, body: [makeConnection()] };
    if (method === "GET" && pathname === "/api/v1/queue/shots/shot-1/takes") {
      return { status: 200, body: [takeTwo, takeOne] };
    }
    if (method === "GET" && pathname === "/api/v1/queue/shots/shot-2/takes") {
      return { status: 200, body: [] };
    }
    if (pathname.startsWith("/api/v1/assets/frame-")) return binary("image/png");
    if (pathname.startsWith("/api/v1/assets/video-")) return binary("video/mp4");
    return undefined;
  };
}

function mount() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <ShotBoardHarness projectId="project-1" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  useGenerationSettingsStore.setState({ byProject: {} });
  useComposerDraftStore.setState({ drafts: {} });
  useSessionStore.getState().setAdminToken("test-token");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useSessionStore.getState().clearAdminToken();
});

/** Opens the shot from the navigator; its takes are on the stage under the viewer. */
async function openReview(shotLabel: string) {
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: shotLabel }));
  return user;
}

/** Shows a take in the viewer and its detail card. */
async function focusTake(user: ReturnType<typeof userEvent.setup>, label: string) {
  await user.click(await screen.findByRole("button", { name: `Xem ${label}` }));
  return screen.findByTestId(/^take-detail-/);
}

describe("Shot Board take review", () => {
  it("lists takes with badges, notes and authenticated frame thumbnails, revoking URLs when the tab closes", async () => {
    const { create, revoke } = stubObjectUrls();
    const requests = stubApi(baseHandler());
    mount();

    const user = await openReview("Shot 1 · Hero enters");
    const panel = await screen.findByTestId("shot-take-review-shot-1");
    const strip = await within(panel).findByRole("list", { name: "Các take" });
    await within(strip).findByTestId("take-take-1");
    expect(
      within(strip)
        .getAllByRole("listitem")
        .map((item) => item.getAttribute("data-testid"))
        .filter(Boolean),
    ).toEqual(["take-take-1", "take-take-2"]);
    // A/B checkboxes only appear in compare mode; the "+" tile starts a new take.
    expect(within(strip).queryByRole("checkbox")).not.toBeInTheDocument();
    expect(within(strip).getByRole("button", { name: "Sinh take mới" })).toBeEnabled();

    // The selected take opens in the viewer and the detail bar.
    const first = within(panel).getByTestId("take-detail-take-1");
    expect(within(panel).getByRole("button", { name: "Xem Take 1" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(within(first).getByTestId("take-selected-badge")).toHaveTextContent("Đã chọn");
    // An already selected take offers no Select action.
    expect(within(first).queryByRole("button", { name: "Chọn Take 1" })).not.toBeInTheDocument();
    // Provenance lives in the info popover.
    expect(screen.queryByTestId("take-info-take-1")).not.toBeInTheDocument();
    await user.click(within(first).getByRole("button", { name: "Thông tin Take 1" }));
    const firstInfo = await screen.findByTestId("take-info-take-1");
    expect(within(firstInfo).getByTestId("take-created-at")).toHaveAttribute(
      "datetime",
      "2026-10-23T10:15:30.000Z",
    );
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("take-info-take-1")).not.toBeInTheDocument());

    // Strip tiles show each take's last frame as a decorative still (the tile button names the
    // take), downloaded with the admin token.
    const thumb = await within(within(strip).getByTestId("take-take-1")).findByTestId(
      "take-media-cover",
    );
    expect(thumb.getAttribute("src")).toMatch(/^blob:media-/);
    expect(thumb.parentElement).toHaveAttribute("data-asset-id", "frame-1-last");
    const frameRequest = requests.find(
      (request) => request.pathname === "/api/v1/assets/frame-1-last/download",
    );
    expect(frameRequest?.token).toBe("test-token");
    const secondThumb = await within(within(strip).getByTestId("take-take-2")).findByTestId(
      "take-media-cover",
    );
    expect(secondThumb.parentElement).toHaveAttribute("data-asset-id", "frame-2-last");
    // Videos are not downloaded for the strip or the viewer; only frames are.
    expect(requests.some((request) => request.pathname.startsWith("/api/v1/assets/video-"))).toBe(
      false,
    );

    // Play shows the take's video in the viewer.
    await user.click(within(first).getByRole("button", { name: "Xem trước Take 1" }));
    const video = await within(screen.getByTestId("shot-viewer")).findByLabelText(
      "Media của Take 1",
    );
    expect(video.tagName).toBe("VIDEO");
    expect(create.mock.calls.some(([blob]) => (blob as Blob).type === "video/mp4")).toBe(true);
    const videoUrl = video.getAttribute("src");

    // Another take returns the viewer to a still and releases the video.
    const second = await focusTake(user, "Take 2");
    expect(second).toHaveAttribute("data-testid", "take-detail-take-2");
    await waitFor(() => expect(revoke.mock.calls.map(([url]) => url)).toContain(videoUrl));
    expect(within(second).getByTestId("take-continuity-badge")).toHaveTextContent(
      "Đã gắn cờ nối cảnh",
    );
    expect(within(second).getByTestId("take-notes")).toHaveTextContent("Scarf switches shoulders.");
    expect(within(second).getByRole("button", { name: "Chọn Take 2" })).toBeEnabled();
    await user.click(within(second).getByRole("button", { name: "Thông tin Take 2" }));
    const secondInfo = await screen.findByTestId("take-info-take-2");
    expect(within(secondInfo).getByTestId("take-created-at")).toHaveAttribute(
      "datetime",
      "2026-10-23T10:20:00.000Z",
    );
    expect(secondInfo).toHaveTextContent("muse-video-v2");
    expect(secondInfo).toHaveTextContent("task-2");
    await user.keyboard("{Escape}");

    const created = create.mock.results.map((result) => result.value as string);
    // Opening another shot unmounts this shot's takes and releases every object URL they created.
    await user.click(screen.getByRole("button", { name: "Shot 2 · Chase" }));
    expect(screen.queryByTestId("shot-take-review-shot-1")).not.toBeInTheDocument();
    await waitFor(() =>
      expect(new Set(revoke.mock.calls.map(([url]) => url))).toEqual(new Set(created)),
    );
  });

  it("shows the focused take's last frame in the viewer and downloads its video only on Play", async () => {
    const { revoke } = stubObjectUrls();
    const requests = stubApi(baseHandler());
    mount();
    const user = await openReview("Shot 1 · Hero enters");

    const viewer = await screen.findByTestId("shot-viewer");
    const still = await within(viewer).findByRole("img", {
      name: "Trình xem: frame cuối của Take 1",
    });
    expect(still.getAttribute("src")).toMatch(/^blob:media-/);
    expect(requests.some((request) => request.pathname.startsWith("/api/v1/assets/video-"))).toBe(
      false,
    );

    await user.click(screen.getByRole("button", { name: "Xem trước Take 1" }));
    const video = await within(viewer).findByLabelText("Media của Take 1");
    expect(video.tagName).toBe("VIDEO");
    expect(
      requests.filter((request) => request.pathname === "/api/v1/assets/video-1/download"),
    ).toHaveLength(1);
    const videoUrl = video.getAttribute("src");

    await user.click(screen.getByRole("button", { name: "Ẩn Take 1" }));
    expect(
      await within(viewer).findByRole("img", { name: "Trình xem: frame cuối của Take 1" }),
    ).toBeInTheDocument();
    await waitFor(() => expect(revoke.mock.calls.map(([url]) => url)).toContain(videoUrl));
  });

  it("shows the empty state and the auth error state", async () => {
    stubObjectUrls();
    stubApi(
      baseHandler(({ pathname }) =>
        pathname === "/api/v1/queue/shots/shot-1/takes"
          ? { status: 401, body: { detail: "Invalid admin token" } }
          : undefined,
      ),
    );
    mount();

    await openReview("Shot 2 · Chase");
    const empty = await screen.findByTestId("shot-take-review-shot-2");
    expect(
      await within(empty).findByText("Bấm Sinh take để tạo take đầu tiên cho shot này."),
    ).toBeInTheDocument();
    // With fewer than two takes there is nothing to compare.
    expect(within(empty).queryByRole("button", { name: "So sánh A/B" })).not.toBeInTheDocument();

    await openReview("Shot 1 · Hero enters");
    const panel = await screen.findByTestId("shot-take-review-shot-1");
    expect(await within(panel).findByRole("alert")).toHaveTextContent(
      "Token quản trị cấu hình bị từ chối khi đọc danh sách take. Hãy cập nhật token và kết nối lại.",
    );
  });

  it("shows a shot's first frame in the viewer before it has any take", async () => {
    stubObjectUrls();
    const withFirstFrame = shots.map((shot) =>
      shot.id === "shot-2" ? { ...shot, first_frame_asset_id: "frame-2-first" } : shot,
    );
    const requests = stubApi(
      baseHandler(({ pathname }) =>
        pathname === "/api/v1/projects/project-1/shots"
          ? { status: 200, body: withFirstFrame }
          : undefined,
      ),
    );
    mount();

    await openReview("Shot 2 · Chase");
    const viewer = await screen.findByTestId("shot-viewer");
    const still = await within(viewer).findByRole("img", {
      name: "Trình xem: khung đầu của Shot 2 · Chase",
    });
    expect(still.getAttribute("src")).toMatch(/^blob:media-/);
    expect(within(viewer).getByTestId("shot-viewer-first-frame")).toHaveTextContent(
      "Khung đầu · chưa có take",
    );
    expect(viewer).not.toHaveClass("hatch");
    expect(
      requests.some((request) => request.pathname === "/api/v1/assets/frame-2-first/download"),
    ).toBe(true);
  });

  it.each(["queued", "running", "awaiting_input"] as const)(
    "hides the first-take hint while a %s task exists for a shot without takes",
    async (state) => {
      stubObjectUrls();
      stubApi(
        baseHandler(({ method, pathname }) =>
          method === "GET" && pathname === "/api/v1/queue/tasks"
            ? {
                status: 200,
                body: makeTaskPage([makeQueueTask({ id: "t-2", shot_id: "shot-2", state })]),
              }
            : undefined,
        ),
      );
      mount();

      await openReview("Shot 2 · Chase");
      const review = await screen.findByTestId("shot-take-review-shot-2");
      expect(await within(review).findByLabelText("T1 đang sinh")).toBeInTheDocument();
      expect(
        within(review).queryByText("Bấm Sinh take để tạo take đầu tiên cho shot này."),
      ).not.toBeInTheDocument();
    },
  );

  it("shows the first-take hint again when the only task failed", async () => {
    stubObjectUrls();
    stubApi(
      baseHandler(({ method, pathname }) =>
        method === "GET" && pathname === "/api/v1/queue/tasks"
          ? {
              status: 200,
              body: makeTaskPage([
                makeQueueTask({ id: "t-2", shot_id: "shot-2", state: "failed" }),
              ]),
            }
          : undefined,
      ),
    );
    mount();

    await openReview("Shot 2 · Chase");
    const review = await screen.findByTestId("shot-take-review-shot-2");
    expect(
      await within(review).findByText("Bấm Sinh take để tạo take đầu tiên cho shot này."),
    ).toBeInTheDocument();
  });

  it("compares two takes side by side and selects one, refreshing shots and reporting downstream shots", async () => {
    stubObjectUrls();
    const requests = stubApi(
      baseHandler(({ method, pathname }) => {
        if (pathname === "/api/v1/projects/project-1/shots/shot-1/compare-takes") {
          return { status: 200, body: makeComparison(takeOne, takeTwo) };
        }
        if (method === "POST" && pathname === "/api/v1/queue/shots/shot-1/takes/take-2/select") {
          return {
            status: 200,
            body: makeSelection({
              selected_take_id: "take-2",
              last_frame_asset_id: "frame-2-last",
              propagated_downstream_shots: ["shot-2"],
            }),
          };
        }
        return undefined;
      }),
    );
    mount();

    const user = await openReview("Shot 1 · Hero enters");
    const panel = await screen.findByTestId("shot-take-review-shot-1");
    await within(panel).findByTestId("take-take-1");
    const compareButton = within(panel).getByRole("button", { name: "So sánh A/B" });
    expect(compareButton).toHaveAttribute("aria-pressed", "false");
    expect(within(panel).queryByRole("checkbox")).not.toBeInTheDocument();
    await user.click(compareButton);
    expect(compareButton).toHaveAttribute("aria-pressed", "true");
    expect(within(panel).getByText(/Chọn hai take để so sánh \(0\/2\)/)).toBeInTheDocument();
    await user.click(within(panel).getByRole("checkbox", { name: "So sánh Take 1" }));
    expect(compareButton).toHaveAccessibleName("So sánh A/B");
    await user.click(within(panel).getByRole("checkbox", { name: "So sánh Take 2" }));
    expect(within(panel).getByText("A: Take 1 · B: Take 2")).toBeInTheDocument();
    // With two picked, the same button opens the compare; nothing is fetched before.
    expect(requests.some((request) => request.pathname.endsWith("/compare-takes"))).toBe(false);
    expect(compareButton).toHaveAccessibleName("Mở so sánh");
    await user.click(compareButton);

    const dialog = await screen.findByRole("dialog");
    const compare = await within(dialog).findByTestId("take-compare");
    expect(
      within(compare).getByRole("heading", { name: /So sánh A\/B: Take 1 và Take 2/ }),
    ).toHaveFocus();
    expect(within(compare).getByTestId("compare-same-model")).toHaveTextContent("Khác model");
    expect(within(compare).getByTestId("compare-same-prompt")).toHaveTextContent("Khác prompt");
    expect(requests.find((request) => request.pathname.endsWith("/compare-takes"))?.search).toBe(
      "?take_a_id=take-1&take_b_id=take-2",
    );
    expect(
      within(within(compare).getByTestId("compare-side-A")).getByRole("button", {
        name: "Đã chọn Take 1",
      }),
    ).toBeDisabled();

    const shotLoadsBefore = requests.filter((r) => r.pathname.endsWith("/project-1/shots")).length;
    await user.click(within(compare).getByRole("button", { name: "Chọn Take 2 (bên B)" }));

    const result = await within(panel).findByTestId("take-selection-result");
    expect(result).toHaveTextContent("Đã chọn Take 2.");
    expect(result).toHaveTextContent("frame-2-last");
    expect(within(result).getByTestId("take-selection-downstream")).toHaveTextContent(
      "Shot 2 · Chase",
    );
    await waitFor(() =>
      expect(
        requests.filter((r) => r.pathname.endsWith("/project-1/shots")).length,
      ).toBeGreaterThan(shotLoadsBefore),
    );
    expect(requests.filter((r) => r.method === "POST").map((r) => [r.pathname, r.body])).toEqual([
      ["/api/v1/queue/shots/shot-1/takes/take-2/select", undefined],
    ]);
  });

  it("flags continuity with regenerate after a quota confirmation and links the new task", async () => {
    stubObjectUrls();
    let flagCalls = 0;
    const requests = stubApi(
      baseHandler(({ method, pathname }) => {
        if (
          method === "POST" &&
          pathname === "/api/v1/projects/project-1/shots/shot-1/takes/take-1/flag-continuity"
        ) {
          flagCalls += 1;
          return flagCalls === 1
            ? { status: 422, body: { detail: "Shot has Prompt Linter blockers." } }
            : {
                status: 200,
                body: makeFlagResult({
                  director_notes: "Lamp is missing.",
                  regenerated_task_id: "task-regen-1",
                }),
              };
        }
        return undefined;
      }),
    );
    mount();

    const user = userEvent.setup();
    await chooseConnection(user, "conn-mock");
    await openReview("Shot 1 · Hero enters");
    const panel = await screen.findByTestId("shot-take-review-shot-1");
    await within(panel).findAllByRole("listitem");
    await user.click(within(panel).getByRole("button", { name: "Gắn cờ nối cảnh cho Take 1" }));

    const form = within(panel).getByTestId("continuity-flag-form-take-1");
    const notes = within(form).getByLabelText("Ghi chú của đạo diễn");
    expect(notes).toHaveFocus();
    await user.click(within(form).getByRole("button", { name: "Gắn cờ nối cảnh" }));
    expect(within(form).getByText(/Hãy mô tả vấn đề nối cảnh/)).toBeInTheDocument();

    await user.type(notes, "Lamp is missing.");
    await user.click(within(form).getByRole("checkbox", { name: "Sinh lại shot này ngay" }));
    await user.click(within(form).getByRole("button", { name: "Gắn cờ và sinh lại" }));

    const confirm = screen.getByRole("alertdialog");
    expect(confirm).toHaveTextContent("Nhà cung cấp mock (không tốn chi phí nhà cung cấp)");
    expect(confirm).toHaveTextContent("muse-video-mock-v1");
    await user.click(within(confirm).getByRole("button", { name: "Xác nhận và sinh lại" }));

    expect(await within(form).findByRole("alert")).toHaveTextContent(
      "Yêu cầu sinh lại bị từ chối: Shot has Prompt Linter blockers. Cờ nối cảnh có thể đã được lưu",
    );

    await user.click(within(form).getByRole("button", { name: "Gắn cờ và sinh lại" }));
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Xác nhận và sinh lại",
      }),
    );

    const result = await within(panel).findByTestId("take-flag-result");
    expect(result).toHaveTextContent("Đã lưu cờ nối cảnh cho Take 1.");
    expect(within(result).getByTestId("regenerated-task-id")).toHaveTextContent("task-regen-1");
    expect(
      within(result).getByText("Theo dõi việc sinh lại trong Hàng đợi sinh media"),
    ).toBeInTheDocument();
    expect(within(panel).queryByTestId("continuity-flag-form-take-1")).not.toBeInTheDocument();

    const flags = requests.filter((request) => request.pathname.endsWith("/flag-continuity"));
    expect(flags.map((request) => request.body)).toEqual([
      {
        continuity_flagged: true,
        director_notes: "Lamp is missing.",
        regenerate_now: true,
        connection_id: "conn-mock",
        model_id: "muse-video-mock-v1",
      },
      {
        continuity_flagged: true,
        director_notes: "Lamp is missing.",
        regenerate_now: true,
        connection_id: "conn-mock",
        model_id: "muse-video-mock-v1",
      },
    ]);
  });

  it("keeps the continuity form and its notes in view until it is closed", async () => {
    stubObjectUrls();
    stubApi(baseHandler());
    mount();
    const user = await openReview("Shot 1 · Hero enters");

    await focusTake(user, "Take 2");
    await user.click(screen.getByRole("button", { name: "Sửa cờ nối cảnh của Take 2" }));
    const form = screen.getByTestId("continuity-flag-form-take-2");
    await user.type(within(form).getByLabelText("Ghi chú của đạo diễn"), "Hat changes colour.");

    // Other takes cannot replace the take whose form is open.
    expect(screen.getByRole("button", { name: "Xem Take 1" })).toBeDisabled();
    expect(within(form).getByLabelText("Ghi chú của đạo diễn")).toHaveValue(
      "Scarf switches shoulders.Hat changes colour.",
    );

    await user.click(within(form).getByRole("button", { name: "Hủy" }));
    expect(screen.getByRole("button", { name: "Xem Take 1" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Sửa cờ nối cảnh của Take 2" })).toHaveFocus();
  });

  it("disables regenerate until Generation settings has a connection and flags without it", async () => {
    stubObjectUrls();
    const requests = stubApi(
      baseHandler(({ method, pathname }) =>
        method === "POST" && pathname.endsWith("/takes/take-1/flag-continuity")
          ? { status: 200, body: makeFlagResult({ director_notes: "Wrong prop." }) }
          : method === "GET" && pathname === "/api/v1/queue/shots/shot-1/takes"
            ? {
                status: 200,
                body: [{ ...takeOne, model_id: "studio-custom-video-v3" }, takeTwo],
              }
            : pathname === "/api/v1/connections"
              ? // Two connections, so nothing is chosen until the user picks one.
                {
                  status: 200,
                  body: [
                    makeConnection(),
                    makeConnection({
                      id: "conn-live",
                      name: "Live gateway",
                      provider_type: "muse2api",
                    }),
                  ],
                }
              : undefined,
      ),
    );
    mount();

    const user = await openReview("Shot 1 · Hero enters");
    const panel = await screen.findByTestId("shot-take-review-shot-1");
    await within(panel).findAllByRole("listitem");
    await user.click(within(panel).getByRole("button", { name: "Gắn cờ nối cảnh cho Take 1" }));
    const form = within(panel).getByTestId("continuity-flag-form-take-1");
    expect(within(form).getByRole("checkbox", { name: "Sinh lại shot này ngay" })).toBeDisabled();
    expect(form).toHaveTextContent("Chọn một kết nối nhà cung cấp để sinh take.");

    await user.type(within(form).getByLabelText("Ghi chú của đạo diễn"), "Wrong prop.");
    await user.click(within(form).getByRole("button", { name: "Gắn cờ nối cảnh" }));

    const result = await within(panel).findByTestId("take-flag-result");
    expect(result).not.toHaveTextContent("Đã đưa việc sinh lại vào hàng đợi");
    expect(requests.find((request) => request.pathname.endsWith("/flag-continuity"))?.body).toEqual(
      {
        continuity_flagged: true,
        director_notes: "Wrong prop.",
        regenerate_now: false,
        // The take's own model, not the server default `muse-video-mock-v1`.
        model_id: "studio-custom-video-v3",
      },
    );
    // A saved flag closes the form and returns focus to the take's flag button.
    expect(within(panel).getByRole("button", { name: "Gắn cờ nối cảnh cho Take 1" })).toHaveFocus();
  });
});

describe("Predecessor order warning", () => {
  it("warns in the shot panel and in the edit panel without blocking the save", async () => {
    stubObjectUrls();
    const outOfOrder = [
      makeShot({
        id: "shot-1",
        sequence_index: 1,
        title: "Hero enters",
        previous_shot_id: "shot-2",
      }),
      makeShot({ id: "shot-2", sequence_index: 2, title: "Chase" }),
      makeShot({ id: "shot-3", sequence_index: 3, title: "Exit" }),
      makeShot({
        id: "shot-4",
        scene_id: "scene-0",
        sequence_index: 0,
        title: "Prologue",
        previous_shot_id: "shot-3",
      }),
    ];
    const requests = stubApi(({ method, pathname }) => {
      if (pathname === "/api/v1/projects/project-1/shots" && method === "GET") {
        return { status: 200, body: outOfOrder };
      }
      if (pathname === "/api/v1/connections") return { status: 200, body: [] };
      if (method === "PATCH") {
        return {
          status: 200,
          body: {
            id: "shot-2",
            prompt_final: "p",
            prompt_hash: "h",
            lint_report: [],
            approval_state: "draft",
            generation_state: "not_started",
          },
        };
      }
      return undefined;
    });
    mount();

    // shot-4 (#0) is first in the navigator and opens by default. It points at a later shot of
    // another scene: the backend only links shots within a scene, so no order warning is shown.
    const prologue = await screen.findByTestId("shot-workspace-shot-4");
    expect(within(prologue).queryByTestId("shot-predecessor-warning")).not.toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Shot 1 · Hero enters" }));
    const first = await screen.findByTestId("shot-workspace-shot-1");
    expect(within(first).getByTestId("shot-predecessor-warning")).toHaveTextContent(
      "Shot liền trước nằm sau shot này trong thứ tự: Shot 2 · Chase là #2; shot này là #1.",
    );
    await user.click(screen.getByRole("button", { name: "Shot 2 · Chase" }));
    expect(
      within(await screen.findByTestId("shot-workspace-shot-2")).queryByTestId(
        "shot-predecessor-warning",
      ),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Chi tiết" }));
    await user.click(screen.getByRole("button", { name: "Chỉnh sửa Shot 2 · Chase" }));
    const panel = screen.getByTestId("shot-edit-panel-shot-2");
    const previous = within(panel).getByLabelText("Shot trước (cùng scene)");
    await user.selectOptions(previous, "shot-1");
    expect(within(panel).queryByTestId("edit-predecessor-warning")).not.toBeInTheDocument();
    await user.selectOptions(previous, "shot-3");
    expect(within(panel).getByTestId("edit-predecessor-warning")).toHaveTextContent(
      "Shot liền trước nằm sau shot này trong thứ tự (Shot 3 · Exit là #3; shot này là #2). Bạn vẫn có thể lưu.",
    );

    const save = within(panel).getByRole("button", { name: "Lưu shot" });
    expect(save).toBeEnabled();
    await user.click(save);
    await waitFor(() =>
      expect(requests.find((request) => request.method === "PATCH")?.body).toEqual({
        previous_shot_id: "shot-3",
      }),
    );
  });
});

describe("Take review: uncertain outcomes, focus and sessions", () => {
  it("reports an unknown outcome when a regenerate request times out, without inviting a retry", async () => {
    stubObjectUrls();
    const requests = stubApi(
      baseHandler(({ method, pathname }) =>
        method === "POST" && pathname.endsWith("/takes/take-1/flag-continuity")
          ? { status: 504, body: { detail: "Gateway timeout" } }
          : undefined,
      ),
    );
    mount();

    const user = userEvent.setup();
    await chooseConnection(user, "conn-mock");
    await openReview("Shot 1 · Hero enters");
    const panel = await screen.findByTestId("shot-take-review-shot-1");
    await within(panel).findAllByRole("listitem");
    await user.click(within(panel).getByRole("button", { name: "Gắn cờ nối cảnh cho Take 1" }));
    const form = within(panel).getByTestId("continuity-flag-form-take-1");
    await user.type(within(form).getByLabelText("Ghi chú của đạo diễn"), "Lamp is missing.");
    await user.click(within(form).getByRole("checkbox", { name: "Sinh lại shot này ngay" }));
    await user.click(within(form).getByRole("button", { name: "Gắn cờ và sinh lại" }));
    await user.click(screen.getByRole("button", { name: "Xác nhận và sinh lại" }));

    const alert = await within(form).findByRole("alert");
    expect(alert).toHaveAttribute("data-outcome-unknown", "true");
    expect(alert).toHaveTextContent(
      "Kết quả chưa xác định: cờ nối cảnh và tác vụ sinh lại có thể đã được tạo.",
    );
    expect(alert).not.toHaveTextContent(/chưa lưu/i);
    expect(within(alert).getByText("Kiểm tra Hàng đợi sinh media")).toBeInTheDocument();

    const takeLoads = () =>
      requests.filter((request) => request.pathname === "/api/v1/queue/shots/shot-1/takes").length;
    const before = takeLoads();
    await user.click(within(alert).getByRole("button", { name: "Làm mới các take" }));
    await waitFor(() => expect(takeLoads()).toBeGreaterThan(before));
    expect(requests.filter((request) => request.method === "POST")).toHaveLength(1);
  });

  it("treats a network failure of a regenerate request as an unknown outcome", async () => {
    stubObjectUrls();
    stubApi(baseHandler());
    const fetchMock = vi.mocked(fetch);
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (init?.method === "POST") throw new TypeError("Failed to fetch");
      return original(input, init);
    });
    mount();

    const user = userEvent.setup();
    await chooseConnection(user, "conn-mock");
    await openReview("Shot 1 · Hero enters");
    const panel = await screen.findByTestId("shot-take-review-shot-1");
    await within(panel).findAllByRole("listitem");
    await user.click(within(panel).getByRole("button", { name: "Gắn cờ nối cảnh cho Take 1" }));
    const form = within(panel).getByTestId("continuity-flag-form-take-1");
    await user.type(within(form).getByLabelText("Ghi chú của đạo diễn"), "Lamp is missing.");
    await user.click(within(form).getByRole("checkbox", { name: "Sinh lại shot này ngay" }));
    await user.click(within(form).getByRole("button", { name: "Gắn cờ và sinh lại" }));
    await user.click(screen.getByRole("button", { name: "Xác nhận và sinh lại" }));

    expect(await within(form).findByRole("alert")).toHaveAttribute("data-outcome-unknown", "true");
  });

  it("closes the compare with Esc, returns focus, and swaps A/B without refetching", async () => {
    stubObjectUrls();
    const requests = stubApi(
      baseHandler(({ pathname }) =>
        pathname === "/api/v1/projects/project-1/shots/shot-1/compare-takes"
          ? { status: 200, body: makeComparison(takeOne, takeTwo) }
          : undefined,
      ),
    );
    mount();

    const user = await openReview("Shot 1 · Hero enters");
    const panel = await screen.findByTestId("shot-take-review-shot-1");
    await within(panel).findByTestId("take-take-1");
    const compareButton = within(panel).getByRole("button", { name: "So sánh A/B" });
    await user.click(compareButton);
    await user.click(within(panel).getByRole("checkbox", { name: "So sánh Take 1" }));
    await user.click(within(panel).getByRole("checkbox", { name: "So sánh Take 2" }));
    await user.click(compareButton);

    let compare = await screen.findByTestId("take-compare");
    const heading = within(compare).getByRole("heading", { name: /So sánh A\/B/ });
    expect(heading).toHaveFocus();
    expect(heading).toHaveTextContent("Take 1 và Take 2");

    const swap = within(compare).getByRole("button", { name: "Đổi A/B" });
    await user.click(swap);
    expect(screen.getByTestId("take-compare")).toBe(compare);
    expect(heading).toHaveTextContent("Take 2 và Take 1");
    expect(within(compare).getByTestId("compare-side-A")).toHaveAccessibleName("Bên A: Take 2");
    expect(swap).toHaveFocus();
    // The strip behind the modal compare follows the swap.
    expect(
      within(panel).getByRole("checkbox", { name: "So sánh Take 2", hidden: true }).parentElement,
    ).toHaveTextContent("A");
    expect(requests.filter((request) => request.pathname.endsWith("/compare-takes"))).toHaveLength(
      1,
    );

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("take-compare")).not.toBeInTheDocument());
    expect(compareButton).toHaveFocus();
    // The pair stays picked, so the button reopens the compare.
    expect(compareButton).toHaveAccessibleName("Mở so sánh");

    await user.click(compareButton);
    compare = await screen.findByTestId("take-compare");
    await user.click(within(compare).getByRole("button", { name: "Đóng so sánh" }));
    await waitFor(() => expect(screen.queryByTestId("take-compare")).not.toBeInTheDocument());
    expect(compareButton).toHaveFocus();
  });

  it("returns focus from the confirm to the submit button and from the form to its trigger", async () => {
    stubObjectUrls();
    stubApi(baseHandler());
    mount();

    const user = userEvent.setup();
    await chooseConnection(user, "conn-mock");
    await openReview("Shot 1 · Hero enters");
    const panel = await screen.findByTestId("shot-take-review-shot-1");
    await within(panel).findAllByRole("listitem");
    const trigger = within(panel).getByRole("button", { name: "Gắn cờ nối cảnh cho Take 1" });
    await user.click(trigger);
    const form = within(panel).getByTestId("continuity-flag-form-take-1");
    await user.type(within(form).getByLabelText("Ghi chú của đạo diễn"), "Lamp.");
    await user.click(within(form).getByRole("checkbox", { name: "Sinh lại shot này ngay" }));
    await user.click(within(form).getByRole("button", { name: "Gắn cờ và sinh lại" }));

    await user.click(screen.getByRole("button", { name: "Quay lại" }));
    expect(within(form).getByRole("button", { name: "Gắn cờ và sinh lại" })).toHaveFocus();

    await user.click(within(form).getByRole("button", { name: "Gắn cờ và sinh lại" }));
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(within(form).getByRole("button", { name: "Gắn cờ và sinh lại" })).toHaveFocus();

    await user.click(within(form).getByRole("button", { name: "Hủy" }));
    expect(within(panel).queryByTestId("continuity-flag-form-take-1")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("does not show takes loaded for a previous admin session", async () => {
    stubObjectUrls();
    let releaseOld: () => void = () => undefined;
    const oldGate = new Promise<void>((resolve) => {
      releaseOld = resolve;
    });
    let takeCalls = 0;
    const handler = baseHandler();
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === "/api/v1/queue/shots/shot-1/takes") {
        takeCalls += 1;
        if (takeCalls === 1) {
          await oldGate;
          return json(200, [makeTake({ id: "take-old", take_number: 9 })]);
        }
        return json(200, [takeOne]);
      }
      const response = handler({
        method: init?.method ?? "GET",
        pathname: url.pathname,
        search: url.search,
        token: null,
        body: undefined,
      });
      if (!response) return json(404, { detail: "Not mocked" });
      return response instanceof Response ? response : json(response.status, response.body);
    });
    vi.stubGlobal("fetch", fetchMock);
    mount();

    await openReview("Shot 1 · Hero enters");
    await screen.findByText("Đang tải danh sách take...");
    act(() => useSessionStore.getState().setAdminToken("another-token"));
    // The new session reloads the takes under its own cache key; the review is remounted.
    const panel = await screen.findByTestId("shot-take-review-shot-1");
    await within(panel).findByTestId("take-take-1");
    releaseOld();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(within(panel).queryByTestId("take-take-old")).not.toBeInTheDocument();
    expect(takeCalls).toBe(2);
  });
});
