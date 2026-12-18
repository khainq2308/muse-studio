import type { StoryBibleEntity } from "@/entities/story-bible/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FirstFrameBatchDialog } from "@/features/shot-board/components/first-frame-batch-dialog";
import {
  summarizeFirstFrameJobs,
  type FirstFrameBatchProgress,
} from "@/features/shot-board/first-frame-activity";
import { makeConnection, makeShot } from "@/features/shot-board/test-fixtures";
import { queryKeys } from "@/lib/api/queryKeys";
import { useSessionStore } from "@/lib/stores/session-store";
import type { ReactNode } from "react";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, params }: { children: ReactNode; params: Record<string, string> }) => (
    <a href={`/projects/${params.projectId}/${params.module}`}>{children}</a>
  ),
}));

function job(id: string, shotId: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    target_kind: "shot_first_frame",
    target_id: shotId,
    batch_id: null as string | null,
    state: "queued",
    connection_id: "conn_gw",
    model_id: "muse-image",
    aspect_ratio: "16:9",
    prompt: "p",
    reference_asset_ids: [],
    external_task_id: null,
    result_asset_id: null,
    error_message: null,
    question: null,
    stale: false,
    created_at: "2026-10-27T00:00:00Z",
    finished_at: null,
    ...overrides,
  };
}

const SHOTS = [
  makeShot({ id: "sht_a", title: "Arrival", first_frame_asset_id: null }),
  makeShot({ id: "sht_b", title: "Butler", first_frame_asset_id: null }),
  makeShot({ id: "sht_c", title: "Clock", first_frame_asset_id: "ast_old" }),
  makeShot({
    id: "sht_d",
    title: "Door",
    continuity_mode: "frame_chain",
    previous_shot_id: "sht_c",
  }),
];

function stubApi(listItems: () => unknown[]) {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ method, path: url.pathname + url.search, body });
      if (url.pathname === "/api/v1/connections") {
        return Response.json([
          makeConnection({ id: "conn_mock", name: "Mock", provider_type: "mock" }),
          makeConnection({ id: "conn_gw", name: "Gateway", provider_type: "muse2api" }),
        ]);
      }
      if (method === "POST" && /\/(reply|cancel)$/.test(url.pathname)) {
        return Response.json(job("rij_b", "sht_b", { state: "running" }));
      }
      if (method === "POST") {
        return Response.json(
          {
            batch_id: "batch_new",
            jobs: [job("rij_a", "sht_a"), job("rij_b", "sht_b")],
            skipped: [
              { shot_id: "sht_c", reason: "has_first_frame" },
              { shot_id: "sht_d", reason: "chained" },
            ],
          },
          { status: 202 },
        );
      }
      return Response.json({ items: listItems() });
    }),
  );
  return calls;
}

function renderDialog(
  batch: FirstFrameBatchProgress | null = null,
  shots: ReturnType<typeof makeShot>[] = SHOTS,
  entities?: ReadonlyMap<string, StoryBibleEntity>,
  selectedShotIds?: readonly string[],
  onStarted?: () => void,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const element = (current: FirstFrameBatchProgress | null) => (
    <QueryClientProvider client={client}>
      <FirstFrameBatchDialog
        open
        onOpenChange={vi.fn()}
        projectId="proj_1"
        shots={shots}
        entities={entities}
        selectedShotIds={selectedShotIds}
        onStarted={onStarted}
        preferredConnectionId=""
        batch={current}
        progressError={false}
        onRefreshProgress={vi.fn()}
      />
    </QueryClientProvider>
  );
  const view = render(element(batch));
  return {
    invalidate,
    rerender: (next: FirstFrameBatchProgress | null) => view.rerender(element(next)),
  };
}

function batchOf(jobs: ReturnType<typeof job>[]): FirstFrameBatchProgress {
  return summarizeFirstFrameJobs(jobs as never).batch!;
}

