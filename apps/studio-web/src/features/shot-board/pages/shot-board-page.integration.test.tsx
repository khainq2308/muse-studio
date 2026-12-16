import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: unknown }) => <a href="/">{children as string}</a>,
}));

import type { ShotBoardSearch } from "@/features/shot-board/search";
import {
  makeBatchResult,
  makeConnection,
  makeEnqueuedTask,
  makeReview,
  makeShot,
  makeTake,
  makeTaskPage,
  makeQueueTask,
} from "@/features/shot-board/test-fixtures";
import { useComposerDraftStore } from "@/features/shot-board/composer-draft-store";
import { useGenerationSettingsStore } from "@/features/shot-board/generation-settings-store";
import { closeGenerationSetup, openGenerationSetup } from "@/features/shot-board/test-actions";
import { ShotBoardHarness } from "@/features/shot-board/test-harness";
import { useOpenOverlayStore } from "@/lib/stores/open-overlay-store";
import { useSessionStore } from "@/lib/stores/session-store";

// Exercises the real hooks and API client; only fetch is stubbed.

interface RecordedRequest {
  method: string;
  pathname: string;
  search: string;
  body: unknown;
}

type Handler = (request: RecordedRequest) => { status: number; body: unknown } | undefined;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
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
      return json(response.status, response.body);
    }),
  );
  return requests;
}

const shots = [
  makeShot({ id: "shot-1", sequence_index: 1, title: "Hero enters" }),
  makeShot({
    id: "shot-2",
    sequence_index: 2,
    title: "Chase",
    continuity_mode: "frame_chain",
    previous_shot_id: "shot-1",
    first_frame_asset_id: "asset-ff",
    approval_state: "needs_review",
    generation_state: "blocked_upstream_frame",
  }),
  makeShot({ id: "shot-3", scene_id: "scene-2", sequence_index: 3, title: "Rooftop" }),
];

function mount(
  initialSearch: ShotBoardSearch = { layout: "focus" },
  onUnsavedWorkChange?: (unsaved: boolean) => void,
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const onNavigate = vi.fn();
  render(
    <QueryClientProvider client={queryClient}>
      <ShotBoardHarness
        projectId="project-1"
        initialSearch={initialSearch}
        onNavigate={onNavigate}
        onUnsavedWorkChange={onUnsavedWorkChange}
      />
    </QueryClientProvider>,
  );
  return { onNavigate };
}

