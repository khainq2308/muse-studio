import { screen, waitFor, within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { expect } from "vitest";

/**
 * The model chip that opens the generation setup: the storyboard header's summary chip, or in
 * the focus layout the first dialog-opening chip of the composer (Generate is the last one).
 */
async function findModelChip(): Promise<HTMLElement> {
  const summary = screen.queryByTestId("generation-setup-summary");
  if (summary) return summary;
  const composer = await screen.findByTestId("shot-composer");
  const chip = within(composer)
    .getAllByRole("button")
    .find((button) => button.getAttribute("aria-haspopup") === "dialog");
  if (!chip) throw new Error("No generation setup chip in the composer");
  return chip;
}

/** Opens the generation setup dialog from the model chip and returns queries scoped to it. */
export async function openGenerationSetup(user: UserEvent) {
  await user.click(await findModelChip());
  const setup = await screen.findByTestId("generation-setup");
  return within(setup);
}

/** Closes the generation setup dialog with its Done button. */
export async function closeGenerationSetup(user: UserEvent) {
  await user.click(screen.getByRole("button", { name: "Xong" }));
  await waitFor(() => expect(screen.queryByTestId("generation-setup")).not.toBeInTheDocument());
}

/** Opens the generation setup (if needed), chooses a connection and closes the dialog. */
export async function chooseConnection(user: UserEvent, connectionId: string) {
  const setup = screen.queryByTestId("generation-setup")
    ? within(screen.getByTestId("generation-setup"))
    : await openGenerationSetup(user);
  await user.selectOptions(setup.getByLabelText("Kết nối"), connectionId);
  await closeGenerationSetup(user);
}
