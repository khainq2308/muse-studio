import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CameraSuggestions } from "@/features/shot-board/components/camera-suggestions";
import { makeShot } from "@/features/shot-board/test-fixtures";
import { useSessionStore } from "@/lib/stores/session-store";

const SHOTS = [1, 2, 3, 4, 5].map((n) =>
  makeShot({ id: `shot-${n}`, sequence_index: n, title: `Beat ${n}` }),
);

function suggestion(n: number, overrides: Record<string, unknown> = {}) {
  return {
    shot_id: `shot-${n}`,
    location_code: "LOC_LIB",
    current_camera_id: null,
    current_camera_label: null,
    current_behind: [],
    camera_id: "cam_00000001",
    camera_label: "C1",
    view_approved: true,
    seen: ["desk"],
    ...overrides,
  };
}

function stubApi(list: unknown[]) {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ method, path: url.pathname, body });
      if (method === "PATCH") return Response.json(makeShot());
      return Response.json(list);
    }),
  );
  return calls;
}

function renderPanel() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <CameraSuggestions projectId="proj_1" shots={SHOTS} />
    </QueryClientProvider>,
  );
}

beforeEach(() => useSessionStore.setState({ adminToken: "", sessionVersion: 0 }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("CameraSuggestions", () => {
  it("says why each camera is suggested and applies one shot's camera", async () => {
    const calls = stubApi([
      suggestion(1),
      suggestion(2, {
        current_camera_id: "cam_00000002",
        current_camera_label: "C2",
        current_behind: ["fireplace"],
        camera_label: "C4",
        camera_id: "cam_00000004",
        seen: ["fireplace"],
        view_approved: false,
      }),
    ]);
    const user = userEvent.setup();
    renderPanel();

    const first = await screen.findByTestId("camera-suggestion-shot-1");
    expect(first).toHaveTextContent("Chưa gắn máy");
    expect(first).toHaveTextContent("Shot nhắc bàn làm việc; máy C1 thấy rõ.");
    const second = screen.getByTestId("camera-suggestion-shot-2");
    expect(second).toHaveTextContent("lò sưởi nằm sau lưng C2; máy C4 nhìn thấy.");
    expect(second).toHaveTextContent("góc này chưa duyệt ảnh");

    await user.click(within(second).getByRole("button", { name: /Áp dụng/ }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: "PATCH",
        path: "/api/v1/projects/proj_1/shots/shot-2",
        body: { set_camera_id: "cam_00000004" },
      }),
    );
    expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(1);
  });

  it("folds a long list and applies every suggestion one shot after another", async () => {
    const calls = stubApi([1, 2, 3, 4, 5].map((n) => suggestion(n)));
    const user = userEvent.setup();
    renderPanel();

    expect(await screen.findByRole("heading", { name: "Gợi ý máy quay · 5" })).toBeInTheDocument();
    expect(screen.queryByTestId("camera-suggestion-shot-4")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Xem thêm 2" }));
    expect(screen.getByTestId("camera-suggestion-shot-5")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Áp dụng cả 5" }));
    await waitFor(() => expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(5));
    expect(calls.filter((c) => c.method === "PATCH").map((c) => c.path)).toEqual(
      [1, 2, 3, 4, 5].map((n) => `/api/v1/projects/proj_1/shots/shot-${n}`),
    );
  });

  it("renders nothing without suggestions and can be put aside", async () => {
    stubApi([suggestion(1)]);
    const user = userEvent.setup();
    renderPanel();
    await user.click(await screen.findByRole("button", { name: "Ẩn gợi ý" }));
    expect(screen.queryByTestId("camera-suggestions")).not.toBeInTheDocument();

    cleanup();
    stubApi([]);
    renderPanel();
    await waitFor(() => expect(screen.queryByTestId("camera-suggestions")).not.toBeInTheDocument());
  });
});
