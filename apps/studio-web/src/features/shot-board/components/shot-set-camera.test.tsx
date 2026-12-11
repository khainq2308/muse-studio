import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReferenceImageJob } from "@/entities/reference-image/state";
import type { StoryBibleEntity } from "@/entities/story-bible/api";
import { useSessionStore } from "@/lib/stores/session-store";

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    params,
    search,
    children,
    ...rest
  }: {
    params?: Record<string, string>;
    search?: Record<string, string | undefined>;
    children: ReactNode;
  } & Record<string, unknown>) => (
    <a
      href={`/projects/${params?.projectId}/${params?.module}`}
      data-search={JSON.stringify(search ?? {})}
      className={rest.className as string}
    >
      {children}
    </a>
  ),
}));

import { ShotReferenceRoles } from "@/features/shot-board/components/shot-reference-roles";
import { ShotSetCamera } from "@/features/shot-board/components/shot-set-camera";
import { makeShot } from "@/features/shot-board/test-fixtures";

const LIBRARY = {
  id: "bib_lib",
  entry_type: "location",
  code_name: "loc_library",
  display_name: "Library",
  immutable_traits: "",
  mutable_attributes: {
    set: {
      floor_plan_asset_id: null,
      cameras: [
        {
          id: "cam_0000000a",
          label: "C1",
          facing: "north",
          x: 0.5,
          y: 0.9,
          view_asset_id: "ast_v",
          view_approved: true,
        },
        {
          id: "cam_0000000b",
          label: "C2",
          facing: "south",
          x: 0.5,
          y: 0.1,
          view_asset_id: "ast_w",
          view_approved: false,
        },
      ],
    },
  },
  reference_asset_ids: [],
  requires_reference_lock: false,
} as unknown as StoryBibleEntity;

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

function renderCamera(shot = makeShot(), location: StoryBibleEntity | undefined = LIBRARY) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ShotSetCamera projectId="proj_1" shot={shot} location={location} />
    </QueryClientProvider>,
  );
}

beforeEach(() => useSessionStore.setState({ adminToken: "token", sessionVersion: 0 }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ShotSetCamera", () => {
  it("lists the location's cameras with their view state and sets the shot's camera", async () => {
    const calls = stubApi();
    renderCamera(makeShot({ id: "sht_1", location_code: "loc_library", shot_state: null }));
    const select = screen.getByTestId("shot-set-camera-select");
    expect(
      within(select)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Không dùng máy (ảnh bối cảnh chung)", "C1 · ảnh đã duyệt", "C2 · ảnh chờ duyệt"]);
    expect(screen.getByTestId("shot-set-camera")).toHaveTextContent(
      "Khung đầu dùng ảnh bối cảnh chung",
    );
    await userEvent.selectOptions(select, "cam_0000000b");
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "PATCH").map((c) => c.body)).toEqual([
        { set_camera_id: "cam_0000000b" },
      ]),
    );
  });

  it("says when the chosen camera's view is not approved, and clears the camera", async () => {
    const calls = stubApi();
    renderCamera(
      makeShot({
        id: "sht_1",
        location_code: "loc_library",
        shot_state: { set_camera: "cam_0000000b" },
      }),
    );
    expect(screen.getByTestId("shot-set-camera")).toHaveTextContent(
      "Ảnh góc nhìn của máy C2 chưa được duyệt",
    );
    const link = screen.getByRole("link", { name: /Mở phim trường/ });
    expect(link).toHaveAttribute("href", "/projects/proj_1/set-design");
    expect(link).toHaveAttribute(
      "data-search",
      JSON.stringify({ set: "loc_library", cam: "cam_0000000b" }),
    );
    await userEvent.selectOptions(screen.getByTestId("shot-set-camera-select"), "");
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "PATCH").map((c) => c.body)).toEqual([
        { set_camera_id: null },
      ]),
    );
  });

  it("points to the set stage when the location has no cameras, and hides without a location", () => {
    stubApi();
    renderCamera(makeShot({ location_code: "loc_hall" }), {
      ...LIBRARY,
      code_name: "loc_hall",
      display_name: "Hall",
      mutable_attributes: {},
    } as StoryBibleEntity);
    expect(screen.getByTestId("shot-set-camera")).toHaveTextContent(
      "Bối cảnh Hall chưa có máy quay",
    );
    expect(screen.queryByTestId("shot-set-camera-select")).not.toBeInTheDocument();
    cleanup();
    // A shot without a location (or one the Story Bible does not have) shows nothing.
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ShotSetCamera projectId="proj_1" shot={makeShot()} location={undefined} />
      </QueryClientProvider>,
    );
    expect(screen.queryByTestId("shot-set-camera")).not.toBeInTheDocument();
  });
});

describe("ShotReferenceRoles", () => {
  const slots = [
    { asset_id: "a1", slot_class: "style", reason: "style image", character: null },
    { asset_id: "a2", slot_class: "character", reason: "speaker", character: "char_ran" },
    { asset_id: "a3", slot_class: "set_view", reason: "camera view of the set", character: null },
    {
      asset_id: "a4",
      slot_class: "operator_shot",
      reason: "operator image (layout)",
      character: null,
    },
  ];
  const job = (extra: Record<string, unknown>) =>
    ({ reference_selection: { slots, coverage: {} }, ...extra }) as unknown as ReferenceImageJob;
  const entities = new Map([["char_ran", { display_name: "Ran Mori" } as StoryBibleEntity]]);

  it("numbers the images of the job that drew the frame on screen, with their roles", () => {
    render(
      <ShotReferenceRoles
        job={job({ state: "succeeded", result_asset_id: "ast_frame" })}
        firstFrameAssetId="ast_frame"
        entities={entities}
      />,
    );
    expect(screen.getByTestId("shot-reference-roles")).toHaveTextContent(
      "Ảnh đã gửi ở khung đầu gần nhất",
    );
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Ảnh 1Phong cách vẽ",
      "Ảnh 2Nhận diện Ran Mori",
      "Ảnh 3Góc nhìn máy quay (bố cục phòng)",
      "Ảnh 4Bố cục do bạn chọn",
    ]);
  });

  it("says a render is under way, and stays silent about a job that is not the frame on screen", () => {
    render(<ShotReferenceRoles job={job({ state: "running" })} firstFrameAssetId="ast_old" />);
    expect(screen.getByTestId("shot-reference-roles")).toHaveTextContent(
      "Ảnh đang gửi cho lượt khung đầu đang sinh",
    );
    cleanup();
    // Failed: the frame on screen was drawn by another job.
    render(<ShotReferenceRoles job={job({ state: "failed" })} firstFrameAssetId="ast_old" />);
    expect(screen.queryByTestId("shot-reference-roles")).not.toBeInTheDocument();
    cleanup();
    // Succeeded, but the frame was replaced since (attached by hand or chained).
    render(
      <ShotReferenceRoles
        job={job({ state: "succeeded", result_asset_id: "ast_new" })}
        firstFrameAssetId="ast_other"
      />,
    );
    expect(screen.queryByTestId("shot-reference-roles")).not.toBeInTheDocument();
    cleanup();
    render(<ShotReferenceRoles job={undefined} firstFrameAssetId={null} />);
    expect(screen.queryByTestId("shot-reference-roles")).not.toBeInTheDocument();
  });
});
