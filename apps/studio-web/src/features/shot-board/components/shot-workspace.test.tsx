import type { ReactNode } from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { act, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

import { useComposerDraftStore } from "@/features/shot-board/composer-draft-store";
import { ShotWorkspace } from "@/features/shot-board/components/shot-workspace";
import type { ShotBoardTab } from "@/features/shot-board/search";
import { makeShot } from "@/features/shot-board/test-fixtures";
import { MediaAspectContext, parseMediaAspect } from "@/lib/media/aspect";

beforeEach(() => useComposerDraftStore.setState({ drafts: {} }));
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

function renderWorkspace(
  tab: ShotBoardTab,
  overrides: {
    disabledReason?: string | null;
    composerError?: string | null;
    isSavingAction?: boolean;
    isEditing?: boolean;
    confirmOpen?: boolean;
    actions?: ReactNode;
    shot?: typeof shot;
  } = {},
) {
  const onGenerate = vi.fn();
  const onTabChange = vi.fn();
  const onSelectShot = vi.fn();
  const onSetUpGeneration = vi.fn();
  const onOpenBoard = vi.fn();
  const element = (current: typeof shot) => (
    <MediaAspectContext.Provider value={parseMediaAspect("9:16")}>
      <ShotWorkspace
        projectId="project-1"
        shot={current}
        shots={[previous, shot, following]}
        position={{ scene: 1, index: 2, total: 3 }}
        previousInOrder={previous}
        nextInOrder={following}
        onSelectShot={onSelectShot}
        onOpenBoard={onOpenBoard}
        tab={tab}
        onTabChange={onTabChange}
        canGenerate={!overrides.disabledReason}
        generateDisabledReason={overrides.disabledReason ?? null}
        onSetUpGeneration={onSetUpGeneration}
        onGenerate={onGenerate}
        composerError={overrides.composerError ?? null}
        isSavingAction={overrides.isSavingAction ?? false}
        confirmOpen={overrides.confirmOpen ?? false}
        generationSummary="muse-video-v1 · Primary"
        isEditing={overrides.isEditing ?? false}
        onEdit={() => {}}
        actions={overrides.actions ?? null}
        stage={(composer) => <div data-testid="stage-slot">{composer}</div>}
      />
    </MediaAspectContext.Provider>
  );
  const view = render(element(overrides.shot ?? shot));
  const rerenderWith = (next: typeof shot) => view.rerender(element(next));
  return { onGenerate, onTabChange, onSelectShot, onSetUpGeneration, onOpenBoard, rerenderWith };
}

describe("ShotWorkspace", () => {
  it("puts the take stage in the centre and generates from the composer", async () => {
    const user = userEvent.setup();
    const { onGenerate, onSetUpGeneration, onOpenBoard } = renderWorkspace("prompt");

    const workspace = screen.getByTestId("shot-workspace-shot-2");
    expect(within(workspace).getByTestId("stage-slot")).toBeInTheDocument();
    // The title is shown; the full label stays the heading's accessible name.
    expect(
      within(workspace).getByRole("heading", { level: 3, name: "Shot 2 · Terrace" }),
    ).toBeInTheDocument();
    expect(workspace).toHaveTextContent("Cảnh 1");
    expect(workspace).toHaveTextContent("Shot 2 / 3");
    expect(screen.getByTestId("shot-take-status")).toHaveTextContent("Đã chọn take");
    expect(workspace).toHaveTextContent("Wide, slow pan over the terrace at dawn.");

    // The composer starts from the shot's action and generates with the edited text.
    const composer = within(screen.getByTestId("shot-composer"));
    const action = composer.getByRole("textbox", { name: "Mô tả hành động của shot" });
    expect(action).toHaveValue(shot.action);
    await user.click(screen.getByRole("button", { name: "Sinh take Shot 2 · Terrace" }));
    expect(onGenerate).toHaveBeenLastCalledWith(shot.action);
    await user.clear(action);
    // Typing a "g" in the composer does not trigger the G shortcut.
    await user.type(action, "Slow glide at dusk");
    expect(onGenerate).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Sinh take Shot 2 · Terrace" }));
    expect(onGenerate).toHaveBeenLastCalledWith("Slow glide at dusk");
    expect(onGenerate).toHaveBeenCalledTimes(2);

    // Outside text fields, G generates.
    await user.keyboard("g");
    expect(onGenerate).toHaveBeenCalledTimes(3);
    expect(onGenerate).toHaveBeenLastCalledWith("Slow glide at dusk");

    await user.click(composer.getByRole("button", { name: "muse-video-v1 · Primary" }));
    expect(onSetUpGeneration).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Bảng" }));
    expect(onOpenBoard).toHaveBeenCalledTimes(1);
  });

  it("shows a failed action save on the composer and blocks generating while saving", async () => {
    renderWorkspace("prompt", { composerError: "Hành động không hợp lệ" });
    expect(within(screen.getByTestId("shot-composer")).getByRole("alert")).toHaveTextContent(
      "Hành động không hợp lệ",
    );
    cleanup();

    renderWorkspace("prompt", { isSavingAction: true });
    expect(screen.getByRole("textbox", { name: "Mô tả hành động của shot" })).toHaveAttribute(
      "readonly",
    );
    expect(screen.getByRole("button", { name: /Đang lưu… Shot 2 · Terrace/ })).toBeDisabled();
  });

  it("follows an action saved elsewhere unless the user has edited the draft", async () => {
    const user = userEvent.setup();
    const { rerenderWith } = renderWorkspace("prompt");
    const action = screen.getByRole("textbox", { name: "Mô tả hành động của shot" });
    // Saved from the shot editor: the untouched draft follows it, so Generate keeps it.
    rerenderWith({ ...shot, action: "Saved from the editor" });
    expect(action).toHaveValue("Saved from the editor");

    await user.clear(action);
    await user.type(action, "My own draft");
    expect(screen.getByText(/sẽ được lưu vào shot/)).toBeVisible();
    // A later server change does not overwrite the user's own edit.
    rerenderWith({ ...shot, action: "Changed again" });
    expect(action).toHaveValue("My own draft");
  });

  it("checks the action before saving it", async () => {
    const user = userEvent.setup();
    const { onGenerate } = renderWorkspace("prompt");
    await user.clear(screen.getByRole("textbox", { name: "Mô tả hành động của shot" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Mô tả hành động không được để trống.");
    expect(screen.getByRole("button", { name: "Sinh take Shot 2 · Terrace" })).toBeDisabled();
    expect(onGenerate).not.toHaveBeenCalled();
  });

  it("freezes the composer and ignores G while the editor or the confirmation is open", async () => {
    const user = userEvent.setup();
    const editing = renderWorkspace("prompt", { isEditing: true });
    expect(screen.getByRole("textbox", { name: "Mô tả hành động của shot" })).toHaveAttribute(
      "readonly",
    );
    expect(screen.getByText(/Trình sửa shot đang mở/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Sinh take Shot 2 · Terrace" })).toBeDisabled();
    await user.keyboard("g");
    expect(editing.onGenerate).not.toHaveBeenCalled();
    cleanup();

    const confirming = renderWorkspace("prompt", {
      confirmOpen: true,
      actions: (
        <div role="alertdialog" aria-label="Confirm">
          <button type="button">Huỷ</button>
        </div>
      ),
    });
    expect(screen.getByRole("textbox", { name: "Mô tả hành động của shot" })).toHaveAttribute(
      "readonly",
    );
    // G inside the confirmation (or anywhere while it is open) does not reopen it.
    screen.getByRole("button", { name: "Huỷ" }).focus();
    await user.keyboard("g");
    document.body.focus();
    await user.keyboard("g");
    expect(confirming.onGenerate).not.toHaveBeenCalled();
  });

  it("explains why generating is disabled and offers the setup next to it", () => {
    renderWorkspace("prompt", { disabledReason: "Chọn một kết nối nhà cung cấp để sinh take." });
    expect(screen.getByRole("button", { name: "Sinh take Shot 2 · Terrace" })).toBeDisabled();
    expect(screen.getByText("Chọn một kết nối nhà cung cấp để sinh take.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cài đặt sinh media" })).toBeInTheDocument();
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
    expect(within(panel).getByLabelText("Frame đầu của Shot 2 · Terrace")).toHaveAttribute(
      "data-asset-id",
      "frame-first",
    );
    expect(within(panel).getByLabelText("Frame cuối của Shot 2 · Terrace")).toHaveAttribute(
      "data-asset-id",
      "frame-last",
    );
    await user.click(within(panel).getByRole("button", { name: "Shot 1 · Arrival" }));
    expect(onSelectShot).toHaveBeenLastCalledWith("shot-1");
    await user.click(within(panel).getByRole("button", { name: "Shot 3 · Dome" }));
    expect(onSelectShot).toHaveBeenLastCalledWith("shot-3");
  });
});

describe("ShotWorkspace cut check", () => {
  it("says a frame-chained shot starts from the previous shot's last frame", () => {
    renderWorkspace("continuity");
    const cut = screen.getByTestId("cut-check");
    expect(cut).toHaveTextContent("Cú cắt từ Shot 1 · Arrival");
    expect(cut).toHaveTextContent("khung đầu lấy thẳng từ khung cuối shot trước");
  });

  it("shows how the previous shot ends beside this opening, with the first-frame check", () => {
    renderWorkspace("continuity", {
      shot: {
        ...shot,
        continuity_mode: "standard",
        action_start: "Ran opens the door",
        first_frame_qc: {
          state: "done",
          current: true,
          outdated: false,
          continuity_ok: false,
          issues: ["the umbrella is closed but was open"],
        },
      },
    });
    const cut = screen.getByTestId("cut-check");
    expect(within(cut).getByLabelText("Khung đầu của Shot 2 · Terrace sau cú cắt")).toHaveAttribute(
      "data-asset-id",
      "frame-first",
    );
    expect(cut).toHaveTextContent("Ran opens the door");
    expect(cut).toHaveTextContent("QC khung đầu: lệch với cách shot trước kết thúc.");
    expect(cut).toHaveTextContent("the umbrella is closed but was open");
  });

  it("asks to compare by eye when the first frame has no check", () => {
    renderWorkspace("continuity", { shot: { ...shot, continuity_mode: "standard" } });
    expect(screen.getByTestId("cut-check")).toHaveTextContent("so bằng mắt hai khung trên");
  });
});

describe("ShotWorkspace composer draft", () => {
  const textbox = () => screen.getByRole("textbox", { name: "Mô tả hành động của shot" });

  it("restores typed text after the workspace is remounted for another shot and back", async () => {
    const user = userEvent.setup();
    const first = renderWorkspace("prompt");
    await user.clear(textbox());
    await user.type(textbox(), "Unsent idea");
    cleanup();
    // Another shot opens (remounted by key) and then the first one again.
    renderWorkspace("prompt", { shot: previous });
    expect(textbox()).toHaveValue(previous.action);
    cleanup();
    renderWorkspace("prompt");
    expect(textbox()).toHaveValue("Unsent idea");
    expect(first.onGenerate).not.toHaveBeenCalled();
  });

  it("drops the draft once the saved action catches up, so it follows later changes", async () => {
    const user = userEvent.setup();
    const { rerenderWith } = renderWorkspace("prompt");
    await user.clear(textbox());
    await user.type(textbox(), "Saved elsewhere");
    expect(Object.keys(useComposerDraftStore.getState().drafts)).toHaveLength(1);
    rerenderWith({ ...shot, action: "Saved elsewhere" });
    expect(Object.keys(useComposerDraftStore.getState().drafts)).toHaveLength(0);
    rerenderWith({ ...shot, action: "Changed later" });
    expect(textbox()).toHaveValue("Changed later");
  });

  it("keeps drafts of different projects apart", async () => {
    const user = userEvent.setup();
    renderWorkspace("prompt");
    await user.type(textbox(), " extra");
    expect(useComposerDraftStore.getState().drafts["project-1:shot-2"]).toBe(
      `${shot.action} extra`,
    );
    expect(useComposerDraftStore.getState().drafts["project-2:shot-2"]).toBeUndefined();
  });
});

describe("ShotWorkspace G shortcut", () => {
  it("accepts a capital G (Caps Lock or Shift) but not with Ctrl, Cmd or Alt held", () => {
    const { onGenerate } = renderWorkspace("prompt");
    fireEvent.keyDown(document.body, { key: "G" });
    expect(onGenerate).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document.body, { key: "g", ctrlKey: true });
    fireEvent.keyDown(document.body, { key: "g", metaKey: true });
    fireEvent.keyDown(document.body, { key: "g", altKey: true });
    expect(onGenerate).toHaveBeenCalledTimes(1);
  });

  it("ignores IME composition, tabs, ARIA text widgets and open dialogs", () => {
    const { onGenerate } = renderWorkspace("prompt");
    fireEvent.keyDown(document.body, { key: "g", isComposing: true });
    fireEvent.keyDown(screen.getAllByRole("tab")[0]!, { key: "g" });
    const box = document.createElement("div");
    box.setAttribute("role", "textbox");
    document.body.append(box);
    fireEvent.keyDown(box, { key: "g" });
    box.remove();
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.append(dialog);
    fireEvent.keyDown(dialog, { key: "g" });
    dialog.remove();
    expect(onGenerate).not.toHaveBeenCalled();
    act(() => undefined);
  });
});

describe("ShotWorkspace labels and chips", () => {
  it("translates known shot size and motion and falls back to the raw value", () => {
    renderWorkspace("prompt", {
      shot: { ...shot, shot_size: "close_up", camera_motion: "whip_pan" },
    });
    const panel = screen.getByTestId("shot-tab-panel-prompt");
    expect(panel).toHaveTextContent("Cận cảnh");
    expect(panel).toHaveTextContent("whip pan");
    expect(panel).not.toHaveTextContent("close_up");
  });

  it("names the real first-frame source: the previous shot only when frame-chained (ADR-020)", () => {
    const chip = () =>
      within(screen.getByTestId("shot-composer")).getByTitle(/Nguồn của khung hình đầu tiên/)
        .textContent;
    const { rerenderWith } = renderWorkspace("prompt", {
      shot: { ...shot, continuity_mode: "frame_chain", first_frame_asset_id: null },
    });
    expect(chip()).toBe("Frame đầu: Shot 1");
    rerenderWith({ ...shot, continuity_mode: "standard", first_frame_asset_id: "asset-frame" });
    expect(chip()).toBe("Frame đầu: ảnh đã đặt");
    rerenderWith({ ...shot, continuity_mode: "standard", first_frame_asset_id: null });
    expect(chip()).not.toContain("Shot 1");
  });

  it("marks the composer chips as information with a tooltip, not as buttons", () => {
    renderWorkspace("prompt");
    const duration = within(screen.getByTestId("shot-composer")).getByTitle(/Thời lượng shot/);
    expect(duration.tagName).toBe("SPAN");
    expect(duration).not.toHaveAttribute("role");
    expect(duration.className).toContain("cursor-default");
    expect(screen.getByTestId("shot-composer")).toHaveClass("focus-ring-within");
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
