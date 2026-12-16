import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ShotFirstFrameHistory } from "@/features/shot-board/components/shot-first-frame-history";
import { makeShot } from "@/features/shot-board/test-fixtures";
import { useSessionStore } from "@/lib/stores/session-store";

function job(id: string, resultAssetId: string | null, state: string, finishedAt: string) {
  return {
    id,
    target_kind: "shot_first_frame",
    target_id: "sht_1",
    connection_id: "conn_gw",
    model_id: "muse-image",
    aspect_ratio: "16:9",
    prompt: "Frame",
    reference_asset_ids: [],
    external_task_id: null,
    result_asset_id: resultAssetId,
    error_message: null,
    question: null,
    stale: false,
    state,
    created_at: finishedAt,
    finished_at: finishedAt,
  };
}

function stubApi(items: unknown[]) {
  const calls: Array<{ method: string; path: string; search: string; body: unknown }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ method, path: url.pathname, search: url.search, body });
      if (url.pathname.endsWith("/reference-image-jobs")) return Response.json({ items });
      if (method === "PATCH") return Response.json(makeShot({ id: "sht_1", ...body }));
      return new Response(null, { status: 404 });
    }),
  );
  return calls;
}

beforeEach(() => useSessionStore.setState({ adminToken: "", sessionVersion: 0 }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderHistory() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ShotFirstFrameHistory
        projectId="proj_1"
        shot={makeShot({ id: "sht_1", first_frame_asset_id: "ast_new" })}
      />
    </QueryClientProvider>,
  );
}

describe("ShotFirstFrameHistory", () => {
  it("stays hidden while the shot has had only one frame", async () => {
    const calls = stubApi([
      job("rij_2", "ast_new", "succeeded", "2026-12-16T02:00:00Z"),
      job("rij_1", null, "failed", "2026-12-16T01:00:00Z"),
    ]);
    const { container } = renderHistory();
    await waitFor(() => expect(calls.length).toBeGreaterThan(0));
    expect(calls[0]?.search).toContain("target_id=sht_1");
    expect(container).toBeEmptyDOMElement();
  });

  it("marks the frame in use and puts an older one back without a new job", async () => {
    const calls = stubApi([
      job("rij_3", "ast_new", "succeeded", "2026-12-16T03:00:00Z"),
      job("rij_2", "ast_new", "succeeded", "2026-12-16T02:00:00Z"),
      job("rij_1", "ast_old", "succeeded", "2026-12-16T01:00:00Z"),
    ]);
    const user = userEvent.setup();
    renderHistory();

    await user.click(await screen.findByRole("button", { name: "Lịch sử khung đầu (2)" }));
    const current = screen.getByTestId("first-frame-version-ast_new");
    expect(current).toHaveTextContent("Bản 2");
    expect(current).toHaveTextContent("Đang dùng");
    const old = screen.getByTestId("first-frame-version-ast_old");
    expect(old).toHaveTextContent("Bản 1");

    await user.click(screen.getByRole("button", { name: "Dùng khung này" }));
    await waitFor(() => expect(calls.some((call) => call.method === "PATCH")).toBe(true));
    const patch = calls.find((call) => call.method === "PATCH");
    expect(patch?.path).toBe("/api/v1/projects/proj_1/shots/sht_1");
    expect(patch?.body).toEqual({ first_frame_asset_id: "ast_old" });
    expect(calls.some((call) => call.method === "POST")).toBe(false);
  });
});
