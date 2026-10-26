import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmActionDialog } from "@/components/shared/confirm-action-dialog";

afterEach(() => cleanup());

function renderDialog(overrides: Partial<Parameters<typeof ConfirmActionDialog>[0]> = {}) {
  const props = {
    title: "Delete it?",
    confirmLabel: "Delete",
    onConfirm: vi.fn(),
    onCancel: vi.fn(),
    ...overrides,
  };
  render(<ConfirmActionDialog {...props}>This cannot be undone.</ConfirmActionDialog>);
  return props;
}

describe("ConfirmActionDialog", () => {
  it("shows a failed action inside the modal as an alert", () => {
    renderDialog({ error: <p>Server said no.</p> });

    const dialog = screen.getByRole("alertdialog");
    const alert = screen.getByRole("alert");
    expect(dialog).toContainElement(alert);
    expect(alert).toHaveTextContent("Server said no.");
  });

  it("renders no alert without an error", () => {
    renderDialog();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("ignores Escape and Cancel while the action is submitting", async () => {
    const user = userEvent.setup();
    const props = renderDialog({ isSubmitting: true });

    await user.keyboard("{Escape}");
    expect(props.onCancel).not.toHaveBeenCalled();

    expect(screen.getByRole("button", { name: "Hủy" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Hủy" }));
    expect(props.onCancel).not.toHaveBeenCalled();
  });

  it("cancels on Escape and Cancel when idle", async () => {
    const user = userEvent.setup();
    const props = renderDialog();

    await user.keyboard("{Escape}");
    expect(props.onCancel).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Hủy" }));
    expect(props.onCancel).toHaveBeenCalledTimes(2);
  });

  it("ignores a click on the overlay while the action is submitting", async () => {
    const user = userEvent.setup();
    const props = renderDialog({ isSubmitting: true });

    await user.click(document.querySelector("[data-slot=dialog-overlay]")!);
    expect(props.onCancel).not.toHaveBeenCalled();
  });
});
