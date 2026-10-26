import { cleanup, render, screen, waitFor } from "@testing-library/react";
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
    await user.selectOptions(screen.getByLabelText("Chế độ continuity"), "frame_chain");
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
    expect(screen.getByRole("list", { name: "Prompt Linter sau khi lưu" })).toHaveTextContent(
      "MISSING_REF",
    );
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
    await user.selectOptions(screen.getByLabelText("Chế độ continuity"), "frame_chain");
    expect(screen.getByRole("note")).toHaveTextContent("sẽ xóa asset frame đầu của shot này");
  });
});
