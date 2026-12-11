import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { routeTree } from "@/app/router";
import type { SetCameraOut, SetDesignOut } from "@/features/set-design/set-utils";
import { useSessionStore } from "@/lib/stores/session-store";

// The real route tree with an in-memory history: the set design stage reads `?set=` and `?cam=`,
// and every edit is the documented request (/locations/{code}/set). Only fetch is stubbed.

const LOCATIONS = [
  {
    id: "bib_lib",
    entry_type: "location",
    code_name: "loc_library",
    display_name: "Library",
    immutable_traits: "",
    mutable_attributes: {
      lighting_rule: "green desk lamp",
      set: {
        walls: { north: "window" },
        floor_plan_asset_id: null,
        cameras: [{ view_asset_id: "ast_view", view_approved: false }],
      },
    },
    reference_asset_ids: [],
    requires_reference_lock: false,
  },
  {
    id: "bib_hall",
    entry_type: "location",
    code_name: "loc_hall",
    display_name: "Hallway",
    immutable_traits: "",
    mutable_attributes: {},
    reference_asset_ids: [],
    requires_reference_lock: false,
  },
];

const CAMERA: SetCameraOut = {
  id: "cam_0000000a",
  label: "C1",
  x: 0.5,
  y: 0.1,
  facing: "south",
  position: "",
  height: "eye_level",
  lens: "normal",
  view_asset_id: "ast_view",
  view_approved: false,
  sentence: "Camera C1 stands near the NORTH wall and looks SOUTH.",
  shot_count: 2,
};

function design(code: string): SetDesignOut {
  return code === "loc_library"
    ? {
        location_code: "loc_library",
        display_name: "Library",
        walls: { north: "window", south: "door" },
        layout: "NORTH wall: window. SOUTH wall: door",
        floor_plan_asset_id: null,
        cameras: [CAMERA],
      }
    : {
        location_code: "loc_hall",
        display_name: "Hallway",
        walls: {},
        layout: "",
        floor_plan_asset_id: null,
        cameras: [],
      };
}

interface Call {
  method: string;
  pathname: string;
  body: unknown;
}

let calls: Call[] = [];
// The sets as the server holds them: every write changes what the next GET returns.
let sets: Record<string, SetDesignOut> = {};

function json(status: number, body: unknown): Response {
  if (status === 204) return new Response(null, { status });
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function mount(url: string) {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [url] }),
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

beforeEach(() => {
  calls = [];
  sets = { loc_library: design("loc_library"), loc_hall: design("loc_hall") };
  useSessionStore.getState().setAdminToken("test-token");
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const { pathname } = new URL(String(input));
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ method, pathname, body });
      const set = pathname.match(/^\/api\/v1\/projects\/project-1\/locations\/([\w-]+)\/set(.*)$/);
      if (pathname === "/healthz") return json(200, { status: "ok" });
      if (pathname === "/api/v1/projects") return json(200, [{ id: "project-1", name: "One" }]);
      if (pathname === "/api/v1/projects/project-1/story-bible") return json(200, LOCATIONS);
      if (pathname === "/api/v1/projects/project-1/shots") return json(200, []);
      if (pathname === "/api/v1/connections") return json(200, []);
      if (pathname === "/api/v1/projects/project-1/reference-image-jobs") {
        return json(200, { items: [], total: 0 });
      }
      if (set) {
        const [, code, rest] = set;
        const current = sets[code];
        if (method === "GET" && rest === "") return json(200, current);
        if (method === "PUT" && rest === "/walls") {
          // As the backend stores them: whitespace collapsed.
          const walls = Object.fromEntries(
            Object.entries((body as { walls: Record<string, string> }).walls).map(([k, v]) => [
              k,
              v.split(/\s+/).filter(Boolean).join(" "),
            ]),
          );
          sets[code] = { ...current, walls };
          return json(200, sets[code]);
        }
        if (method === "POST" && rest === "/cameras") {
          const created = { ...CAMERA, id: "cam_0000000b", label: "C2", ...(body as object) };
          sets[code] = { ...current, cameras: [...current.cameras, created] };
          return json(201, created);
        }
        const cameraId = rest.split("/")[2];
        if (method === "PATCH") {
          const updated = {
            ...current.cameras.find((c) => c.id === cameraId)!,
            ...(body as object),
          };
          sets[code] = {
            ...current,
            cameras: current.cameras.map((c) => (c.id === cameraId ? updated : c)),
          };
          return json(200, updated);
        }
        if (method === "DELETE") {
          sets[code] = { ...current, cameras: current.cameras.filter((c) => c.id !== cameraId) };
          return json(204, null);
        }
      }
      return json(404, { detail: "Not mocked" });
    }),
  );
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useSessionStore.getState().clearAdminToken();
});

const requests = (method: string, suffix: string) =>
  calls.filter((c) => c.method === method && c.pathname.endsWith(suffix));

