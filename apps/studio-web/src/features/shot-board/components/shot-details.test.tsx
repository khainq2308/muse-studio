import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ShotDetails, ShotPromptLint } from "@/features/shot-board/components/shot-details";
import { makeShot } from "@/features/shot-board/test-fixtures";

afterEach(cleanup);

const bareShot = makeShot({
  id: "shot-1",
  title: "Bare",
  subject_codes: [],
  location_code: "",
  camera_motion: "",
  shot_size: "",
  composition: "",
  dialogue: "",
  action: "Hero waits.",
  prompt_final: "",
  prompt_hash: "",
  duration_seconds: 0.1 + 0.2,
});

function field(container: HTMLElement, label: string) {
  return within(container).getByText(label).nextElementSibling as HTMLElement;
}

describe("ShotDetails", () => {
  it("shows a dash instead of invented values when shot data is missing", () => {
    render(<ShotDetails shot={bareShot} shots={[bareShot]} />);
    const details = screen.getByTestId("shot-details");

    for (const fabricated of [
      "Main Stage",
      "Cinematic",
      "Visual sequence beat",
      "Ambient track",
      "medium",
      "static",
      "Lighting",
      "Voiceover",
      "Motion Scale",
    ]) {
      expect(details).not.toHaveTextContent(fabricated);
    }
    for (const label of [
      "Bối cảnh",
      "Cỡ cảnh",
      "Chuyển động máy quay",
      "Bố cục",
      "Shot trước",
      "Shot sau",
      "Asset frame đầu",
      "Asset frame cuối",
      "Take đã chọn",
      "Asset tham chiếu",
    ]) {
      expect(field(details, label)).toHaveTextContent(/^—$/);
    }
    // Dialogue must not fall back to the action text.
    expect(screen.getByTestId("shot-dialogue")).toHaveTextContent(/^—$/);
    expect(field(details, "Hành động & chủ thể")).toHaveTextContent("Hero waits.");
    // Float durations are rounded (0.1 + 0.2).
    expect(field(details, "Thời lượng")).toHaveTextContent(/^0,3 s$/);
  });

  it("names linked shots and shows stored asset IDs", () => {
    const previous = makeShot({ id: "shot-0", sequence_index: 0, title: "Prologue" });
    const shot = makeShot({
      previous_shot_id: "shot-0",
      next_shot_id: "shot-gone",
      first_frame_asset_id: "asset-ff",
      selected_take_id: "take-7",
      continuity_mode: "frame_chain",
    });
    render(<ShotDetails shot={shot} shots={[previous, shot]} />);
    const details = screen.getByTestId("shot-details");
    expect(field(details, "Shot trước")).toHaveTextContent("Shot 0 · Prologue");
    expect(field(details, "Shot sau")).toHaveTextContent("shot-gone");
    expect(screen.getByTestId("shot-first-frame")).toHaveTextContent("asset-ff");
    expect(field(details, "Take đã chọn")).toHaveTextContent("take-7");
    expect(field(details, "Chế độ nối cảnh")).toHaveTextContent("Nối frame");
  });

  it("shows the action boundaries, and a dash when a boundary is empty", () => {
    const shot = makeShot({ action_start: "Hero crouches at the ledge", action_end: "" });
    render(<ShotDetails shot={shot} shots={[shot]} />);
    const details = screen.getByTestId("shot-details");
    expect(field(details, "Bắt đầu hành động")).toHaveTextContent(/^Hero crouches at the ledge$/);
    expect(field(details, "Kết thúc hành động")).toHaveTextContent(/^—$/);
  });
});