beforeEach(() => {
  useSessionStore.setState({ adminToken: "", sessionVersion: 0 });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("FirstFrameBatchDialog", () => {
  it("draws only the shots picked on the storyboard and keeps an older finished batch aside", async () => {
    const calls = stubApi(() => []);
    const user = userEvent.setup();
    const finished = batchOf([
      job("img_old", "sht_a", { state: "succeeded", batch_id: "batch_old" }),
    ]);
    renderDialog(finished, SHOTS, undefined, ["sht_b", "sht_c"]);

    expect(screen.getByTestId("first-frame-batch-selection")).toHaveTextContent(
      "Chỉ các shot đã chọn: 2 shot",
    );
    // Of the two picked shots one has no first frame yet; the other already has one.
    expect(screen.getByTestId("first-frame-batch-counts")).toHaveTextContent(
      "1 shot chưa có khung đầu",
    );
    const startButton = await screen.findByRole("button", { name: "Tạo 1 ảnh khung đầu" });
    await waitFor(() => expect(startButton).toBeEnabled());
    await user.click(startButton);
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "POST",
        path: "/api/v1/projects/proj_1/first-frame-images",
        body: {
          connection_id: "conn_gw",
          model_id: "muse-image",
          only_missing: true,
          skip_logic_review: false,
          shot_ids: ["sht_b", "sht_c"],
        },
      }),
    );
  });

  it("notes the shots to draw whose set camera will not help, without blocking", async () => {
    stubApi(() => []);
    const library = {
      code_name: "loc_library",
      entry_type: "location",
      mutable_attributes: {
        set: {
          cameras: [
            { id: "cam_0000000a", label: "C1", view_asset_id: "ast_v", view_approved: true },
            { id: "cam_0000000b", label: "C2", view_asset_id: null, view_approved: false },
          ],
        },
      },
    } as unknown as StoryBibleEntity;
    const at = (id: string, camera?: string, frame: string | null = null) =>
      makeShot({
        id,
        location_code: "loc_library",
        first_frame_asset_id: frame,
        shot_state: camera ? { set_camera: camera } : null,
      });
    renderDialog(
      null,
      // Approved camera, no camera, unapproved camera, and one that already has a frame.
      [at("s1", "cam_0000000a"), at("s2"), at("s3", "cam_0000000b"), at("s4", undefined, "ast")],
      new Map([["loc_library", library]]),
    );
    const notes = screen.getByTestId("first-frame-batch-set-notes");
    expect(notes).toHaveTextContent("1 shot ở bối cảnh đã có máy quay nhưng chưa gắn máy");
    expect(notes).toHaveTextContent("1 shot dùng máy quay chưa duyệt ảnh góc nhìn");
    // Redrawing the shots that have a frame counts them too.
    await userEvent.click(screen.getByRole("checkbox"));
    expect(screen.getByTestId("first-frame-batch-set-notes")).toHaveTextContent(
      "2 shot ở bối cảnh đã có máy quay nhưng chưa gắn máy",
    );
  });

  it("counts what will be rendered and lets existing first frames be regenerated", async () => {
    stubApi(() => []);
    const user = userEvent.setup();
    renderDialog();
    const counts = screen.getByTestId("first-frame-batch-counts");
    expect(counts).toHaveTextContent("2 shot chưa có khung đầu sẽ được tạo.");
    expect(counts).toHaveTextContent("1 shot đã có khung đầu (bỏ qua).");
    expect(counts).toHaveTextContent("1 shot nối khung lấy khung đầu từ shot trước (bỏ qua).");
    expect(await screen.findByRole("button", { name: "Tạo 2 ảnh khung đầu" })).toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: /Tạo lại cả 1 shot/ }));
    expect(screen.getByRole("button", { name: "Tạo 3 ảnh khung đầu" })).toBeInTheDocument();
    expect(screen.getByText(/tốn 3 lượt ảnh/)).toBeInTheDocument();
  });

  it("reports a batch it started once, so the storyboard can put the picks away", async () => {
    stubApi(() => []);
    const user = userEvent.setup();
    const onStarted = vi.fn();
    renderDialog(null, SHOTS, undefined, ["sht_a"], onStarted);
    const startButton = await screen.findByRole("button", { name: "Tạo 1 ảnh khung đầu" });
    await waitFor(() => expect(startButton).toBeEnabled());
    await user.click(startButton);
    await waitFor(() => expect(onStarted).toHaveBeenCalledTimes(1));
  });

  it("starts the batch on the image connection and refreshes the job list", async () => {
    const calls = stubApi(() => []);
    const user = userEvent.setup();
    const { invalidate } = renderDialog();
    const startButton = await screen.findByRole("button", { name: "Tạo 2 ảnh khung đầu" });
    await waitFor(() => expect(startButton).toBeEnabled());
    expect(screen.getByLabelText("Kết nối")).toHaveValue("conn_gw");
    await user.click(startButton);
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "POST",
        path: "/api/v1/projects/proj_1/first-frame-images",
        body: {
          connection_id: "conn_gw",
          model_id: "muse-image",
          only_missing: true,
          skip_logic_review: false,
        },
      }),
    );
    await waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({
        queryKey: queryKeys.referenceImageJobs(0, "proj_1", "shot_first_frame"),
      }),
    );
  });

  it("shows the server's batch progress, retries only failed shots and puts a finished batch aside", async () => {
    const calls = stubApi(() => []);
    const user = userEvent.setup();
    const running = batchOf([
      job("rij_b", "sht_b", { batch_id: "rib_1" }),
      job("rij_a", "sht_a", { batch_id: "rib_1", state: "running" }),
    ]);
    const { rerender } = renderDialog(running);
    const progress = screen.getByTestId("first-frame-batch-progress");
    expect(within(progress).getByRole("status")).toHaveTextContent("Đã xong 0/2 ảnh · 0 lỗi");
    expect(screen.queryByRole("button", { name: "Tạo loạt mới" })).not.toBeInTheDocument();

    rerender(
      batchOf([
        job("rij_b", "sht_b", {
          batch_id: "rib_1",
          state: "failed",
          error_message: "[x] declined",
        }),
        job("rij_a", "sht_a", { batch_id: "rib_1", state: "succeeded", result_asset_id: "ast_a" }),
      ]),
    );
    expect(within(progress).getByRole("status")).toHaveTextContent("Đã xong 1/2 ảnh · 1 lỗi");
    expect(screen.getByTestId("first-frame-batch-failed")).toHaveTextContent(
      "Butler: [x] declined",
    );

    await user.click(screen.getByRole("button", { name: "Thử lại 1 ảnh lỗi" }));
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "POST").slice(-1)[0]?.body).toEqual({
        connection_id: "conn_gw",
        model_id: "muse-image",
        shot_ids: ["sht_b"],
        only_missing: true,
        skip_logic_review: false,
      }),
    );

    await user.click(screen.getByRole("button", { name: "Tạo loạt mới" }));
    expect(screen.getByTestId("first-frame-batch-counts")).toBeInTheDocument();
  });

  it("never redraws a failed shot that has a first frame by now, and says why", async () => {
    const calls = stubApi(() => []);
    const user = userEvent.setup();
    renderDialog(
      batchOf([
        // sht_c got its frame another way after this job failed (attached, or kept from before).
        job("rij_c", "sht_c", { batch_id: "rib_1", state: "failed", error_message: "[x] boom" }),
        job("rij_b", "sht_b", { batch_id: "rib_1", state: "failed", error_message: "[x] boom" }),
      ]),
    );

    expect(screen.getByTestId("first-frame-batch-kept")).toHaveTextContent(
      "1 ảnh lỗi thuộc shot nay đã có khung đầu",
    );
    await user.click(screen.getByRole("button", { name: "Thử lại 1 ảnh lỗi" }));
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "POST").slice(-1)[0]?.body).toEqual({
        connection_id: "conn_gw",
        model_id: "muse-image",
        shot_ids: ["sht_b"],
        only_missing: true,
        skip_logic_review: false,
      }),
    );
  });

  it("offers no retry when every failed shot already has a first frame", () => {
    stubApi(() => []);
    renderDialog(
      batchOf([job("rij_c", "sht_c", { batch_id: "rib_1", state: "failed", error_message: "x" })]),
    );
    expect(screen.queryByRole("button", { name: /Thử lại/ })).not.toBeInTheDocument();
    expect(screen.getByTestId("first-frame-batch-kept")).toBeInTheDocument();
  });

  it("lists a stalled image once, not as a failure, and retries it with the failed one", async () => {
    const calls = stubApi(() => []);
    const user = userEvent.setup();
    renderDialog(
      batchOf([
        job("rij_b", "sht_b", { batch_id: "rib_1", state: "running", stale: true }),
        job("rij_a", "sht_a", { batch_id: "rib_1", state: "failed", error_message: "[x] boom" }),
      ]),
    );

    const progress = screen.getByTestId("first-frame-batch-progress");
    expect(within(progress).getByRole("status")).toHaveTextContent("Đã xong 0/2 ảnh · 1 lỗi");
    expect(screen.getByTestId("first-frame-batch-failed")).toHaveTextContent(
      "Butler: Worker đã ngừng báo tiến độ cho ảnh này.",
    );
    expect(screen.getByTestId("first-frame-batch-failed")).not.toHaveTextContent("{{count}}");

    await user.click(screen.getByRole("button", { name: "Thử lại 2 ảnh lỗi" }));
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "POST").slice(-1)[0]?.body).toEqual({
        connection_id: "conn_gw",
        model_id: "muse-image",
        shot_ids: ["sht_a", "sht_b"],
        only_missing: true,
        skip_logic_review: false,
      }),
    );
  });

  it("offers the image model's question and retries that shot with the operator's answer", async () => {
    const calls = stubApi(() => []);
    const user = userEvent.setup();
    renderDialog(
      batchOf([
        job("rij_b", "sht_b", {
          batch_id: "rib_1",
          state: "failed",
          prompt: "Opening frame of the butler",
          error_message: "Provider asked for input",
          question: {
            kind: "question",
            text: "I can't do that close-up. Try a wider hallway shot?",
            options: ["Yes, try the wider hallway version"],
          },
        }),
      ]),
    );
    const question = screen.getByTestId("provider-question");
    expect(question).toHaveTextContent("I can't do that close-up. Try a wider hallway shot?");
    await user.click(
      within(question).getByRole("button", { name: "Yes, try the wider hallway version" }),
    );
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "POST").slice(-1)[0]).toEqual({
        method: "POST",
        path: "/api/v1/projects/proj_1/shots/sht_b/first-frame-image",
        body: {
          connection_id: "conn_gw",
          model_id: "muse-image",
          prompt:
            "Opening frame of the butler\n\nDirector's direction for this image (answering the image model's earlier question): Yes, try the wider hallway version",
        },
      }),
    );
    expect(await screen.findByText(/đã gửi lại/)).toBeInTheDocument();
  });

  it("answers a waiting image model in its open conversation, or skips the image", async () => {
    const calls = stubApi(() => []);
    const user = userEvent.setup();
    const asking = job("rij_b", "sht_b", {
      batch_id: "rib_1",
      state: "awaiting_input",
      question: {
        kind: "question",
        text: "Try a wider hallway shot?",
        options: ["Yes, the wider one"],
      },
    });
    renderDialog(batchOf([asking, job("rij_a", "sht_a", { batch_id: "rib_1" })]));
    const waiting = screen.getByTestId("first-frame-batch-waiting");
    expect(waiting).toHaveTextContent("Butler · model ảnh đang hỏi bạn");
    expect(within(waiting).getByText(/không tốn thêm lượt ảnh/)).toBeInTheDocument();

    await user.click(within(waiting).getByRole("button", { name: "Yes, the wider one" }));
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "POST")).toContainEqual({
        method: "POST",
        path: "/api/v1/projects/proj_1/reference-image-jobs/rij_b/reply",
        body: { choice: "Yes, the wider one" },
      }),
    );
    // No new image job is started for an answer.
    expect(calls.some((c) => c.path.endsWith("/first-frame-image"))).toBe(false);

    await user.click(within(waiting).getByRole("button", { name: "Bỏ qua ảnh này" }));
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "POST").slice(-1)[0]?.path).toBe(
        "/api/v1/projects/proj_1/reference-image-jobs/rij_b/cancel",
      ),
    );
  });

  it("says when muse.ai asked once and the request was sent again in a new conversation", () => {
    stubApi(() => []);
    renderDialog(
      batchOf([
        job("rij_b", "sht_b", {
          batch_id: "rib_1",
          state: "running",
          question: { kind: "question", text: "Try a wider shot?", options: [] },
        }),
      ]),
    );
    const retrying = screen.getByTestId("first-frame-batch-retrying");
    expect(retrying).toHaveTextContent("Butler · muse.ai đã hỏi lại một lần");
    expect(retrying).toHaveTextContent("Try a wider shot?");
    expect(screen.queryByTestId("first-frame-batch-waiting")).toBeNull();
  });

  it("stops at the logic-review gate and can draw anyway on purpose", async () => {
    const calls: Array<{ body: unknown }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === "/api/v1/connections") {
          return Response.json([
            makeConnection({ id: "conn_gw", name: "Gateway", provider_type: "muse2api" }),
          ]);
        }
        if ((init?.method ?? "GET") === "POST") {
          const body = JSON.parse(String(init?.body));
          calls.push({ body });
          if (!body.skip_logic_review) {
            return Response.json(
              {
                detail: "Rà logic còn 2 lỗi chặn (shot 2, shot 5). Sửa kịch bản rồi rà lại.",
                category: "logic_review_blockers",
                retryable: false,
              },
              { status: 422 },
            );
          }
          return Response.json({ batch_id: "batch_new", jobs: [], skipped: [] }, { status: 202 });
        }
        return Response.json({ items: [] });
      }),
    );
    const user = userEvent.setup();
    renderDialog();
    const startButton = await screen.findByRole("button", { name: "Tạo 2 ảnh khung đầu" });
    await waitFor(() => expect(startButton).toBeEnabled());
    await user.click(startButton);

    const gate = await screen.findByTestId("first-frame-logic-gate");
    expect(gate).toHaveTextContent("Rà logic còn 2 lỗi chặn (shot 2, shot 5)");
    expect(within(gate).getByRole("link", { name: "Mở bước rà logic" })).toHaveAttribute(
      "href",
      "/projects/proj_1/script-studio",
    );
    await user.click(within(gate).getByRole("button", { name: "Vẫn tạo khung đầu" }));
    await waitFor(() =>
      expect(calls[calls.length - 1]?.body).toMatchObject({ skip_logic_review: true }),
    );
  });
});
