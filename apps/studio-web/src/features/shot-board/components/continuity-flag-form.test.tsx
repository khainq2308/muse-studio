import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: unknown }) => <a href="/">{children as string}</a>,
}));

import { ContinuityFlagForm } from "@/features/shot-board/components/continuity-flag-form";
import { makeConnection, makeTake } from "@/features/shot-board/test-fixtures";

afterEach(() => cleanup());

function props(overrides: Partial<Parameters<typeof ContinuityFlagForm>[0]> = {}) {
  return {
    projectId: "project-1",
    take: makeTake(),
    shotLabel: "Shot 1 · Hero enters",
    connection: makeConnection(),
    modelId: "muse-video-mock-v1",
    regenerateDisabledReason: null,
    isSubmitting: false,
    error: null,
    onSubmit: vi.fn(),
    onCancel: vi.fn(),
    onRefreshTakes: vi.fn(),
    ...overrides,
  };
}

describe("ContinuityFlagForm confirmation", () => {
  it("closes the confirmation when Generation settings stop allowing regeneration", async () => {
    const user = userEvent.setup();
    const initial = props();
    const { rerender } = render(<ContinuityFlagForm {...initial} />);

    await user.type(screen.getByLabelText("Ghi chú của đạo diễn"), "Lamp is missing.");
    await user.click(screen.getByRole("checkbox", { name: "Sinh lại shot này ngay" }));
    await user.click(screen.getByRole("button", { name: "Gắn cờ và sinh lại" }));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();

    // The operator clears the connection while the confirmation is open.
    rerender(
      <ContinuityFlagForm
        {...initial}
        connection={undefined}
        regenerateDisabledReason="Chọn một kết nối nhà cung cấp để sinh take."
      />,
    );

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Xác nhận và sinh lại" })).not.toBeInTheDocument();
    const submit = screen.getByRole("button", { name: "Gắn cờ nối cảnh" });
    expect(submit).toBeEnabled();
    expect(submit).toHaveFocus();
    expect(screen.getByRole("checkbox", { name: "Sinh lại shot này ngay" })).toBeDisabled();
    expect(initial.onSubmit).not.toHaveBeenCalled();

    // The form is not stuck: flagging without regeneration still works.
    await user.click(submit);
    expect(initial.onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ regenerate_now: false, director_notes: "Lamp is missing." }),
    );
  });

  it("shows the Generation Queue link and a take refresh for an unknown outcome", async () => {
    const user = userEvent.setup();
    const initial = props({
      error: { message: "Kết quả chưa xác định: hãy kiểm tra trước.", outcomeUnknown: true },
    });
    render(<ContinuityFlagForm {...initial} />);

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Kiểm tra Hàng đợi sinh media");
    await user.click(screen.getByRole("button", { name: "Làm mới các take" }));
    expect(initial.onRefreshTakes).toHaveBeenCalledTimes(1);
  });
});