/** Shots and connections; every shot has no takes unless `takes` says otherwise. */
function boardHandler(takes: Record<string, unknown[]> = {}): Handler {
  return ({ method, pathname }) => {
    if (pathname === "/api/v1/projects/project-1/shots") return { status: 200, body: shots };
    if (pathname === "/api/v1/connections") return { status: 200, body: [makeConnection()] };
    const match = /^\/api\/v1\/queue\/shots\/([^/]+)\/takes$/.exec(pathname);
    if (method === "GET" && match) return { status: 200, body: takes[match[1]!] ?? [] };
    return undefined;
  };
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

describe("ShotBoardPage", () => {
  it("lists shots by scene in the navigator with scannable status and opens one in the panel", async () => {
    const user = userEvent.setup();
    stubApi(boardHandler());
    mount();

    const sceneOne = await screen.findByTestId("shot-scene-scene-1");
    expect(within(sceneOne).getAllByRole("listitem")).toHaveLength(2);
    expect(within(sceneOne).getByRole("heading", { name: "Cảnh 1" })).toBeInTheDocument();
    expect(within(screen.getByTestId("shot-scene-scene-2")).getAllByRole("listitem")).toHaveLength(
      1,
    );

    const chase = screen.getByTestId("shot-card-shot-2");
    expect(chase).toHaveAccessibleName("Shot 2 · Chase");
    expect(within(chase).getByTestId("shot-generation-state")).toHaveTextContent(
      "Bị chặn: thiếu frame của shot trước",
    );
    expect(within(chase).getByTestId("shot-approval-state")).toHaveTextContent("Cần xem lại");
    expect(within(chase).getByTestId("shot-continuity")).toHaveTextContent("Nối frame");
    // Thumbnails carry the label as their accessible name, with no title text under them.
    expect(screen.getByTestId("shot-rail")).not.toHaveTextContent("Chase");
    // The first shot is open by default.
    expect(screen.getByTestId("shot-card-shot-1")).toHaveAttribute("aria-current", "true");
    expect(chase).not.toHaveAttribute("aria-current");
    expect(screen.getByTestId("shot-workspace-shot-1")).toBeInTheDocument();

    await user.click(chase);
    const panel = await screen.findByTestId("shot-workspace-shot-2");
    expect(chase).toHaveAttribute("aria-current", "true");
    expect(
      within(panel).getByRole("heading", { level: 3, name: "Shot 2 · Chase" }),
    ).toBeInTheDocument();
    expect(within(panel).getByTestId("shot-generation-state")).toHaveTextContent(
      "Bị chặn: thiếu frame của shot trước",
    );
    // The inspector opens on the compiled prompt; the stored fields are one tab away.
    expect(within(panel).getByRole("tab", { name: /^Prompt & lint/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    // Takes live on the stage under the viewer, not behind a tab.
    expect(within(panel).queryByRole("tab", { name: /^Takes/ })).not.toBeInTheDocument();
    expect(await within(panel).findByTestId("shot-take-review-shot-2")).toBeInTheDocument();
    await user.click(within(panel).getByRole("tab", { name: "Chi tiết" }));
    const details = within(panel).getByTestId("shot-details");
    expect(within(details).getByTestId("shot-first-frame")).toHaveTextContent("asset-ff");
    expect(details).toHaveTextContent("Nối frame");
    expect(details).toHaveTextContent("Shot 1 · Hero enters");
    expect(within(panel).queryByTestId("shot-predecessor-warning")).not.toBeInTheDocument();

    // The focus layout has no toolbar: no filter, and the storyboard is one icon button away.
    expect(screen.queryByRole("group", { name: "Lọc shot" })).not.toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Bảng" })).toBeInTheDocument();
    // No dead Shot Editor toggle or soundtrack.
    expect(screen.queryByRole("button", { name: "Shot Editor" })).not.toBeInTheDocument();
    // Module links live in the project navigation, not repeated inside the page.
    expect(screen.queryByRole("navigation", { name: "Related modules" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Soundtrack/)).not.toBeInTheDocument();
  });

  it("explains a missing admin token and shows the empty state when there are no shots", async () => {
    useSessionStore.getState().clearAdminToken();
    stubApi(({ pathname }) =>
      pathname === "/api/v1/projects/project-1/shots"
        ? { status: 401, body: { detail: "Unauthorized", category: "auth", retryable: false } }
        : { status: 200, body: [] },
    );
    mount();

    expect(
      await screen.findByText("Cần có token quản trị để đọc danh sách shot."),
    ).toBeInTheDocument();
    cleanup();

    stubApi(() => ({ status: 200, body: [] }));
    mount();
    expect(await screen.findByText("Chưa có shot nào")).toBeInTheDocument();
  });

  it("keeps an unsaved shot edit while switching inspector tabs", async () => {
    const user = userEvent.setup();
    stubApi(boardHandler());
    mount();

    await user.click(await screen.findByRole("tab", { name: "Chi tiết" }));
    await user.click(await screen.findByRole("button", { name: "Chỉnh sửa Shot 1 · Hero enters" }));
    const duration = within(screen.getByTestId("shot-edit-panel-shot-1")).getByLabelText(
      "Thời lượng (giây)",
    );
    await user.clear(duration);
    await user.type(duration, "9");

    await user.click(screen.getByRole("tab", { name: /^Prompt & lint/ }));
    await user.click(screen.getByRole("tab", { name: "Nối cảnh" }));
    expect(
      within(screen.getByTestId("shot-edit-panel-shot-1")).getByLabelText("Thời lượng (giây)"),
    ).toHaveValue(9);
  });

  it("moves focus to the new shot's heading after Next", async () => {
    const user = userEvent.setup();
    stubApi(boardHandler());
    mount();

    await user.click(await screen.findByRole("button", { name: /^Shot sau: / }));
    const panel = await screen.findByTestId("shot-workspace-shot-2");
    expect(within(panel).getByRole("heading", { level: 3, name: "Shot 2 · Chase" })).toHaveFocus();
  });

  it("maps a 422 PATCH response to the field and then shows the recompiled prompt", async () => {
    const user = userEvent.setup();
    let patchCount = 0;
    const base = boardHandler();
    const requests = stubApi((request) => {
      const { method, pathname } = request;
      if (pathname === "/api/v1/connections") return { status: 200, body: [] };
      if (method === "PATCH" && pathname === "/api/v1/projects/project-1/shots/shot-1") {
        patchCount += 1;
        return patchCount === 1
          ? {
              status: 422,
              body: {
                detail: [
                  {
                    type: "less_than_equal",
                    loc: ["body", "duration_seconds"],
                    msg: "Input should be less than or equal to 600",
                  },
                ],
                category: "validation",
                retryable: false,
              },
            }
          : { status: 200, body: makeReview({ id: "shot-1" }) };
      }
      return base(request);
    });
    mount();

    await user.click(await screen.findByRole("tab", { name: "Chi tiết" }));
    await user.click(await screen.findByRole("button", { name: "Chỉnh sửa Shot 1 · Hero enters" }));
    const panel = screen.getByTestId("shot-edit-panel-shot-1");
    const duration = within(panel).getByLabelText("Thời lượng (giây)");
    await user.clear(duration);
    await user.type(duration, "8");
    await user.click(within(panel).getByRole("button", { name: "Lưu shot" }));

    expect(
      await within(panel).findByText("Input should be less than or equal to 600"),
    ).toBeInTheDocument();
    expect(requests.find((request) => request.method === "PATCH")?.body).toEqual({
      duration_seconds: 8,
    });

    await user.clear(duration);
    await user.type(duration, "9");
    await user.click(within(panel).getByRole("button", { name: "Lưu shot" }));
    expect(await within(panel).findByTestId("shot-review-prompt")).toHaveTextContent(
      "close-up handheld shot of the hero running",
    );
    const patches = requests.filter((request) => request.method === "PATCH");
    expect(patches[patches.length - 1]?.body).toEqual({
      duration_seconds: 9,
    });
  });

  it("opens the editor on the action boundaries from a handoff warning and shows the new prompt", async () => {
    const user = userEvent.setup();
    const handoffWarning = {
      code: "ACTION_HANDOFF_UNSPECIFIED",
      severity: "warning" as const,
      message: "The adjacent shots use a generic or empty action handoff.",
      field: "action_start",
    };
    let current = makeShot({
      id: "shot-2",
      sequence_index: 2,
      title: "Chase",
      action_start: "in position",
      action_end: "completes motion",
      prompt_final: "Action: Hero runs",
      lint_report: [handoffWarning],
    });
    let patchCount = 0;
    const requests = stubApi(({ method, pathname, body }) => {
      if (pathname === "/api/v1/projects/project-1/shots") {
        return { status: 200, body: [shots[0], current] };
      }
      if (pathname === "/api/v1/connections") return { status: 200, body: [] };
      if (method === "PATCH" && pathname === "/api/v1/projects/project-1/shots/shot-2") {
        patchCount += 1;
        if (patchCount === 1) {
          return {
            status: 422,
            body: {
              detail: [
                {
                  type: "string_too_long",
                  loc: ["body", "action_end"],
                  msg: "String should have at most 10000 characters",
                },
              ],
              category: "validation",
              retryable: false,
            },
          };
        }
        const update = body as { action_start: string; action_end: string };
        const prompt = `Action: Hero runs. Starts: ${update.action_start}. Ends: ${update.action_end}.`;
        current = { ...current, ...update, prompt_final: prompt, lint_report: [] };
        return {
          status: 200,
          body: makeReview({ id: "shot-2", prompt_final: prompt, lint_report: [] }),
        };
      }
      return undefined;
    });
    mount({ shot: "shot-2", tab: "prompt" });

    await user.click(
      await screen.findByRole("button", { name: "Sửa ranh giới hành động của Shot 2 · Chase" }),
    );
    const panel = await screen.findByTestId("shot-edit-panel-shot-2");
    const start = within(panel).getByLabelText("Bắt đầu hành động");
    await waitFor(() => expect(start).toHaveFocus());
    expect(start).toHaveValue("in position");
    await user.clear(start);
    await user.type(start, "Hero bursts through the door");
    const end = within(panel).getByLabelText("Kết thúc hành động");
    await user.clear(end);
    await user.type(end, "Hero skids to a stop");
    await user.click(within(panel).getByRole("button", { name: "Lưu shot" }));

    expect(
      await within(panel).findByText("String should have at most 10000 characters"),
    ).toBeInTheDocument();
    expect(end).toHaveAttribute("aria-invalid", "true");

    await user.click(within(panel).getByRole("button", { name: "Lưu shot" }));
    const patchBodies = () =>
      requests.filter((request) => request.method === "PATCH").map((request) => request.body);
    await waitFor(() => expect(patchBodies()).toHaveLength(2));
    expect(patchBodies()).toEqual([
      { action_start: "Hero bursts through the door", action_end: "Hero skids to a stop" },
      { action_start: "Hero bursts through the door", action_end: "Hero skids to a stop" },
    ]);
    // The Prompt tab reads the refetched shot, so it shows the recompiled prompt.
    await waitFor(() =>
      expect(screen.getByTestId("shot-prompt-final")).toHaveTextContent(
        "Starts: Hero bursts through the door. Ends: Hero skids to a stop.",
      ),
    );
    expect(
      screen.queryByRole("button", { name: "Sửa ranh giới hành động của Shot 2 · Chase" }),
    ).not.toBeInTheDocument();
  });

  it("confirms and enqueues one shot, reporting a deduplicated request honestly", async () => {
    const user = userEvent.setup();
    const base = boardHandler();
    const requests = stubApi((request) => {
      if (request.method === "POST" && request.pathname === "/api/v1/queue/tasks") {
        return {
          status: 201,
          body: makeEnqueuedTask({ id: "task-old", state: "failed", created_new: false }),
        };
      }
      // Two connections, so nothing is chosen until the user picks one.
      if (request.pathname === "/api/v1/connections") {
        return {
          status: 200,
          body: [
            makeConnection(),
            makeConnection({ id: "conn-live", name: "Live gateway", provider_type: "muse2api" }),
          ],
        };
      }
      return base(request);
    });
    mount();

    const generate = await screen.findByRole("button", { name: "Sinh take Shot 1 · Hero enters" });
    expect(generate).toBeDisabled();
    const setup = await openGenerationSetup(user);
    await user.selectOptions(setup.getByLabelText("Kết nối"), "conn-mock");
    expect(setup.getByLabelText("Model")).toHaveValue("muse-video-mock-v1");
    expect(setup.getByTestId("connection-cost-label")).toHaveTextContent(
      "Nhà cung cấp mock: không tốn chi phí nhà cung cấp.",
    );
    await closeGenerationSetup(user);
    expect(generate).toBeEnabled();

    await user.click(generate);
    // The confirmation opens inside the selected shot's panel, under its header.
    const workspace = screen.getByTestId("shot-workspace-shot-1");
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent(
      "Đưa yêu cầu sinh video cho Shot 1 · Hero enters vào hàng đợi?",
    );
    expect(dialog).toHaveTextContent("Nhà cung cấp mock (không tốn chi phí nhà cung cấp)");
    await user.click(within(dialog).getByRole("button", { name: "Xác nhận và đưa vào hàng đợi" }));

    const result = await within(workspace).findByTestId("shot-enqueue-result");
    expect(result).toHaveTextContent("trùng với tác vụ đã có: task-old (trạng thái: Thất bại)");
    expect(result).toHaveTextContent("Không có lượt sinh mới nào được bắt đầu.");
    await waitFor(() =>
      expect(requests.find((request) => request.method === "POST")?.body).toEqual({
        shot_id: "shot-1",
        connection_id: "conn-mock",
        model_id: "muse-video-mock-v1",
        task_type: "video",
        priority: 10,
        max_polls: 60,
        force_retry: false,
      }),
    );
  });
});

describe("ShotBoardPage composer", () => {
  it("drops drafts of shots that no longer exist once the shot list loads", async () => {
    stubApi(boardHandler());
    useComposerDraftStore.setState({
      drafts: {
        "project-1:shot-1": "Still here",
        "project-1:deleted-shot": "Lost with its shot",
        "project-2:other-shot": "Another project",
      },
    });
    mount({ shot: "shot-1" });

    await screen.findByTestId("shot-composer");
    await waitFor(() =>
      expect(useComposerDraftStore.getState().drafts).toEqual({
        "project-1:shot-1": "Still here",
        "project-2:other-shot": "Another project",
      }),
    );
  });

  it("reports an unsent composer draft as unsaved work so a reload can be guarded", async () => {
    const user = userEvent.setup();
    stubApi(boardHandler());
    const onUnsavedWorkChange = vi.fn();
    mount({ shot: "shot-1" }, onUnsavedWorkChange);

    const composer = within(await screen.findByTestId("shot-composer"));
    await waitFor(() => expect(onUnsavedWorkChange).toHaveBeenLastCalledWith(false));
    await user.type(
      composer.getByRole("textbox", { name: "Mô tả hành động của shot" }),
      " and waves",
    );
    await waitFor(() => expect(onUnsavedWorkChange).toHaveBeenLastCalledWith(true));

    // A draft left on another shot is still lost by a reload.
    useComposerDraftStore.setState({ drafts: { "project-1:shot-2": "Another take on the chase" } });
    await waitFor(() => expect(onUnsavedWorkChange).toHaveBeenLastCalledWith(true));
    useComposerDraftStore.setState({ drafts: {} });
    await waitFor(() => expect(onUnsavedWorkChange).toHaveBeenLastCalledWith(false));
  });

  it("saves a changed action before opening the generate confirmation and shows a 422 on the composer", async () => {
    const user = userEvent.setup();
    let patchCount = 0;
    const base = boardHandler();
    const requests = stubApi((request) => {
      if (
        request.method === "PATCH" &&
        request.pathname === "/api/v1/projects/project-1/shots/shot-1"
      ) {
        patchCount += 1;
        return patchCount === 1
          ? {
              status: 422,
              body: {
                detail: [
                  {
                    type: "string_too_long",
                    loc: ["body", "action"],
                    msg: "String should have at most 4000 characters",
                  },
                ],
                category: "validation",
                retryable: false,
              },
            }
          : { status: 200, body: makeReview({ id: "shot-1" }) };
      }
      if (request.method === "POST" && request.pathname === "/api/v1/queue/tasks") {
        return { status: 201, body: makeEnqueuedTask({ id: "t-new", created_new: true }) };
      }
      return base(request);
    });
    mount();

    await screen.findByTestId("shot-workspace-shot-1");
    const composer = within(screen.getByTestId("shot-composer"));
    const action = composer.getByRole("textbox", { name: "Mô tả hành động của shot" });
    expect(action).toHaveValue(shots[0]!.action);
    const generate = await composer.findByRole("button", {
      name: "Sinh take Shot 1 · Hero enters",
    });
    await waitFor(() => expect(generate).toBeEnabled());

    await user.clear(action);
    await user.type(action, "  Hero sprints through the rain  ");
    await user.click(generate);

    // The save is rejected: the error shows on the composer and nothing is confirmed or queued.
    expect(await composer.findByRole("alert")).toHaveTextContent(
      "String should have at most 4000 characters",
    );
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(requests.filter((r) => r.method === "PATCH").map((r) => r.body)).toEqual([
      { action: "Hero sprints through the rain" },
    ]);
    expect(action).toHaveValue("  Hero sprints through the rain  ");
    expect(generate).toBeEnabled();

    // Retrying saves again (trimmed) and only then opens the confirmation.
    await user.click(generate);
    const confirm = await screen.findByRole("alertdialog");
    expect(confirm).toHaveTextContent("Shot 1 · Hero enters");
    expect(composer.queryByRole("alert")).not.toBeInTheDocument();
    expect(requests.filter((r) => r.method === "PATCH").map((r) => r.body)).toEqual([
      { action: "Hero sprints through the rain" },
      { action: "Hero sprints through the rain" },
    ]);
    expect(requests.filter((r) => r.method === "POST")).toHaveLength(0);

    await user.click(within(confirm).getByRole("button", { name: "Xác nhận và đưa vào hàng đợi" }));
    await waitFor(() =>
      expect(requests.filter((r) => r.method === "POST").map((r) => r.body)).toEqual([
        expect.objectContaining({ shot_id: "shot-1", force_retry: false }),
      ]),
    );
    // The PATCH happened before the enqueue.
    const methods = requests.map((r) => r.method);
    expect(methods.lastIndexOf("PATCH")).toBeLessThan(methods.indexOf("POST"));
  });

  it("does not overwrite an action saved in the shot editor when generating afterwards", async () => {
    const user = userEvent.setup();
    let savedAction = shots[0]!.action;
    const base = boardHandler();
    const requests = stubApi((request) => {
      const { method, pathname } = request;
      if (method === "GET" && pathname === "/api/v1/projects/project-1/shots") {
        return {
          status: 200,
          body: shots.map((item) =>
            item.id === "shot-1" ? { ...item, action: savedAction } : item,
          ),
        };
      }
      if (method === "PATCH" && pathname === "/api/v1/projects/project-1/shots/shot-1") {
        savedAction = (request.body as { action: string }).action;
        return { status: 200, body: makeReview({ id: "shot-1" }) };
      }
      return base(request);
    });
    mount();

    await user.click(await screen.findByRole("tab", { name: "Chi tiết" }));
    await user.click(await screen.findByRole("button", { name: "Chỉnh sửa Shot 1 · Hero enters" }));
    const panel = screen.getByTestId("shot-edit-panel-shot-1");
    const editorAction = within(panel).getByLabelText("Hành động");
    await user.clear(editorAction);
    await user.type(editorAction, "Saved in the editor");
    await user.click(within(panel).getByRole("button", { name: "Lưu shot" }));
    await within(panel).findByTestId("shot-review-prompt");

    // The untouched composer follows the saved action once shots reload.
    const composerAction = within(screen.getByTestId("shot-composer")).getByRole("textbox", {
      name: "Mô tả hành động của shot",
    });
    await waitFor(() => expect(composerAction).toHaveValue("Saved in the editor"));
    await user.click(within(panel).getByRole("button", { name: /^Đóng/ }));

    await user.click(screen.getByRole("button", { name: "Sinh take Shot 1 · Hero enters" }));
    await screen.findByRole("alertdialog");
    // Only the editor's save was sent; Generate did not write the old action back.
    expect(requests.filter((r) => r.method === "PATCH").map((r) => r.body)).toEqual([
      { action: "Saved in the editor" },
    ]);
  });

  it("opens the generate confirmation without saving when the action is unchanged", async () => {
    const user = userEvent.setup();
    const requests = stubApi(boardHandler());
    mount();

    const workspace = await screen.findByTestId("shot-workspace-shot-1");
    const generate = await within(workspace).findByRole("button", {
      name: "Sinh take Shot 1 · Hero enters",
    });
    await waitFor(() => expect(generate).toBeEnabled());
    await user.click(generate);
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
    expect(requests.filter((r) => r.method === "PATCH")).toHaveLength(0);
  });
});

describe("ShotBoardPage workspace navigation", () => {
  it("opens the shot named by the URL and writes rail and tab choices back to it", async () => {
    const user = userEvent.setup();
    stubApi(boardHandler({ "shot-3": [makeTake({ id: "take-9", shot_id: "shot-3" })] }));
    const { onNavigate } = mount({ shot: "shot-3" });

    const panel = await screen.findByTestId("shot-workspace-shot-3");
    expect(screen.getByTestId("shot-card-shot-3")).toHaveAttribute("aria-current", "true");
    expect(screen.getByTestId("shot-card-shot-1")).not.toHaveAttribute("aria-current");
    // Its take is on the stage; the inspector opens on the compiled prompt.
    expect(await within(panel).findByTestId("take-take-9")).toBeInTheDocument();
    expect(within(panel).getByRole("tab", { name: /^Prompt & lint/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    await user.click(within(panel).getByRole("tab", { name: "Chi tiết" }));
    expect(onNavigate).toHaveBeenLastCalledWith(
      { shot: "shot-3", tab: "details" },
      { replace: true },
    );
    await user.click(within(panel).getByRole("tab", { name: /^Prompt & lint/ }));
    expect(within(panel).getByTestId("shot-prompt-final")).toHaveTextContent(
      "wide static shot of the hero walking into the hall",
    );
    expect(within(panel).getByTestId("shot-prompt-lint-state")).toHaveTextContent(
      "Không có lỗi lint",
    );

    await user.click(screen.getByTestId("shot-card-shot-2"));
    // Selecting a shot pushes a history entry and resets the tab to the shot's default.
    expect(onNavigate).toHaveBeenLastCalledWith({ shot: "shot-2" }, undefined);
    const chase = await screen.findByTestId("shot-workspace-shot-2");
    expect(within(chase).getByRole("tab", { name: /^Prompt & lint/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("explains an unknown shot ID from the URL and falls back to the first shot", async () => {
    stubApi(boardHandler());
    mount({ shot: "shot-deleted", tab: "details" });

    expect(await screen.findByTestId("shot-workspace-shot-1")).toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveTextContent(
      "Shot shot-deleted không có trong dự án; hiển thị shot đầu tiên.",
    );
    expect(screen.getByRole("tab", { name: "Chi tiết" })).toHaveAttribute("aria-selected", "true");
  });

  it("moves focus through the navigator with the keyboard and opens the focused shot", async () => {
    const user = userEvent.setup();
    stubApi(boardHandler());
    const { onNavigate } = mount();

    const first = await screen.findByTestId("shot-card-shot-1");
    first.focus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByTestId("shot-card-shot-2")).toHaveFocus();
    await user.keyboard("{End}");
    expect(screen.getByTestId("shot-card-shot-3")).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByTestId("shot-card-shot-3")).toHaveFocus();
    await user.keyboard("{Home}");
    expect(first).toHaveFocus();
    await user.keyboard("{ArrowDown}{Enter}");
    expect(onNavigate).toHaveBeenLastCalledWith({ shot: "shot-2" }, undefined);
    expect(await screen.findByTestId("shot-workspace-shot-2")).toBeInTheDocument();

    // Tabs follow the ARIA tabs pattern: arrows move between them and activate the focused tab.
    const details = await screen.findByRole("tab", { name: "Chi tiết" });
    details.focus();
    await user.keyboard("{ArrowRight}");
    const continuity = screen.getByRole("tab", { name: "Nối cảnh" });
    expect(continuity).toHaveFocus();
    expect(continuity).toHaveAttribute("aria-selected", "true");
    expect(onNavigate).toHaveBeenLastCalledWith(
      { shot: "shot-2", tab: "continuity" },
      { replace: true },
    );
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: /^Prompt & lint/ })).toHaveFocus();

    // Previous/next step through the navigator order.
    await user.click(screen.getByRole("button", { name: "Shot sau: Shot 3 · Rooftop" }));
    expect(await screen.findByTestId("shot-workspace-shot-3")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Shot sau" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Shot trước: Shot 2 · Chase" }));
    expect(await screen.findByTestId("shot-workspace-shot-2")).toBeInTheDocument();
  });

  it("filters the storyboard by real shot fields while the focus rail always lists every shot", async () => {
    const user = userEvent.setup();
    const approvedShots = [
      ...shots.slice(0, 2),
      makeShot({
        id: "shot-3",
        scene_id: "scene-2",
        sequence_index: 3,
        title: "Rooftop",
        approval_state: "approved",
        selected_take_id: "take-3",
      }),
    ];
    stubApi((request) =>
      request.pathname === "/api/v1/projects/project-1/shots"
        ? { status: 200, body: approvedShots }
        : boardHandler()(request),
    );
    const { onNavigate } = mount({ layout: "board", shot: "shot-1" });

    expect(await screen.findByRole("heading", { level: 1, name: "Shot" })).toBeInTheDocument();
    const storyboard = await screen.findByTestId("shot-storyboard");
    const card = (title: string) =>
      within(screen.getByTestId("shot-storyboard")).queryByRole("button", {
        name: new RegExp(title),
      });
    expect(card("Hero enters")).toBeInTheDocument();
    expect(within(storyboard).getAllByRole("listitem")).toHaveLength(3);
    // The shot named in the URL is the open one.
    expect(card("Hero enters")).toHaveAttribute("aria-current", "true");

    const filters = screen.getByRole("group", { name: "Lọc shot" });
    expect(within(filters).getByRole("button", { name: "Tất cả 3" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(within(filters).getByRole("button", { name: "Cần take 2" })).toBeInTheDocument();

    await user.click(within(filters).getByRole("button", { name: "Bị chặn 1" }));
    expect(card("Hero enters")).not.toBeInTheDocument();
    expect(card("Chase")).toBeInTheDocument();
    expect(card("Rooftop")).not.toBeInTheDocument();

    await user.click(within(filters).getByRole("button", { name: "Đã duyệt 1" }));
    expect(card("Rooftop")).toBeInTheDocument();
    expect(card("Chase")).not.toBeInTheDocument();

    await user.click(within(filters).getByRole("button", { name: "Cần take 2" }));
    expect(card("Hero enters")).toBeInTheDocument();
    expect(card("Chase")).toBeInTheDocument();
    expect(card("Rooftop")).not.toBeInTheDocument();

    // The focus layout's rail ignores the storyboard filter.
    await user.click(screen.getByRole("button", { name: "Từng shot" }));
    expect(onNavigate).toHaveBeenLastCalledWith(
      { shot: "shot-1", tab: undefined, layout: undefined },
      { replace: true },
    );
    expect(await screen.findByTestId("shot-workspace-shot-1")).toBeInTheDocument();
    for (const id of ["shot-1", "shot-2", "shot-3"]) {
      expect(screen.getByTestId(`shot-card-${id}`)).toBeInTheDocument();
    }
    expect(screen.queryByRole("group", { name: "Lọc shot" })).not.toBeInTheDocument();

    // Back on the storyboard the filter is still applied; opening a card focuses that shot.
    await user.click(
      within(screen.getByTestId("shot-workspace-shot-1")).getByRole("button", {
        name: "Bảng",
      }),
    );
    expect(onNavigate).toHaveBeenLastCalledWith(
      { shot: "shot-1", tab: undefined, layout: "board" },
      { replace: true },
    );
    expect(
      within(await screen.findByRole("group", { name: "Lọc shot" })).getByRole("button", {
        name: "Cần take 2",
      }),
    ).toHaveAttribute("aria-pressed", "true");
    await user.click(card("Chase")!);
    expect(onNavigate).toHaveBeenLastCalledWith({ shot: "shot-2" }, undefined);
    expect(
      within(await screen.findByTestId("shot-workspace-shot-2")).getByRole("heading", {
        level: 3,
        name: "Shot 2 · Chase",
      }),
    ).toHaveFocus();
  });

  it("closes the shot workspace and switches to storyboard when pressing Escape", async () => {
    const user = userEvent.setup();
    stubApi(boardHandler());
    const { onNavigate } = mount({ shot: "shot-1" });

    expect(await screen.findByTestId("shot-workspace-shot-1")).toBeInTheDocument();

    // Pressing Escape while not in an input returns to the storyboard
    await user.keyboard("{Escape}");
    expect(onNavigate).toHaveBeenLastCalledWith(
      { shot: "shot-1", tab: undefined, layout: "board" },
      { replace: true },
    );

    // If typing in an input, Escape does not navigate away
    cleanup();
    const { onNavigate: onNavigate2 } = mount({ shot: "shot-1" });
    const composer = within(await screen.findByTestId("shot-composer"));
    const actionInput = composer.getByRole("textbox", { name: "Mô tả hành động của shot" });
    await user.click(actionInput);
    await user.keyboard("{Escape}");
    expect(onNavigate2).not.toHaveBeenCalledWith(
      expect.objectContaining({ layout: "board" }),
      expect.anything(),
    );
  });

  it("opens batch launch in a dialog from the storyboard dock", async () => {
    const user = userEvent.setup();
    const base = boardHandler();
    stubApi((request) =>
      request.pathname === "/api/v1/connections"
        ? {
            status: 200,
            body: [
              makeConnection(),
              makeConnection({ id: "conn-live", name: "Live gateway", provider_type: "muse2api" }),
            ],
          }
        : base(request),
    );
    mount();

    // Only the storyboard has the batch dock.
    await screen.findByTestId("shot-workspace-shot-1");
    expect(screen.queryByRole("button", { name: "Sinh media hàng loạt" })).not.toBeInTheDocument();
    cleanup();
    mount({ layout: "board" });

    const open = await screen.findByRole("button", { name: "Sinh media hàng loạt" });
    expect(open).toHaveAttribute("aria-haspopup", "dialog");
    expect(screen.getByText("3 shot chưa có take · 1 bị chặn sẽ được bỏ qua")).toBeInTheDocument();
    expect(screen.queryByTestId("batch-launch-panel")).not.toBeInTheDocument();
    await user.click(open);
    const dialog = await screen.findByRole("dialog", { name: "Sinh media hàng loạt" });
    expect(within(dialog).getByTestId("batch-launch-panel")).toBeInTheDocument();
    // No connection is chosen yet, so nothing can launch.
    expect(within(dialog).getByRole("button", { name: "Khởi chạy hàng loạt" })).toBeDisabled();

    await user.click(within(dialog).getByRole("button", { name: "Xong" }));
    await waitFor(() => expect(screen.queryByTestId("batch-launch-panel")).not.toBeInTheDocument());
    // Focus returns to the dock button that opened the dialog.
    await waitFor(() => expect(open).toHaveFocus());
  });

  it("launches a video batch for the picked shots and then puts the picks away", async () => {
    const user = userEvent.setup();
    const base = boardHandler();
    const requests = stubApi((request) => {
      if (request.pathname === "/api/v1/connections")
        return {
          status: 200,
          body: [
            makeConnection({
              id: "conn-live",
              name: "Live gateway",
              provider_type: "muse2api",
              capabilities_snapshot: {
                models: [{ model_id: "veo-3", modality: "video", verification_status: "verified" }],
              },
            }),
          ],
        };
      if (
        request.method === "POST" &&
        request.pathname === "/api/v1/projects/project-1/batch/launch"
      )
        return { status: 200, body: makeBatchResult() };
      return base(request);
    });
    mount({ layout: "board" });

    await user.click(await screen.findByTestId("storyboard-pick-shot-1"));
    const bar = await screen.findByTestId("selection-bar");
    expect(bar).toHaveTextContent("1 shot đã chọn");
    await user.click(within(bar).getByRole("button", { name: "Sinh video" }));
    const dialog = await screen.findByRole("dialog", { name: "Sinh media hàng loạt" });
    await user.click(within(dialog).getByRole("button", { name: "Khởi chạy hàng loạt" }));
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Xác nhận khởi chạy",
      }),
    );

    await waitFor(() =>
      expect(
        requests.find((request) => request.pathname.endsWith("/batch/launch"))?.body,
      ).toMatchObject({ shot_ids: ["shot-1"] }),
    );
    await waitFor(() => expect(screen.queryByTestId("selection-bar")).not.toBeInTheDocument());
  });

  it("marks no shot as current when the board opens without one", async () => {
    stubApi(boardHandler());
    mount({ layout: "board" });
    const storyboard = await screen.findByTestId("shot-storyboard");
    for (const card of within(storyboard).getAllByRole("button", { name: /Shot/ }))
      expect(card).not.toHaveAttribute("aria-current");
  });

  it("opens the retry of failed shots once when the queue drawer links here", async () => {
    stubApi(({ pathname }) => {
      if (pathname === "/api/v1/projects/project-1/shots")
        return {
          status: 200,
          body: [
            makeShot({ id: "shot-1", sequence_index: 1, generation_state: "failed" }),
            makeShot({ id: "shot-2", sequence_index: 2, title: "Chase" }),
          ],
        };
      return undefined;
    });
    const { onNavigate } = mount({ layout: "board", retry: "failed" });

    // The confirmation opens by itself; nothing is retried before it is confirmed.
    expect(
      await screen.findByRole("alertdialog", { name: "Thử lại 1 shot lỗi?" }),
    ).toBeInTheDocument();
    expect(onNavigate).toHaveBeenCalledWith(
      { layout: "board", retry: undefined },
      { replace: true },
    );
  });

  it("retries failed shots from the storyboard dock only after a quota confirmation", async () => {
    const user = userEvent.setup();
    const failedShots = [
      makeShot({
        id: "shot-1",
        sequence_index: 1,
        title: "Hero enters",
        generation_state: "failed",
      }),
      makeShot({ id: "shot-2", sequence_index: 2, title: "Chase", generation_state: "failed" }),
      makeShot({ id: "shot-3", scene_id: "scene-2", sequence_index: 3, title: "Rooftop" }),
    ];
    const requests = stubApi(({ method, pathname }) => {
      if (pathname === "/api/v1/projects/project-1/shots")
        return { status: 200, body: failedShots };
      if (pathname === "/api/v1/connections") {
        return {
          status: 200,
          body: [
            makeConnection({
              id: "conn-live",
              name: "Live gateway",
              provider_type: "muse2api",
              capabilities_snapshot: {
                models: [{ model_id: "veo-3", modality: "video", verification_status: "verified" }],
              },
            }),
          ],
        };
      }
      if (method === "POST" && pathname === "/api/v1/projects/project-1/batch/retry-failed") {
        return { status: 200, body: { retried_count: 2, new_task_ids: ["task-a", "task-b"] } };
      }
      return undefined;
    });
    mount({ layout: "board" });

    const open = await screen.findByRole("button", { name: "Thử lại shot lỗi (2)" });
    expect(open).toHaveAttribute("aria-haspopup", "dialog");
    const retryRequests = () =>
      requests.filter((request) => request.pathname.endsWith("/batch/retry-failed"));
    expect(retryRequests()).toHaveLength(0);

    await user.click(open);
    const dialog = await screen.findByRole("alertdialog", { name: "Thử lại 2 shot lỗi?" });
    expect(dialog).toHaveTextContent("Live gateway");
    expect(dialog).toHaveTextContent("Nhà cung cấp thật (muse2api)");
    expect(within(dialog).getByTestId("retry-failed-model")).toHaveTextContent("veo-3");
    expect(within(dialog).getByTestId("retry-failed-quota")).toHaveTextContent(
      "có thể tốn quota của nhà cung cấp",
    );
    // Cancelling sends nothing.
    await user.click(within(dialog).getByRole("button", { name: "Hủy" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(retryRequests()).toHaveLength(0);

    await user.click(open);
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Xác nhận và thử lại",
      }),
    );
    const result = await screen.findByTestId("retry-failed-result");
    expect(result).toHaveTextContent("Đã đưa 2 tác vụ thử lại vào hàng đợi.");
    expect(retryRequests()).toEqual([
      expect.objectContaining({
        method: "POST",
        pathname: "/api/v1/projects/project-1/batch/retry-failed",
        // Always both the selected connection and the model, like batch launch.
        search: "?connection_id=conn-live&model_id=veo-3",
        body: undefined,
      }),
    ]);
    // The shots are refetched after the retry.
    await waitFor(() =>
      expect(
        requests.filter((request) => request.pathname === "/api/v1/projects/project-1/shots")
          .length,
      ).toBeGreaterThan(1),
    );
  });

  it("shows a refused retry inline and has no retry entry when nothing failed", async () => {
    const user = userEvent.setup();
    stubApi(boardHandler());
    mount({ layout: "board" });
    await screen.findByRole("button", { name: "Sinh media hàng loạt" });
    expect(screen.queryByRole("button", { name: /Thử lại shot lỗi/ })).not.toBeInTheDocument();
    cleanup();

    stubApi(({ method, pathname }) => {
      if (pathname === "/api/v1/projects/project-1/shots") {
        return {
          status: 200,
          body: [makeShot({ id: "shot-1", title: "Hero enters", generation_state: "failed" })],
        };
      }
      if (pathname === "/api/v1/connections") {
        return {
          status: 200,
          body: [
            makeConnection({ id: "conn-live", name: "Live gateway", provider_type: "muse2api" }),
          ],
        };
      }
      if (method === "POST" && pathname.endsWith("/batch/retry-failed")) {
        return {
          status: 422,
          body: {
            detail: {
              code: "retry_precondition_failed",
              shots: [{ shot_id: "shot-1", message: "Missing reference" }],
            },
          },
        };
      }
      return undefined;
    });
    mount({ layout: "board" });
    await user.click(await screen.findByRole("button", { name: "Thử lại shot lỗi (1)" }));
    await user.click(await screen.findByRole("button", { name: "Xác nhận và thử lại" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Shot 1 · Hero enters: Missing reference");
    expect(screen.queryByTestId("retry-failed-result")).not.toBeInTheDocument();
  });

  it("shows a take list failure on the stage with Retry and does not refetch in a loop", async () => {
    const user = userEvent.setup();
    const requests = stubApi((request) =>
      request.pathname === "/api/v1/queue/shots/shot-1/takes"
        ? { status: 500, body: { detail: "Database unavailable", retryable: true } }
        : boardHandler()(request),
    );
    mount();

    const panel = await screen.findByTestId("shot-workspace-shot-1");
    const review = await within(panel).findByTestId("shot-take-review-shot-1");
    expect(await within(review).findByRole("alert")).toHaveTextContent(
      "Không thể tải danh sách take: Database unavailable",
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    const takeLoads = () =>
      requests.filter((request) => request.pathname === "/api/v1/queue/shots/shot-1/takes").length;
    expect(takeLoads()).toBe(1);

    await user.click(within(review).getByRole("button", { name: "Thử lại" }));
    await waitFor(() => expect(takeLoads()).toBe(2));
  });
});

describe("ShotBoardPage generation setup and queue status", () => {
  it("uses the only enabled connection, summarized on the model chip, and keeps it across remounts", async () => {
    const user = userEvent.setup();
    stubApi(boardHandler());
    mount();

    // Focus layout: the chip sits in the composer and names the model and connection.
    const composer = within(await screen.findByTestId("shot-composer"));
    const chip = await composer.findByRole("button", { name: "muse-video-mock-v1 · Mock studio" });
    expect(chip).toHaveAttribute("aria-haspopup", "dialog");
    expect(screen.queryByLabelText("Kết nối")).not.toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "Sinh take Shot 1 · Hero enters" }),
    ).toBeEnabled();

    // The chip opens the setup dialog with the chosen connection.
    await user.click(chip);
    const setup = within(await screen.findByTestId("generation-setup"));
    expect(screen.getByRole("dialog", { name: "Cấu hình sinh take" })).toBeInTheDocument();
    expect(setup.getByLabelText("Kết nối")).toHaveValue("conn-mock");
    expect(setup.getByTestId("connection-cost-label")).toHaveTextContent(
      "Nhà cung cấp mock: không tốn chi phí nhà cung cấp.",
    );
    // A choice made by the user survives leaving and re-entering the module.
    await user.selectOptions(setup.getByLabelText("Đầu ra khi sinh một shot"), "image");
    expect(setup.getByLabelText("Model")).toHaveValue("muse-image-mock-v1");
    await closeGenerationSetup(user);
    expect(chip).toHaveAccessibleName("muse-image-mock-v1 · Mock studio");
    // Focus returns to the chip that opened the setup.
    await waitFor(() => expect(chip).toHaveFocus());
    cleanup();

    stubApi(boardHandler());
    mount({ layout: "board" });
    // Storyboard layout: the same chip is in the header.
    const summary = await screen.findByTestId("generation-setup-summary");
    await waitFor(() => expect(summary).toHaveTextContent("muse-image-mock-v1 · Mock studio"));
    await user.click(summary);
    const remounted = within(await screen.findByTestId("generation-setup"));
    expect(remounted.getByLabelText("Đầu ra khi sinh một shot")).toHaveValue("image");
  });

  it("shows the selected shot's live task in the inspector with a link to the queue", async () => {
    const user = userEvent.setup();
    const base = boardHandler();
    stubApi((request) =>
      request.method === "GET" && request.pathname === "/api/v1/queue/tasks"
        ? {
            status: 200,
            body: makeTaskPage(
              [
                makeQueueTask({ id: "t-run", shot_id: "shot-1", state: "running" }),
                makeQueueTask({ id: "t-ask", shot_id: "shot-2", state: "awaiting_input" }),
                makeQueueTask({ id: "t-bad", shot_id: "shot-3", state: "failed" }),
              ],
              { failed_tasks: 9 },
            ),
          }
        : base(request),
    );
    mount();

    const running = await screen.findByTestId("shot-latest-task");
    expect(running).toHaveTextContent("Đang chạy");
    expect(running).toHaveTextContent("t-run");
    // The router Link is mocked in this file; the real href is covered by the route tests.
    expect(
      within(running).getByRole("link", { name: /Mở Hàng đợi sinh media/ }),
    ).toBeInTheDocument();
    // A running task cannot be restarted from here.
    expect(within(running).queryByRole("button", { name: "Bắt đầu tác vụ mới" })).toBeNull();

    await user.click(screen.getByTestId("shot-card-shot-2"));
    const waiting = await within(await screen.findByTestId("shot-workspace-shot-2")).findByTestId(
      "shot-latest-task",
    );
    expect(waiting).toHaveTextContent("Chờ phản hồi");
    expect(waiting).toHaveTextContent(
      "Nhà cung cấp đang chờ phản hồi. Trả lời trong Hàng đợi sinh media để tiếp tục.",
    );

    await user.click(screen.getByTestId("shot-card-shot-3"));
    const failed = await within(await screen.findByTestId("shot-workspace-shot-3")).findByTestId(
      "shot-latest-task",
    );
    expect(failed).toHaveTextContent("Thất bại");
    expect(within(failed).getByRole("button", { name: "Bắt đầu tác vụ mới" })).toBeEnabled();
  });

  it("explains the selected shot's failed task and starts a new task only after confirmation", async () => {
    const user = userEvent.setup();
    const base = boardHandler();
    const requests = stubApi((request) => {
      if (request.method === "GET" && request.pathname === "/api/v1/queue/tasks") {
        return {
          status: 200,
          body: makeTaskPage([
            makeQueueTask({
              id: "t-bad",
              shot_id: "shot-1",
              state: "failed",
              error_message_redacted: "Provider rejected the prompt.",
              error_category: "provider_rejected",
              retryable: false,
              attempt_count: 3,
            }),
          ]),
        };
      }
      if (request.method === "POST" && request.pathname === "/api/v1/queue/tasks") {
        return { status: 201, body: makeEnqueuedTask({ id: "t-new", created_new: true }) };
      }
      return base(request);
    });
    mount();

    const latest = await screen.findByTestId("shot-latest-task");
    expect(latest).toHaveTextContent("Thất bại");
    expect(latest).toHaveTextContent("lần thử tự động 3/3");
    expect(within(latest).getByTestId("shot-latest-task-error")).toHaveTextContent(
      "Provider rejected the prompt. (provider_rejected)",
    );
    expect(latest).toHaveTextContent(/đánh dấu lỗi này là vĩnh viễn/);

    await user.click(within(latest).getByRole("button", { name: "Bắt đầu tác vụ mới" }));
    const confirm = screen.getByRole("alertdialog");
    expect(confirm).toHaveTextContent("Bắt đầu tác vụ sinh video mới cho Shot 1");
    expect(confirm).toHaveTextContent(/luôn tạo tác vụ mới/);
    expect(requests.filter((r) => r.method === "POST")).toHaveLength(0);

    await user.click(within(confirm).getByRole("button", { name: "Xác nhận tác vụ mới" }));
    await waitFor(() =>
      expect(requests.filter((r) => r.method === "POST").map((r) => r.body)).toEqual([
        expect.objectContaining({ shot_id: "shot-1", force_retry: true }),
      ]),
    );
  });

  it("offers a new task when Generate matched a task that already failed", async () => {
    const user = userEvent.setup();
    const base = boardHandler();
    const requests = stubApi((request) =>
      request.method === "POST" && request.pathname === "/api/v1/queue/tasks"
        ? {
            status: 201,
            body: makeEnqueuedTask({
              id: "task-old",
              state: "failed",
              created_new: (request.body as { force_retry: boolean }).force_retry,
            }),
          }
        : base(request),
    );
    mount();

    await user.click(await screen.findByRole("button", { name: "Sinh take Shot 1 · Hero enters" }));
    await user.click(screen.getByRole("button", { name: "Xác nhận và đưa vào hàng đợi" }));
    const result = await screen.findByTestId("shot-enqueue-result");
    expect(result).toHaveTextContent("Không có lượt sinh mới nào được bắt đầu.");

    await user.click(within(result).getByRole("button", { name: "Bắt đầu tác vụ mới" }));
    await user.click(screen.getByRole("button", { name: "Xác nhận tác vụ mới" }));
    await waitFor(() =>
      expect(
        requests
          .filter((r) => r.method === "POST")
          .map((r) => (r.body as { force_retry: boolean }).force_retry),
      ).toEqual([false, true]),
    );
  });

  it("reloads shots as soon as a running task finishes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const base = boardHandler();
      let taskPolls = 0;
      const requests = stubApi((request) => {
        if (request.method === "GET" && request.pathname === "/api/v1/queue/tasks") {
          taskPolls += 1;
          const state = taskPolls === 1 ? "running" : "succeeded";
          return {
            status: 200,
            body: makeTaskPage([makeQueueTask({ id: "t-1", shot_id: "shot-1", state })]),
          };
        }
        return base(request);
      });
      mount();

      const shotLoads = () =>
        requests.filter((r) => r.pathname === "/api/v1/projects/project-1/shots").length;
      const takeLoads = () =>
        requests.filter((r) => r.pathname === "/api/v1/queue/shots/shot-1/takes").length;
      expect(await screen.findByTestId("shot-latest-task")).toHaveTextContent("Đang chạy");
      expect(shotLoads()).toBe(1);
      const takesBefore = takeLoads();
      // The task poll (2 s while active) sees it finish; shots reload before their own 5 s poll.
      await vi.advanceTimersByTimeAsync(2_500);
      await waitFor(() => expect(shotLoads()).toBe(2));
      await waitFor(() => expect(takeLoads()).toBeGreaterThan(takesBefore));
      await waitFor(() =>
        expect(screen.getByTestId("shot-latest-task")).toHaveTextContent("Thành công"),
      );
      // Nothing is active any more, so shots stop polling.
      const settled = shotLoads();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(shotLoads()).toBe(settled);
    } finally {
      vi.useRealTimers();
    }
  });

  it("polls shots while a task is active and stops with the task query's 30-minute window", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const base = boardHandler();
      const requests = stubApi((request) =>
        request.method === "GET" && request.pathname === "/api/v1/queue/tasks"
          ? {
              status: 200,
              // Waiting on an operator answer for hours keeps the task active.
              body: makeTaskPage([
                makeQueueTask({ id: "t-1", shot_id: "shot-1", state: "awaiting_input" }),
              ]),
            }
          : base(request),
      );
      mount();
      await screen.findByTestId("shot-latest-task");

      const loads = (path: string) => requests.filter((r) => r.pathname === path).length;
      // While the task is active, shots refresh every 5 s.
      const shotsAtStart = loads("/api/v1/projects/project-1/shots");
      await vi.advanceTimersByTimeAsync(11_000);
      expect(loads("/api/v1/projects/project-1/shots")).toBeGreaterThanOrEqual(shotsAtStart + 2);

      await vi.advanceTimersByTimeAsync(31 * 60_000);
      const shotsAtExpiry = loads("/api/v1/projects/project-1/shots");
      const tasksAtExpiry = loads("/api/v1/queue/tasks");
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(loads("/api/v1/projects/project-1/shots")).toBe(shotsAtExpiry);
      expect(loads("/api/v1/queue/tasks")).toBe(tasksAtExpiry);
      // The page says it stopped refreshing and offers a manual refresh.
      expect(screen.getByTestId("shot-board-refresh-stopped")).toHaveTextContent(
        "Đã dừng tự động làm mới",
      );
    } finally {
      vi.useRealTimers();
    }
  }, 30_000); // Simulates ~40 minutes of polling.

  it("does not poll shots on a failed status query and reports the failure", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const base = boardHandler();
      const requests = stubApi((request) =>
        request.method === "GET" && request.pathname === "/api/v1/queue/tasks"
          ? { status: 403, body: { detail: "Forbidden", category: "auth", retryable: false } }
          : base(request),
      );
      mount();

      await screen.findByTestId("shot-workspace-shot-1");
      const alert = await screen.findByText(
        "Phiên làm việc hiện tại không có quyền đọc trạng thái sinh media. Kết nối bằng token quản trị có đủ quyền.",
      );
      expect(alert).toHaveAttribute("role", "alert");
      // The alert sits at the top of the page, above the shots.
      expect(
        alert.compareDocumentPosition(screen.getByTestId("shot-rail")) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      const shotLoads = () =>
        requests.filter((r) => r.pathname === "/api/v1/projects/project-1/shots").length;
      const before = shotLoads();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(shotLoads()).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it("moves focus to the generation setup from the shortcut next to Generate", async () => {
    const user = userEvent.setup();
    const base = boardHandler();
    stubApi((request) =>
      request.pathname === "/api/v1/connections"
        ? {
            status: 200,
            body: [makeConnection(), makeConnection({ id: "conn-live", name: "Live gateway" })],
          }
        : base(request),
    );
    mount();

    await screen.findByText("Chọn một kết nối nhà cung cấp để sinh take.");
    const shortcuts = screen.getAllByRole("button", { name: "Cài đặt sinh media" });
    // The last one sits next to the disabled Generate button.
    await user.click(shortcuts[shortcuts.length - 1]!);
    await waitFor(() => expect(screen.getByLabelText("Kết nối")).toHaveFocus());
  });
});

describe("ShotBoardPage lost-input protection", () => {
  const composerTextbox = () =>
    within(screen.getByTestId("shot-composer")).getByRole("textbox", {
      name: "Mô tả hành động của shot",
    });

  it("keeps the composer draft when another shot is opened and the first one again", async () => {
    const user = userEvent.setup();
    stubApi(boardHandler());
    mount();
    await screen.findByTestId("shot-workspace-shot-1");
    await user.type(composerTextbox(), " and then leaps");
    const typed = (composerTextbox() as HTMLTextAreaElement).value;
    expect(typed).toContain("and then leaps");

    await user.click(screen.getByTestId("shot-card-shot-2"));
    await screen.findByTestId("shot-workspace-shot-2");
    expect(composerTextbox()).not.toHaveValue(typed);

    await user.click(screen.getByTestId("shot-card-shot-1"));
    await screen.findByTestId("shot-workspace-shot-1");
    expect(composerTextbox()).toHaveValue(typed);
  });

  async function openEditorAndType(user: ReturnType<typeof userEvent.setup>, text?: string) {
    await user.click(await screen.findByRole("tab", { name: "Chi tiết" }));
    await user.click(await screen.findByRole("button", { name: "Chỉnh sửa Shot 1 · Hero enters" }));
    const panel = screen.getByTestId("shot-edit-panel-shot-1");
    if (text) await user.type(within(panel).getByLabelText("Hành động"), text);
    return panel;
  }

  it("asks before a shot switch discards unsaved edits in the shot editor", async () => {
    const user = userEvent.setup();
    stubApi(boardHandler());
    mount();
    await openEditorAndType(user, " edited");

    await user.click(screen.getByTestId("shot-card-shot-2"));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Bỏ các chỉnh sửa shot?");
    // Staying keeps the shot and the typed edit.
    await user.click(within(dialog).getByRole("button", { name: "Hủy" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(screen.getByTestId("shot-workspace-shot-1")).toBeInTheDocument();
    expect(
      (
        within(screen.getByTestId("shot-edit-panel-shot-1")).getByLabelText(
          "Hành động",
        ) as HTMLTextAreaElement
      ).value,
    ).toContain("edited");

    // Layout switches ask too; confirming discards the edits and continues.
    await user.click(screen.getByRole("button", { name: "Bảng" }));
    const again = await screen.findByRole("alertdialog");
    await user.click(within(again).getByRole("button", { name: "Bỏ thay đổi và tiếp tục" }));
    expect(await screen.findByTestId("shot-board-page")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByTestId("shot-workspace-shot-1")).not.toBeInTheDocument(),
    );
  });

  it("switches shots without a prompt when the editor has no unsaved edits", async () => {
    const user = userEvent.setup();
    stubApi(boardHandler());
    mount();
    await openEditorAndType(user);
    await user.click(screen.getByTestId("shot-card-shot-2"));
    expect(await screen.findByTestId("shot-workspace-shot-2")).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  describe("Escape closes the workspace only when nothing else could own it", () => {
    const closedToBoard = (onNavigate: ReturnType<typeof vi.fn>) =>
      onNavigate.mock.calls.some(([search]) => (search as ShotBoardSearch).layout === "board");

    it("closes from a focused button, but not during IME composition", async () => {
      const user = userEvent.setup();
      stubApi(boardHandler());
      const { onNavigate } = mount({ shot: "shot-1" });
      const button = await screen.findByRole("button", { name: "Shot sau: Shot 2 · Chase" });
      button.focus();
      fireEvent.keyDown(button, { key: "Escape", isComposing: true });
      expect(closedToBoard(onNavigate)).toBe(false);
      await user.keyboard("{Escape}");
      expect(closedToBoard(onNavigate)).toBe(true);
    });

    it("does nothing while an inline overlay or form is registered as open", async () => {
      stubApi(boardHandler());
      const { onNavigate } = mount({ shot: "shot-1" });
      await screen.findByTestId("shot-workspace-shot-1");
      useOpenOverlayStore.getState().add("test-inline-form");
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(closedToBoard(onNavigate)).toBe(false);
      useOpenOverlayStore.getState().remove("test-inline-form");
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(closedToBoard(onNavigate)).toBe(true);
    });

    it("ignores Escape on media controls and inside dialogs", async () => {
      stubApi(boardHandler());
      const { onNavigate } = mount({ shot: "shot-1" });
      await screen.findByTestId("shot-workspace-shot-1");
      const video = document.createElement("video");
      video.controls = true;
      document.body.append(video);
      fireEvent.keyDown(video, { key: "Escape" });
      video.remove();
      const menu = document.createElement("div");
      menu.setAttribute("role", "menu");
      document.body.append(menu);
      fireEvent.keyDown(menu, { key: "Escape" });
      menu.remove();
      expect(closedToBoard(onNavigate)).toBe(false);
    });

    it("does nothing while the composer holds an unsaved draft or the editor is open", async () => {
      const user = userEvent.setup();
      stubApi(boardHandler());
      const { onNavigate } = mount({ shot: "shot-1" });
      await screen.findByTestId("shot-workspace-shot-1");
      await user.type(composerTextbox(), " more");
      (document.activeElement as HTMLElement | null)?.blur();
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(closedToBoard(onNavigate)).toBe(false);
      expect((composerTextbox() as HTMLTextAreaElement).value).toContain("more");
    });
  });
});
