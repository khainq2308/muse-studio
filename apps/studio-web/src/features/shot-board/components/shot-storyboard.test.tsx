import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LocationSet } from "@/entities/story-bible/set-target";
import { ShotStoryboard } from "@/features/shot-board/components/shot-storyboard";
import { makeShot } from "@/features/shot-board/test-fixtures";

afterEach(() => cleanup());

const library: LocationSet = {
  floorPlanAssetId: null,
  cameras: [
    {
      id: "cam_00000001",
      label: "C1",
      facing: "north",
      x: 0.5,
      y: 0.9,
      viewAssetId: "a1",
      viewApproved: true,
    },
    {
      id: "cam_00000002",
      label: "C2",
      facing: "south",
      x: 0.4,
      y: 0.1,
      viewAssetId: null,
      viewApproved: false,
    },
  ],
};

function renderBoard(shots = defaultShots()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ShotStoryboard
        shots={shots}
        filter="all"
        onOpen={() => undefined}
        locationNames={new Map([["LOC_LIB", "Thư viện"]])}
        cameraLabels={new Map([["shot-1", "C2"]])}
        locationSets={new Map([["LOC_LIB", library]])}
      />
    </QueryClientProvider>,
  );
}

function defaultShots() {
  return [
    makeShot({
      id: "shot-1",
      location_code: "LOC_LIB",
      title: "Không gọi được cảnh sát",
      action_start: "áp điện thoại lên tai",
      action_end: "hạ điện thoại",
      duration_seconds: 4,
      first_frame_asset_id: null,
    }),
    makeShot({
      id: "shot-2",
      sequence_index: 2,
      location_code: "LOC_LIB",
      title: "Kenji bên lò sưởi",
      duration_seconds: 5,
      first_frame_asset_id: null,
      lint_report: [
        { code: "SET_CAMERA_BEHIND", message: "Bàn nằm sau lưng máy", severity: "warning" },
      ],
    }),
  ];
}

describe("ShotStoryboard", () => {
  it("shows each shot's camera, beats, place in the film and what needs attention", () => {
    renderBoard();

    const [first, second] = screen.getAllByRole("button");
    expect(within(first).getByTestId("storyboard-camera-shot-1")).toHaveTextContent("C2");
    expect(first).toHaveTextContent("áp điện thoại lên tai");
    expect(first).toHaveTextContent("hạ điện thoại");
    expect(first).toHaveTextContent("00:00–00:04");
    // The second shot starts where the first ends and has no camera in a set that has cameras.
    expect(second).toHaveTextContent("00:04–00:09");
    expect(second).toHaveTextContent("Chưa gắn máy");
    expect(second).toHaveTextContent("Bàn nằm sau lưng máy");
  });

  it("sums what stands between the scene and generating it", () => {
    renderBoard();

    const checks = screen.getByRole("list", { name: "Kiểm tra trước khi sinh" });
    expect(checks).toHaveTextContent("1 shot chưa gắn máy");
    expect(checks).toHaveTextContent("Góc C2 chưa duyệt");
    expect(checks).toHaveTextContent("1 cảnh báo prompt");
  });

  it("says a scene is ready once every shot has an approved camera and no warning", () => {
    const shots = defaultShots().map((shot) => ({ ...shot, lint_report: [] }));
    const approved: LocationSet = {
      ...library,
      cameras: library.cameras.map((camera) => ({ ...camera, viewApproved: true })),
    };
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <ShotStoryboard
          shots={shots}
          filter="all"
          onOpen={() => undefined}
          cameraLabels={
            new Map([
              ["shot-1", "C2"],
              ["shot-2", "C1"],
            ])
          }
          locationSets={new Map([["LOC_LIB", approved]])}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByRole("list", { name: "Kiểm tra trước khi sinh" })).toHaveTextContent(
      "Sẵn sàng sinh",
    );
  });

  it("picks shots with a checkbox beside, not inside, the card's open button", async () => {
    const user = userEvent.setup();
    const onTogglePick = vi.fn();
    const onOpen = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ShotStoryboard
          shots={defaultShots()}
          filter="all"
          onOpen={onOpen}
          pickedIds={new Set(["shot-2"])}
          onTogglePick={onTogglePick}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByRole("checkbox", { name: /Chọn Shot 2/ })).toBeChecked();
    await user.click(screen.getByRole("checkbox", { name: /Chọn Shot 1/ }));
    expect(onTogglePick).toHaveBeenCalledWith("shot-1");
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("leaves the beats and the size and motion chips out of compact cards", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ShotStoryboard
          shots={defaultShots()}
          filter="all"
          onOpen={() => undefined}
          cameraLabels={new Map([["shot-1", "C2"]])}
          density="compact"
        />
      </QueryClientProvider>,
    );
    const [first] = screen.getAllByRole("button");
    expect(within(first).getByTestId("storyboard-camera-shot-1")).toHaveTextContent("C2");
    expect(first).not.toHaveTextContent("áp điện thoại lên tai");
    expect(first).not.toHaveTextContent("Toàn cảnh");
  });
});
