import { cleanup, render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ShotEditPanel } from "@/features/shot-board/components/shot-edit-panel";
import { makeReview, makeShot } from "@/features/shot-board/test-fixtures";

afterEach(() => cleanup());

const shot = makeShot({ id: "shot-2", sequence_index: 2, title: "Chase", previous_shot_id: null });
const siblings = [
  makeShot({ id: "shot-1", sequence_index: 1, title: "Hero enters" }),
  shot,
  makeShot({ id: "other-scene", scene_id: "scene-9", sequence_index: 3, title: "Elsewhere" }),
];

function renderPanel(overrides: Partial<Parameters<typeof ShotEditPanel>[0]> = {}) {
  const onSave = vi.fn();
  const onClose = vi.fn();
  render(
    <ShotEditPanel
      shot={shot}
      shots={siblings}
      isSaving={false}
      fieldErrors={{}}
      formError={null}
      review={null}
      onSave={onSave}
      onClose={onClose}
      {...overrides}
    />,
  );
  return { onSave, onClose };
}

describe("ShotEditPanel", () => {
  it("submits only the changed fields, including a previous shot from the same scene", async () => {
    const user = userEvent.setup();
    const { onSave } = renderPanel();

    const duration = screen.getByLabelText("Thời lượng (giây)");
    await user.clear(duration);
    await user.type(duration, "6.5");
    await user.selectOptions(screen.getByLabelText("Chế độ nối cảnh"), "frame_chain");
    const previous = screen.getByLabelText("Shot trước (cùng scene)");
    expect(
      Array.from((previous as HTMLSelectElement).options).map((option) => option.value),
    ).toEqual(["", "shot-1"]);
    await user.selectOptions(previous, "shot-1");
    await user.click(screen.getByRole("button", { name: "Lưu shot" }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith({
      duration_seconds: 6.5,
      continuity_mode: "frame_chain",
      previous_shot_id: "shot-1",
    });
  });

  it("picks the shot's characters from the Story Bible and saves audio and negative notes", async () => {
    const user = userEvent.setup();
    const { onSave } = renderPanel({
      shot: makeShot({ subject_codes: ["char_conan", "char_unlisted"] }),
      characters: [
        { code: "char_conan", name: "Conan Edogawa" },
        { code: "char_ran", name: "Ran Mori" },
      ],
    });
    const subjects = screen.getByTestId("edit-subjects");
    expect(within(subjects).getByRole("checkbox", { name: "Conan Edogawa" })).toBeChecked();
    // A code the Story Bible does not list stays on the shot.
    expect(within(subjects).getByRole("checkbox", { name: "char_unlisted" })).toBeChecked();

    await user.click(within(subjects).getByRole("checkbox", { name: "Conan Edogawa" }));
    await user.click(within(subjects).getByRole("checkbox", { name: "Ran Mori" }));
    await user.type(screen.getByLabelText("Âm thanh trong shot"), "Tiếng mưa");
    await user.type(screen.getByLabelText("Negative prompt riêng của shot"), "extra fingers");
    await user.click(screen.getByRole("button", { name: "Lưu shot" }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith({
      subject_codes: ["char_unlisted", "char_ran"],
      audio_notes: "Tiếng mưa",
      shot_negative_prompt: "extra fingers",
    });
  });

  it("reports unsaved edits through onDirtyChange and clears the flag when it closes", async () => {
    const user = userEvent.setup();
    const onDirtyChange = vi.fn();
    const view = render(
      <ShotEditPanel
        shot={shot}
        shots={siblings}
        isSaving={false}
        fieldErrors={{}}
        formError={null}
        review={null}
        onSave={vi.fn()}
        onClose={vi.fn()}
        onDirtyChange={onDirtyChange}
      />,
    );
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    await user.type(screen.getByLabelText("Hành động"), " more");
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));
    view.unmount();
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });

  it("blocks invalid values on the client before calling the API", async () => {
    const user = userEvent.setup();
    const { onSave } = renderPanel();

    await user.clear(screen.getByLabelText("Hành động"));
    const duration = screen.getByLabelText("Thời lượng (giây)");
    await user.clear(duration);
    await user.type(duration, "601");
    await user.click(screen.getByRole("button", { name: "Lưu shot" }));

    expect(await screen.findByText("Hành động không được để trống.")).toBeInTheDocument();
    expect(screen.getByText("Thời lượng tối đa 600 giây.")).toBeInTheDocument();
    expect(screen.getByLabelText("Hành động")).toHaveAttribute("aria-invalid", "true");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("shows API field errors inline and other errors above the form", async () => {
    renderPanel({
      fieldErrors: { duration_seconds: "Input should be less than or equal to 600" },
      formError: "Không thể lưu shot: reference_asset_ids: Too many items",
    });

    expect(
      await screen.findByText("Input should be less than or equal to 600"),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Thời lượng (giây)")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent("reference_asset_ids: Too many items");
  });

  it("prefills the action boundaries from the shot and saves only the changed ones", async () => {
    const user = userEvent.setup();
    const { onSave } = renderPanel({
      shot: { ...shot, action_start: "in position", action_end: "Hero vaults the fence" },
    });

    const start = screen.getByLabelText("Bắt đầu hành động");
    const end = screen.getByLabelText("Kết thúc hành động");
    expect(start).toHaveValue("in position");
    expect(end).toHaveValue("Hero vaults the fence");
    await user.clear(start);
    await user.type(start, "  Hero crouches behind the fence ");
    await user.click(screen.getByRole("button", { name: "Lưu shot" }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith({ action_start: "Hero crouches behind the fence" });
  });

  it("lets an action boundary be cleared", async () => {
    const user = userEvent.setup();
    const { onSave } = renderPanel({ shot: { ...shot, action_end: "Hero sits down" } });

    await user.clear(screen.getByLabelText("Kết thúc hành động"));
    await user.click(screen.getByRole("button", { name: "Lưu shot" }));

    await waitFor(() => expect(onSave).toHaveBeenCalledWith({ action_end: "" }));
  });

  it("shows a 422 on an action boundary inline on that field", async () => {
    renderPanel({
      fieldErrors: { action_start: "String should have at most 10000 characters" },
    });

    expect(
      await screen.findByText("String should have at most 10000 characters"),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Bắt đầu hành động")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("Kết thúc hành động")).not.toHaveAttribute("aria-invalid");
  });

  it("focuses the requested field when it opens", async () => {
    renderPanel({ focusField: "action_start" });
    await waitFor(() => expect(screen.getByLabelText("Bắt đầu hành động")).toHaveFocus());
    cleanup();

    renderPanel();
    await waitFor(() => expect(screen.getByLabelText("Hành động")).toHaveFocus());
  });

  it("shows the recompiled prompt as read-only text with the new lint report", () => {
    renderPanel({
      review: makeReview({
        approval_state: "needs_review",
        lint_report: [
          { code: "MISSING_REF", severity: "blocker", message: "Reference missing", field: null },
        ],
      }),
    });

    expect(
      screen.getByText("Prompt hoàn chỉnh (tổng hợp từ thông số shot, chỉ đọc)"),
    ).toBeVisible();
    const prompt = screen.getByTestId("shot-review-prompt");
    expect(prompt.tagName).toBe("P");
    expect(prompt).toHaveTextContent("close-up handheld shot of the hero running");
    expect(screen.getByRole("status")).toHaveTextContent("Duyệt: Cần xem lại");
    const lint = screen.getByRole("list", { name: "Prompt Linter sau khi lưu" });
    expect(lint).toHaveTextContent("Chặn: Reference missing");
    // The rule code is a tooltip for bug reports, not text to read.
    expect(lint).not.toHaveTextContent("MISSING_REF");
    expect(lint.querySelector("li")).toHaveAttribute("title", "MISSING_REF");
  });

  it("warns that changing continuity clears an existing first frame", async () => {
    const user = userEvent.setup();
    render(
      <ShotEditPanel
        shot={{ ...shot, first_frame_asset_id: "asset-ff" }}
        shots={siblings}
        isSaving={false}
        fieldErrors={{}}
        formError={null}
        review={null}
        onSave={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.queryByRole("note")).toBeNull();
    await user.selectOptions(screen.getByLabelText("Chế độ nối cảnh"), "frame_chain");
    expect(screen.getByRole("note")).toHaveTextContent("sẽ xóa asset frame đầu của shot này");
  });
});
