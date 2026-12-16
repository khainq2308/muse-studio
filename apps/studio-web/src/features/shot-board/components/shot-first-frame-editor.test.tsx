import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ShotFirstFrameEditor } from "@/features/shot-board/components/shot-first-frame-editor";
import { makeConnection, makeShot } from "@/features/shot-board/test-fixtures";
import { useSessionStore } from "@/lib/stores/session-store";

const JOB = {
  id: "rij_edit",
  target_kind: "shot_first_frame",
  target_id: "sht_1",
  connection_id: "conn_gw",
  model_id: "muse-image",
  aspect_ratio: "16:9",
  prompt: "Redraw",
  reference_asset_ids: ["ast_frame"],
  external_task_id: null,
  result_asset_id: null,
  error_message: null,
  question: null,
  stale: false,
  state: "queued",
  created_at: "2026-12-16T00:00:00Z",
  finished_at: null,
};

function stubApi() {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const path = new URL(String(input)).pathname;
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ method, path, body });
      if (path === "/api/v1/connections")
        return Response.json([
          makeConnection({ id: "conn_gw", name: "Gateway", provider_type: "muse2api" }),
        ]);
      if (method === "POST") return Response.json(JOB, { status: 202 });
      return Response.json(JOB);
    }),
  );
  return calls;
}

beforeEach(() => {
  useSessionStore.setState({ adminToken: "", sessionVersion: 0 });
  // jsdom has no PointerEvent: without it fireEvent.pointer* drops clientX/clientY.
  if (!("PointerEvent" in window)) vi.stubGlobal("PointerEvent", MouseEvent);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderEditor() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <ShotFirstFrameEditor
        projectId="proj_1"
        shot={makeShot({ id: "sht_1", title: "Porch", first_frame_asset_id: "ast_frame" })}
        preferredConnectionId="conn_gw"
      />
    </QueryClientProvider>,
  );
}

describe("ShotFirstFrameEditor", () => {
  it("sends the one change with the boxed area after the cost is confirmed", async () => {
    const calls = stubApi();
    const user = userEvent.setup();
    renderEditor();

    await user.click(screen.getByRole("button", { name: "Sửa khung đầu bằng một câu" }));
    const submit = await screen.findByRole("button", { name: "Sửa khung đầu" });
    // Nothing to send until the change is written.
    expect(submit).toBeDisabled();
    expect(screen.getByText("Ghi điều cần đổi (ít nhất 3 ký tự).")).toBeInTheDocument();

    const canvas = screen.getByTestId("first-frame-editor-canvas");
    canvas.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        width: 200,
        height: 100,
        right: 200,
        bottom: 100,
        x: 0,
        y: 0,
      }) as DOMRect;
    fireEvent.pointerDown(canvas, { clientX: 20, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(canvas, { clientX: 120, clientY: 60, pointerId: 1 });
    fireEvent.pointerUp(canvas, { clientX: 120, clientY: 60, pointerId: 1 });
    expect(screen.getByText("Đã khoanh vùng cần sửa")).toBeInTheDocument();

    await user.type(screen.getByLabelText("Cần đổi gì"), "đổi chiếc ô thành màu đỏ");
    await waitFor(() => expect(submit).toBeEnabled());
    await user.click(submit);
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Đổi: đổi chiếc ô thành màu đỏ");
    expect(dialog).toHaveTextContent("Chỉ trong vùng đã khoanh");
    await user.click(screen.getByRole("button", { name: /Xác nhận|Tạo/ }));

    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "POST",
        path: "/api/v1/projects/proj_1/shots/sht_1/first-frame-image/edit",
        body: {
          connection_id: "conn_gw",
          model_id: "muse-image",
          instruction: "đổi chiếc ô thành màu đỏ",
          region: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 },
        },
      }),
    );
  });

  it("drops a click that is too small to be an area", async () => {
    stubApi();
    const user = userEvent.setup();
    renderEditor();
    await user.click(screen.getByRole("button", { name: "Sửa khung đầu bằng một câu" }));
    const canvas = screen.getByTestId("first-frame-editor-canvas");
    canvas.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        width: 200,
        height: 100,
        right: 200,
        bottom: 100,
        x: 0,
        y: 0,
      }) as DOMRect;
    fireEvent.pointerDown(canvas, { clientX: 20, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(canvas, { clientX: 21, clientY: 11, pointerId: 1 });
    fireEvent.pointerUp(canvas, { pointerId: 1 });
    expect(screen.getByText("Chưa khoanh vùng: sửa trên cả khung")).toBeInTheDocument();
  });
});
