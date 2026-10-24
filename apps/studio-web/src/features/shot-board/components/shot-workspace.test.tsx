import { cleanup, render, screen, within } from "@testing-library/react";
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
import type { ShotBoardTab } from "@/features/shot-board/search";
import { makeShot } from "@/features/shot-board/test-fixtures";
import { MediaAspectContext, parseMediaAspect } from "@/lib/media/aspect";

afterEach(() => cleanup());

const previous = makeShot({ id: "shot-1", sequence_index: 1, title: "Arrival" });
const shot = makeShot({
  id: "shot-2",
  sequence_index: 2,
  title: "Terrace",
  prompt_final: "Wide, slow pan over the terrace at dawn.",
  continuity_mode: "frame_chain",
  previous_shot_id: "shot-1",
  first_frame_asset_id: "frame-first",
  last_frame_asset_id: "frame-last",
  selected_take_id: "take-1",
});
const following = makeShot({
  id: "shot-3",
  sequence_index: 3,
  title: "Dome",
  previous_shot_id: "shot-2",
});

function renderWorkspace(tab: ShotBoardTab, overrides: { disabledReason?: string | null } = {}) {
  const onGenerate = vi.fn();
  const onTabChange = vi.fn();
  const onSelectShot = vi.fn();
  const onSetUpGeneration = vi.fn();
  render(
    <MediaAspectContext.Provider value={parseMediaAspect("9:16")}>
      <ShotWorkspace
        shot={shot}
        shots={[previous, shot, following]}
        previousInOrder={previous}
        nextInOrder={following}
        onSelectShot={onSelectShot}
        tab={tab}
        onTabChange={onTabChange}
        canGenerate={!overrides.disabledReason}
        generateDisabledReason={overrides.disabledReason ?? null}
        onSetUpGeneration={onSetUpGeneration}
        onGenerate={onGenerate}
        generationSummary="muse-video-v1 · Primary"
        isEditing={false}
        onEdit={() => {}}
        actions={null}
        stage={(composer) => <div data-testid="stage-slot">{composer}</div>}
      />
    </MediaAspectContext.Provider>,
  );
  return { onGenerate, onTabChange, onSelectShot, onSetUpGeneration };
}

describe("ShotWorkspace", () => {
  it("puts the take stage in the centre and generates from the composer", async () => {
    const user = userEvent.setup();
    const { onGenerate, onSetUpGeneration } = renderWorkspace("prompt");

    const workspace = screen.getByTestId("shot-workspace-shot-2");
    expect(within(workspace).getByTestId("stage-slot")).toBeInTheDocument();
    expect(within(workspace).getByRole("heading", { level: 3 })).toHaveTextContent(
      "Shot 2 · Terrace",
    );
    expect(workspace).toHaveTextContent("Wide, slow pan over the terrace at dawn.");

    await user.click(screen.getByRole("button", { name: "Generate Shot 2 · Terrace" }));
    expect(onGenerate).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: /muse-video-v1 · Primary/ }));
    expect(onSetUpGeneration).toHaveBeenCalledTimes(1);
  });

  it("explains why generating is disabled and offers the setup next to it", () => {
    renderWorkspace("prompt", { disabledReason: "Choose a provider connection to generate." });
    expect(screen.getByRole("button", { name: "Generate Shot 2 · Terrace" })).toBeDisabled();
    expect(screen.getByText("Choose a provider connection to generate.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Set up generation" })).toBeInTheDocument();
  });

  it("switches inspector tabs with the arrow keys", async () => {
    const user = userEvent.setup();
    const { onTabChange } = renderWorkspace("prompt");
    expect(screen.getByRole("tab", { name: /^Prompt & lint/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    screen.getByRole("tab", { name: /^Prompt & lint/ }).focus();
    await user.keyboard("{ArrowRight}");
    expect(onTabChange).toHaveBeenLastCalledWith("details");
    // Arrows move from the focused tab, so Left returns to the prompt.
    await user.keyboard("{ArrowLeft}");
    expect(onTabChange).toHaveBeenLastCalledWith("prompt");
    await user.keyboard("{ArrowLeft}");
    expect(onTabChange).toHaveBeenLastCalledWith("continuity");
  });

  it("shows the frame chain around the shot and opens its neighbours", async () => {
    const user = userEvent.setup();
    const { onSelectShot } = renderWorkspace("continuity");

    const panel = screen.getByRole("tabpanel");
    expect(within(panel).getByLabelText("Shot 2 · Terrace first frame")).toHaveAttribute(
      "data-asset-id",
      "frame-first",
    );
    expect(within(panel).getByLabelText("Shot 2 · Terrace last frame")).toHaveAttribute(
      "data-asset-id",
      "frame-last",
    );
    await user.click(within(panel).getByRole("button", { name: "Shot 1 · Arrival" }));
    expect(onSelectShot).toHaveBeenLastCalledWith("shot-1");
    await user.click(within(panel).getByRole("button", { name: "Shot 3 · Dome" }));
    expect(onSelectShot).toHaveBeenLastCalledWith("shot-3");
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