describe("ShotDetails names", () => {
  it("shows the cast, location, shot size and camera motion by name, not by code", () => {
    const shot = makeShot({
      subject_codes: ["char_daiki", "char_unknown"],
      location_code: "loc_living_room",
      shot_size: "wide",
      camera_motion: "static",
    });
    const entities = new Map([
      [
        "char_daiki",
        {
          code_name: "char_daiki",
          display_name: "Daiki Kurosawa",
          entry_type: "character",
          reference_asset_ids: [],
        },
      ],
      [
        "loc_living_room",
        {
          code_name: "loc_living_room",
          display_name: "Phòng khách",
          entry_type: "location",
          reference_asset_ids: [],
        },
      ],
    ]) as unknown as Parameters<typeof ShotDetails>[0]["entities"];
    render(<ShotDetails shot={shot} shots={[shot]} entities={entities} />);
    const details = screen.getByTestId("shot-details");

    expect(details).toHaveTextContent("Daiki Kurosawa");
    expect(details).not.toHaveTextContent("@char_daiki");
    // An entry missing from the Story Bible still shows its code rather than nothing.
    expect(details).toHaveTextContent("char_unknown");
    expect(field(details, "Bối cảnh")).toHaveTextContent(/^Phòng khách$/);
    expect(field(details, "Cỡ cảnh")).toHaveTextContent(/^Toàn cảnh$/);
    expect(field(details, "Chuyển động máy quay")).not.toHaveTextContent("static");
  });
});

describe("ShotPromptLint", () => {
  it("shows the compiled prompt read-only with the lint report, and a dash when empty", () => {
    const shot = makeShot({
      lint_report: [
        { code: "MISSING_REFERENCE", severity: "blocker", message: "Need ref.", field: null },
      ],
    });
    render(<ShotPromptLint shot={shot} />);
    expect(screen.getByRole("heading", { name: /^Prompt(?! Linter)/ })).toBeInTheDocument();
    expect(screen.getByTestId("shot-prompt-final")).toHaveTextContent(
      "wide static shot of the hero walking into the hall",
    );
    expect(screen.getByTestId("shot-prompt-final").tagName).toBe("P");
    expect(screen.getByTestId("shot-prompt-lint-state")).toHaveTextContent(/^1 lỗi chặn$/);
    // The negative prompt and hash fold away in a disclosure.
    expect(screen.getByTestId("shot-negative-prompt")).toHaveTextContent(/^—$/);
    expect(screen.getByTestId("shot-negative-prompt").closest("details")).not.toBeNull();
    expect(
      within(
        screen.getByRole("list", { name: "Prompt Linter cho Shot 1 · Hero enters" }),
      ).getByText("Need ref."),
    ).toBeInTheDocument();
    cleanup();

    render(<ShotPromptLint shot={bareShot} />);
    expect(screen.getByTestId("shot-prompt-final")).toHaveTextContent(/^—$/);
    expect(screen.getByTestId("shot-prompt-lint-state")).toHaveTextContent(/Không có lỗi lint$/);
    // Without issues there is no linter list.
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });

  it("offers a shortcut to the action boundaries on an unspecified handoff warning", async () => {
    const user = userEvent.setup();
    const onEditActionBoundaries = vi.fn();
    const shot = makeShot({
      lint_report: [
        {
          code: "ACTION_HANDOFF_UNSPECIFIED",
          severity: "warning",
          message: "The adjacent shots use a generic or empty action handoff.",
          field: "action_start",
        },
        { code: "MISSING_REFERENCE", severity: "blocker", message: "Need ref.", field: null },
      ],
    });
    render(<ShotPromptLint shot={shot} onEditActionBoundaries={onEditActionBoundaries} />);

    const buttons = screen.getAllByRole("button", { name: /ranh giới hành động/ });
    expect(buttons).toHaveLength(1);
    await user.click(buttons[0]!);
    expect(onEditActionBoundaries).toHaveBeenCalledTimes(1);
    cleanup();

    // Without a handler (read-only views) there is no shortcut.
    render(<ShotPromptLint shot={shot} />);
    expect(screen.queryByRole("button", { name: /ranh giới hành động/ })).not.toBeInTheDocument();
  });
});
