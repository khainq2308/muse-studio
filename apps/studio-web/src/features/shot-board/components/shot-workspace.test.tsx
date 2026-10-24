import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

// Record which asset each media well asks for; the real component downloads through the API.
vi.mock("@/features/shot-board/components/take-media", () => ({
  TakeMedia: ({
    assetId,
    label,
    variant,
  }: {
    assetId: string | null;
    label: string;
    variant: string;
  }) => <div data-testid={`media-${variant}`} data-asset-id={assetId ?? ""} aria-label={label} />,
}));

import { ShotWorkspace } from "@/features/shot-board/components/shot-workspace";
import { MediaAspectContext, parseMediaAspect } from "@/features/shot-board/media-aspect";
import { makeShot } from "@/features/shot-board/test-fixtures";

afterEach(() => cleanup());

function renderWorkspace(playback: { assetId: string; label: string } | null, ratio = "9:16") {
  return render(workspaceElement(playback, ratio));
}

function workspaceElement(playback: { assetId: string; label: string } | null, ratio = "9:16") {
  const shot = makeShot({
    id: "shot-1",
    first_frame_asset_id: "frame-first",
    last_frame_asset_id: "frame-last",
    selected_take_id: "take-1",
  });
  return (
    <MediaAspectContext.Provider value={parseMediaAspect(ratio)}>
      <ShotWorkspace
        shot={shot}
        shots={[shot]}
        previousInOrder={undefined}
        nextInOrder={undefined}
        onSelectShot={() => {}}
        tab="details"
        onTabChange={() => {}}
        takeCount={1}
        takesFailed={false}
        canGenerate
        generateDisabledReason={null}
        onGenerate={() => {}}
        isEditing={false}
        onEdit={() => {}}
        actions={null}
        takesPanel={null}
        playback={playback}
      />
    </MediaAspectContext.Provider>
  );
}

describe("ShotWorkspace viewer", () => {
  it("shows the last frame large and plays the selected take only on request", async () => {
    const user = userEvent.setup();
    renderWorkspace({ assetId: "video-1", label: "Take 1" });

    const viewer = screen.getByTestId("shot-viewer");
    expect(viewer.querySelector('[data-testid="media-hero"]')).toHaveAttribute(
      "data-asset-id",
      "frame-last",
    );
    // No component asks for the video before Play.
    expect(document.querySelector('[data-asset-id="video-1"]')).toBeNull();

    await user.click(screen.getByRole("button", { name: "Play Take 1" }));
    expect(viewer.querySelector('[data-testid="media-hero"]')).toHaveAttribute(
      "data-asset-id",
      "video-1",
    );

    await user.click(screen.getByRole("button", { name: "Show last frame" }));
    expect(viewer.querySelector('[data-testid="media-hero"]')).toHaveAttribute(
      "data-asset-id",
      "frame-last",
    );
  });

  it("does not start a different take's video on its own", async () => {
    const user = userEvent.setup();
    const { rerender } = renderWorkspace({ assetId: "video-1", label: "Take 1" });
    await user.click(screen.getByRole("button", { name: "Play Take 1" }));

    // Another take becomes the selected one while the first is playing.
    rerender(workspaceElement({ assetId: "video-2", label: "Take 2" }));
    expect(
      screen.getByTestId("shot-viewer").querySelector('[data-testid="media-hero"]'),
    ).toHaveAttribute("data-asset-id", "frame-last");
    expect(document.querySelector('[data-asset-id="video-2"]')).toBeNull();
    expect(screen.getByRole("button", { name: "Play Take 2" })).toBeInTheDocument();
  });

  it("offers no Play button without a selected take video", () => {
    renderWorkspace(null);
    expect(screen.queryByRole("button", { name: /^Play/ })).toBeNull();
  });

  it("sizes a portrait viewer by height and a landscape viewer by width", () => {
    renderWorkspace(null, "9:16");
    expect(screen.getByTestId("shot-viewer").className).toContain("h-[min(58vh,540px)]");
    cleanup();
    renderWorkspace(null, "16:9");
    expect(screen.getByTestId("shot-viewer")).toHaveStyle({ aspectRatio: "16 / 9" });
  });
});

describe("parseMediaAspect", () => {
  it("reads W:H project ratios and falls back to 16:9", () => {
    expect(parseMediaAspect("9:16")).toEqual({ ratio: "9 / 16", portrait: true });
    expect(parseMediaAspect("21:9")).toEqual({ ratio: "21 / 9", portrait: false });
    expect(parseMediaAspect("square")).toEqual({ ratio: "16 / 9", portrait: false });
    expect(parseMediaAspect("0:9")).toEqual({ ratio: "16 / 9", portrait: false });
    expect(parseMediaAspect(undefined)).toEqual({ ratio: "16 / 9", portrait: false });
  });
});
