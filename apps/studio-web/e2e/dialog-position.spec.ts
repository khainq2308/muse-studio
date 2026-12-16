import { expect, test, type Locator, type Page } from "@playwright/test";
import { PROJECT_ID, mockStudioApi } from "./support/studio-mocks";

/**
 * Regression for the dialog layer: Radix dialogs are centred with Tailwind's `translate`
 * property, so the open animation must not add a second `transform: translate(...)` offset.
 * The bounding box centre must be the viewport centre and the dialog must fit the viewport.
 */

const VIEWPORTS = [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
] as const;

async function expectCentredHorizontally(dialog: Locator, page: Page) {
  // Wait until the open animation has settled so the final geometry is measured.
  await page.waitForFunction(() =>
    document.getAnimations().every((animation) => animation.playState !== "running"),
  );
  const box = await dialog.boundingBox();
  const viewport = page.viewportSize();
  expect(box && viewport, "dialog measured").toBeTruthy();
  expect(
    Math.abs(box!.x + box!.width / 2 - viewport!.width / 2),
    "horizontal centre",
  ).toBeLessThanOrEqual(2);
  expect(box!.x, "left inside viewport").toBeGreaterThanOrEqual(-0.5);
  expect(box!.x + box!.width, "right inside viewport").toBeLessThanOrEqual(viewport!.width + 0.5);
  expect(box!.y, "top inside viewport").toBeGreaterThanOrEqual(-0.5);
  expect(box!.y + box!.height, "bottom inside viewport").toBeLessThanOrEqual(
    viewport!.height + 0.5,
  );
  return { box: box!, viewport: viewport! };
}

for (const viewport of VIEWPORTS) {
  test.describe(`dialogs @ ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport, colorScheme: "dark" });

    test("A/B compare dialog is centred and fully visible", async ({ page }) => {
      await mockStudioApi(page);
      await page.goto(`/projects/${PROJECT_ID}/shot-board?layout=focus`);
      const panel = page.getByTestId("shot-take-review-shot-1");
      await panel.getByRole("button", { name: /^(?:Compare A\/B|So sánh A\/B)$/ }).click();
      await panel.getByRole("checkbox", { name: /^(?:Compare|So sánh) Take 1$/ }).check();
      await panel.getByRole("checkbox", { name: /^(?:Compare|So sánh) Take 2$/ }).check();
      await panel.getByRole("button", { name: /^(?:Open compare|Mở so sánh)$/ }).click();

      const dialog = page.getByRole("dialog");
      await expect(dialog.getByTestId("take-compare")).toBeVisible();
      // On a phone the two sides stack and take B's previews load lazily near the viewport:
      // bring them in once so no loading spinner keeps animating while the dialog is measured.
      const sideB = dialog.getByTestId("compare-side-B");
      await sideB.scrollIntoViewIfNeeded();
      await expect(sideB.getByRole("status")).toHaveCount(0);
      await dialog.getByTestId("take-compare").evaluate((node) => node.scrollIntoView());
      const { box, viewport: size } = await expectCentredHorizontally(dialog, page);
      // Vertically centred too, unless it is taller than the viewport minus its margin.
      if (box.height < size.height - 40) {
        expect(
          Math.abs(box.y + box.height / 2 - size.height / 2),
          "vertical centre",
        ).toBeLessThanOrEqual(2);
      }
    });

    test("batch launch dialog is centred", async ({ page }) => {
      await mockStudioApi(page);
      await page.goto(`/projects/${PROJECT_ID}/shot-board?layout=board`);
      await page.getByRole("button", { name: /^(?:Batch launch|Sinh media hàng loạt)$/i }).click();
      const dialog = page.getByRole("dialog", { name: /^(?:Batch launch|Sinh media hàng loạt)$/i });
      await expect(dialog).toBeVisible();
      await expectCentredHorizontally(dialog, page);
    });

    test("command palette is horizontally centred at 18% from the top", async ({ page }) => {
      await mockStudioApi(page);
      await page.goto(`/projects/${PROJECT_ID}/shot-board?layout=focus`);
      await page.getByTestId("command-palette-trigger").click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      const { box, viewport: size } = await expectCentredHorizontally(dialog, page);
      expect(Math.abs(box.y - size.height * 0.18), "top at 18%").toBeLessThanOrEqual(2);
    });
  });
}
