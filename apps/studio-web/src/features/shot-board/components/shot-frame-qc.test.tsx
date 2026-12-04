import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ShotFrameQc } from "@/features/shot-board/components/shot-frame-qc";
import {
  isQcInFlight,
  QC_POLL_WINDOW_MS,
  uncheckedFirstFrameShots,
  type FirstFrameQc,
} from "@/features/shot-board/state";
import { makeConnection, makeShot } from "@/features/shot-board/test-fixtures";
import { useSessionStore } from "@/lib/stores/session-store";

function stubApi() {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const path = new URL(String(input)).pathname;
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ method, path, body });
      const payload =
        path === "/api/v1/connections"
          ? [makeConnection({ id: "conn_gw", name: "Gateway", provider_type: "muse2api" })]
          : { queued: ["sht_1"], skipped: [] };
      return new Response(JSON.stringify(payload), {
        status: method === "POST" ? 202 : 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  return calls;
}

const REVIEW: FirstFrameQc = {
  state: "done",
  asset_id: "ast_frame",
  current: true,
  outdated: false,
  verdict: "review",
  characters: [
    {
      code: "char_conan",
      present: true,
      matches_reference: true,
      screen_side: "right",
      facing: "left",
      notes: "",
    },
    {
      code: "char_kenji",
      present: false,
      matches_reference: false,
      screen_side: "absent",
      facing: "unknown",
      notes: "",
    },
  ],
  framing_ok: true,
  continuity_ok: true,
  direction_ok: true,
  issues: [
    "char_kenji is missing from the frame.",
    "char_conan holds the watch in the wrong hand.",
  ],
  queued_at: "2026-10-30T00:00:00Z",
  checked_at: "2026-10-30T00:01:00Z",
};

function renderQc(qc: FirstFrameQc | null, uncheckedCount = 1) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ShotFrameQc
        projectId="proj_1"
        shot={makeShot({ id: "sht_1", first_frame_asset_id: "ast_frame", first_frame_qc: qc })}
        preferredConnectionId="conn_gw"
        characterNames={new Map([["char_conan", "Conan Edogawa"]])}
        uncheckedCount={uncheckedCount}
      />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  useSessionStore.setState({ adminToken: "token", sessionVersion: 0 });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ShotFrameQc", () => {
  it("shows a review verdict with each character and the issues", async () => {
    stubApi();
    renderQc(REVIEW);
    const card = await screen.findByTestId("shot-frame-qc");
    expect(within(card).getByTestId("shot-frame-qc-badge")).toHaveTextContent("Cần xem");
    const characters = within(card).getByRole("list", { name: "Nhân vật trong khung" });
    expect(characters).toHaveTextContent("Conan Edogawa· phải · nhìn trái");
    expect(characters).toHaveTextContent("char_kenji· vắng");
    const issues = within(card).getByTestId("shot-frame-qc-issues");
    // A code with no Story Bible name stays as it is; a known one reads as the character's name.
    expect(issues).toHaveTextContent("char_kenji is missing from the frame.");
    expect(issues).toHaveTextContent("Conan Edogawa holds the watch in the wrong hand.");
  });

  it("does not flag a character the check had no identity image for", async () => {
    stubApi();
    const textOnly: FirstFrameQc = {
      ...REVIEW,
      characters: [
        {
          code: "char_conan",
          present: true,
          matches_reference: null,
          screen_side: "right",
          facing: "left",
          notes: "",
        },
      ],
    };
    renderQc(textOnly);
    const characters = await screen.findByRole("list", { name: "Nhân vật trong khung" });
    const chip = within(characters)
      .getByText(/Conan Edogawa/)
      .closest("li");
    expect(chip?.className).not.toContain("text-warning");
  });

  it("checks this shot, and every unchecked frame on request", async () => {
    const calls = stubApi();
    renderQc(null, 12);
    const card = await screen.findByTestId("shot-frame-qc");
    expect(within(card).getByTestId("shot-frame-qc-badge")).toHaveTextContent("Chưa kiểm tra");
    const check = within(card).getByRole("button", { name: "Kiểm tra" });
    await waitFor(() => expect(check).toBeEnabled());
    await userEvent.click(check);
    await userEvent.click(
      within(card).getByRole("button", { name: "Kiểm tra 12 khung chưa kiểm tra" }),
    );
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "POST").map((c) => c.body)).toEqual([
        { connection_id: "conn_gw", model_id: null, shot_ids: ["sht_1"], only_unchecked: false },
        { connection_id: "conn_gw", model_id: null, shot_ids: null, only_unchecked: true },
      ]),
    );
  });

  it("asks to check again a result of the older, less strict check", async () => {
    stubApi();
    renderQc({ ...REVIEW, verdict: "pass", issues: [], outdated: true });
    expect(await screen.findByTestId("shot-frame-qc-badge")).toHaveTextContent("Cần kiểm tra lại");
  });

  it("marks a result of an older frame as stale", async () => {
    stubApi();
    renderQc({ ...REVIEW, current: false });
    expect(await screen.findByTestId("shot-frame-qc-badge")).toHaveTextContent("Khung đã đổi");
    expect(screen.queryByTestId("shot-frame-qc-issues")).not.toBeInTheDocument();
  });
});

describe("first-frame QC helpers", () => {
  it("polls only while a check is queued or running within its window", () => {
    const queuedAt = Date.parse("2026-10-30T00:00:00Z");
    const queued = { ...REVIEW, state: "queued" as const, queued_at: "2026-10-30T00:00:00Z" };
    expect(isQcInFlight(queued, queuedAt + 1000)).toBe(true);
    expect(isQcInFlight(queued, queuedAt + QC_POLL_WINDOW_MS + 1)).toBe(false);
    expect(isQcInFlight(REVIEW)).toBe(false);
    expect(isQcInFlight(null)).toBe(false);
  });

  it("counts frames without a finished check of the current frame", () => {
    const shots = [
      makeShot({ id: "a", first_frame_asset_id: null }),
      makeShot({ id: "b", first_frame_asset_id: "f", first_frame_qc: null }),
      makeShot({ id: "c", first_frame_asset_id: "f", first_frame_qc: REVIEW }),
      makeShot({
        id: "d",
        first_frame_asset_id: "f",
        first_frame_qc: { ...REVIEW, current: false },
      }),
      makeShot({
        id: "o",
        first_frame_asset_id: "f",
        first_frame_qc: { ...REVIEW, outdated: true },
      }),
      makeShot({
        id: "e",
        first_frame_asset_id: "f",
        first_frame_qc: { ...REVIEW, state: "failed" },
      }),
    ];
    expect(uncheckedFirstFrameShots(shots).map((s) => s.id)).toEqual(["b", "d", "o", "e"]);
  });
});
