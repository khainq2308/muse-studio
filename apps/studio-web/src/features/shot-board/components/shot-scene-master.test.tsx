import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ShotSceneMaster } from "@/features/shot-board/components/shot-scene-master";
import { makeShot } from "@/features/shot-board/test-fixtures";
import { useSessionStore } from "@/lib/stores/session-store";

function stubApi() {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ method: init?.method ?? "GET", path: new URL(String(input)).pathname, body });
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  return calls;
}

function renderMaster(shot = makeShot(), sceneMaster?: ReturnType<typeof makeShot>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ShotSceneMaster projectId="proj_1" shot={shot} sceneMaster={sceneMaster} />
    </QueryClientProvider>,
  );
}

beforeEach(() => useSessionStore.setState({ adminToken: "token", sessionVersion: 0 }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ShotSceneMaster", () => {
  it("makes the shot's first frame the scene master", async () => {
    const calls = stubApi();
    renderMaster(makeShot({ id: "sht_1", first_frame_asset_id: "ast_f" }));
    expect(screen.getByTestId("shot-scene-master")).toHaveTextContent("Cảnh chưa có khung gốc");
    await userEvent.click(screen.getByRole("button", { name: "Đặt làm khung gốc của cảnh" }));
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "PATCH").map((c) => c.body)).toEqual([
        { is_scene_master: true },
      ]),
    );
  });

  it("names the scene's master when another shot holds it, and hides without a frame", () => {
    stubApi();
    const master = makeShot({ id: "sht_m", title: "Toàn cảnh thư viện", is_scene_master: true });
    renderMaster(makeShot({ id: "sht_2", first_frame_asset_id: "ast_f" }), master);
    expect(screen.getByTestId("shot-scene-master")).toHaveTextContent("Toàn cảnh thư viện");
    cleanup();
    renderMaster(makeShot({ first_frame_asset_id: null }));
    expect(screen.queryByTestId("shot-scene-master")).not.toBeInTheDocument();
  });
});