describe("Set design stage", () => {
  it("lists the locations, deep-links one and writes the selection to the URL", async () => {
    const user = userEvent.setup();
    const router = mount("/projects/project-1/set-design?set=loc_hall");

    expect(await screen.findByRole("heading", { name: "Hallway" })).toBeVisible();
    const nav = screen.getByRole("navigation", { name: /Bối cảnh|Locations/i });
    // The library has a layout but no floor plan yet; the hallway has no layout yet.
    expect(within(nav).getByTestId("set-nav-loc_library")).toHaveTextContent(
      /Chưa có sơ đồ|No floor plan/,
    );
    expect(within(nav).getByTestId("set-nav-loc_hall")).toHaveTextContent(
      /Chưa có bố cục|No layout/,
    );

    await user.click(within(nav).getByTestId("set-nav-loc_library"));
    await waitFor(() => expect(router.state.location.search.set).toBe("loc_library"));
    expect(await screen.findByRole("heading", { name: "Library" })).toBeVisible();
  });

  it("asks before switching location with an unsaved layout", async () => {
    const user = userEvent.setup();
    const router = mount("/projects/project-1/set-design?set=loc_library");
    const east = within(await screen.findByTestId("wall-east")).getByRole("textbox");
    await user.type(east, "framed pictures");
    const nav = screen.getByRole("navigation", { name: /Bối cảnh|Locations/i });
    await user.click(within(nav).getByTestId("set-nav-loc_hall"));
    const dialog = await screen.findByRole("alertdialog");
    expect(router.state.location.search.set).toBe("loc_library");
    await user.click(within(dialog).getByRole("button", { name: /Rời đi|Leave/i }));
    await waitFor(() => expect(router.state.location.search.set).toBe("loc_hall"));
  });

  it("is saved after saving a layout with line breaks (the server collapses whitespace)", async () => {
    const user = userEvent.setup();
    mount("/projects/project-1/set-design?set=loc_library");
    const east = within(await screen.findByTestId("wall-east")).getByRole("textbox");
    await user.type(east, "framed{Enter}pictures");
    await user.click(screen.getByTestId("save-walls"));
    await waitFor(() => expect(requests("PUT", "/set/walls")).toHaveLength(1));
    // Nothing is left to save, so the button is off again.
    await waitFor(() => expect(screen.getByTestId("save-walls")).toBeDisabled());
  });

  it("saves the layout wall by wall, sending only the sides with text", async () => {
    const user = userEvent.setup();
    mount("/projects/project-1/set-design?set=loc_library");
    const east = within(await screen.findByTestId("wall-east")).getByRole("textbox");
    await user.type(east, "framed pictures");
    await user.clear(within(screen.getByTestId("wall-south")).getByRole("textbox"));
    await user.click(screen.getByTestId("save-walls"));
    await waitFor(() => expect(requests("PUT", "/set/walls")).toHaveLength(1));
    expect(requests("PUT", "/set/walls")[0].body).toEqual({
      walls: { north: "window", east: "framed pictures" },
    });
  });

  it("selects a camera from the plan, turns it with the keyboard and approves its view", async () => {
    const user = userEvent.setup();
    const router = mount("/projects/project-1/set-design?set=loc_library");
    const marker = await screen.findByTestId("camera-marker-C1");
    await user.click(marker);
    await waitFor(() => expect(router.state.location.search.cam).toBe("cam_0000000a"));
    expect(await screen.findByTestId("camera-sentence")).toHaveTextContent(
      "Camera C1 stands near the NORTH wall and looks SOUTH.",
    );

    marker.focus();
    await user.keyboard("]");
    await waitFor(() => expect(requests("PATCH", "/cameras/cam_0000000a")).toHaveLength(1));
    expect(requests("PATCH", "/cameras/cam_0000000a")[0].body).toEqual({ facing: "south_west" });

    await user.click(screen.getByTestId("approve-view"));
    await waitFor(() =>
      expect(requests("PATCH", "/cameras/cam_0000000a").map((c) => c.body)).toContainEqual({
        view_approved: true,
      }),
    );
  });

  it("places a camera where the plan is clicked, looking into the room, and selects it", async () => {
    const user = userEvent.setup();
    const router = mount("/projects/project-1/set-design?set=loc_library");
    await screen.findByTestId("camera-marker-C1");
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 200,
      height: 100,
      right: 200,
      bottom: 100,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    // jsdom has no PointerEvent; a MouseEvent carries the coordinates the handler reads.
    vi.stubGlobal("PointerEvent", MouseEvent);
    await user.click(screen.getByTestId("place-camera"));
    const surface = screen.getByTestId("floor-plan-canvas").querySelector("[role=presentation]")!;
    fireEvent.pointerDown(surface, { clientX: 20, clientY: 90 });
    await waitFor(() => expect(requests("POST", "/set/cameras")).toHaveLength(1));
    expect(requests("POST", "/set/cameras")[0].body).toEqual({
      x: 0.1,
      y: 0.9,
      facing: "north_east",
      height: "eye_level",
      lens: "normal",
      position: "",
    });
    // The new camera is selected at once (it is put in the cache before the set is read again).
    await waitFor(() => expect(router.state.location.search.cam).toBe("cam_0000000b"));
    expect(await screen.findByTestId("camera-inspector")).toBeVisible();
  });

  it("deletes a camera after confirmation", async () => {
    const user = userEvent.setup();
    mount("/projects/project-1/set-design?set=loc_library&cam=cam_0000000a");
    await user.click(await screen.findByRole("button", { name: /Xoá máy|Delete camera/i }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: /Xoá máy|Delete camera/i }));
    await waitFor(() => expect(requests("DELETE", "/cameras/cam_0000000a")).toHaveLength(1));
  });

  it("says so when the project has no location", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input) => {
        const { pathname } = new URL(String(input));
        if (pathname === "/healthz") return json(200, { status: "ok" });
        if (pathname === "/api/v1/projects") return json(200, [{ id: "project-1", name: "One" }]);
        if (pathname.endsWith("/story-bible")) return json(200, []);
        if (pathname.endsWith("/shots")) return json(200, []);
        if (pathname.endsWith("/reference-image-jobs")) return json(200, { items: [], total: 0 });
        return json(404, { detail: "Not mocked" });
      }),
    );
    mount("/projects/project-1/set-design");
    expect(await screen.findByTestId("set-design-empty")).toBeVisible();
  });
});
