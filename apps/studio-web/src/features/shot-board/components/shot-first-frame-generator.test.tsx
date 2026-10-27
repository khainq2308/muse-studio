import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ShotFirstFrameGenerator } from "@/features/shot-board/components/shot-first-frame-generator";
import { makeConnection, makeShot } from "@/features/shot-board/test-fixtures";
import { queryKeys } from "@/lib/api/queryKeys";
import { useSessionStore } from "@/lib/stores/session-store";

type Handler = (method: string, path: string, body: unknown) => { status: number; body: unknown };

function stubApi(handler: Handler) {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const path = new URL(String(input)).pathname;
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ method, path, body });
      const response = handler(method, path, body);
      return new Response(JSON.stringify(response.body), {
        status: response.status,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  return calls;
}

function wrap(node: ReactNode, client: QueryClient) {
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

const JOB = {
  id: "rij_1",
  target_kind: "shot_first_frame",
  target_id: "sht_1",
  connection_id: "conn_gw",
  model_id: "muse-image",
  aspect_ratio: "16:9",
  prompt: "Opening frame",
  reference_asset_ids: ["ast_conan"],
  external_task_id: null,
  result_asset_id: null,
  error_message: null,
  question: null,
  stale: false,
  created_at: "2026-10-27T00:00:00Z",
  finished_at: null,
};

const CONNECTIONS = [
  makeConnection({ id: "conn_mock", name: "Mock", provider_type: "mock" }),
  makeConnection({ id: "conn_gw", name: "Gateway", provider_type: "muse2api" }),
];

beforeEach(() => {
  useSessionStore.setState({ adminToken: "", sessionVersion: 0 });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ShotFirstFrameGenerator", () => {
  it("starts a first-frame job on a muse2api connection and refreshes the shots when it succeeds", async () => {
    const calls = stubApi((method, path) => {
      if (path === "/api/v1/connections") return { status: 200, body: CONNECTIONS };
      if (method === "POST") return { status: 202, body: JOB };
      return { status: 200, body: { ...JOB, state: "succeeded", result_asset_id: "ast_frame" } };
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const user = userEvent.setup();
    wrap(
      <ShotFirstFrameGenerator
        projectId="proj_1"
        shot={makeShot({ id: "sht_1", title: "Ba người tiến đến cửa chính" })}
        preferredConnectionId="conn_mock"
      />,
      client,
    );

    const button = await screen.findByRole("button", { name: "Tạo khung đầu" });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    // The mock connection cannot render images, so only the gateway is offered.
    expect(screen.getByLabelText("Connection")).toHaveValue("conn_gw");
    await user.click(screen.getByRole("button", { name: "Tạo ảnh" }));

    expect(await screen.findByText("Đã tạo ảnh xong.")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(calls).toContainEqual({
      method: "POST",
      path: "/api/v1/projects/proj_1/shots/sht_1/first-frame-image",
      body: { connection_id: "conn_gw", model_id: "muse-image" },
    });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.projectShots(0, "proj_1") });
  });

  it("is unavailable for a shot chained to the previous one", async () => {
    stubApi(() => ({ status: 200, body: CONNECTIONS }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    wrap(
      <ShotFirstFrameGenerator
        projectId="proj_1"
        shot={makeShot({ continuity_mode: "frame_chain", previous_shot_id: "sht_0" })}
        preferredConnectionId=""
      />,
      client,
    );
    expect(
      await screen.findByText(/lấy khung đầu từ khung cuối của shot trước/),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tạo khung đầu" })).toBeDisabled();
  });

  it("offers to regenerate when the shot already has a first frame", async () => {
    stubApi(() => ({ status: 200, body: CONNECTIONS }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const user = userEvent.setup();
    wrap(
      <ShotFirstFrameGenerator
        projectId="proj_1"
        shot={makeShot({ first_frame_asset_id: "ast_old" })}
        preferredConnectionId=""
      />,
      client,
    );
    const button = await screen.findByRole("button", { name: "Tạo lại khung đầu" });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    expect(screen.getByRole("alertdialog")).toHaveTextContent(/sẽ được thay bằng ảnh mới/);
  });
});
