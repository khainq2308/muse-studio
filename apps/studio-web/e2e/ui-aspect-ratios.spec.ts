import { expect, test, type Locator, type Page } from "@playwright/test";
import { PROJECT_ID, mockStudioApi } from "./support/studio-mocks";

/**
 * Aspect-ratio evidence: for tall (9:16), square (1:1) and ultrawide (21:9) projects, the Shot
 * stage (focus + storyboard layouts) and the Edit and Deliver stages must not overflow the page
 * horizontally, and every media well must sit fully inside its container.
 */

const RATIOS = ["9:16", "1:1", "21:9"] as const;

test.use({ viewport: { width: 1280, height: 800 }, colorScheme: "dark" });

async function expectNoHorizontalOverflow(page: Page, label: string) {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    scrollWidth,
    `${label}: scrollWidth ${scrollWidth} > innerWidth ${innerWidth}`,
  ).toBeLessThanOrEqual(innerWidth + 1);
}

/** The well's bounding box must be inside its parent's box and inside the viewport width. */
async function expectInsideParent(well: Locator, label: string) {
  await expect(well, `${label} is visible`).toBeVisible();
  const result = await well.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const parent = (element.parentElement as HTMLElement).getBoundingClientRect();
    return {
      box: { left: box.left, right: box.right, top: box.top, bottom: box.bottom },
      parent: { left: parent.left, right: parent.right, top: parent.top, bottom: parent.bottom },
      viewportWidth: window.innerWidth,
    };
  });
  const tolerance = 1;
  const { box, parent } = result;
  expect(box.left, `${label} left`).toBeGreaterThanOrEqual(Math.max(0, parent.left) - tolerance);
  expect(box.right, `${label} right`).toBeLessThanOrEqual(
    Math.min(result.viewportWidth, parent.right) + tolerance,
  );
  expect(box.top, `${label} top`).toBeGreaterThanOrEqual(parent.top - tolerance);
  expect(box.bottom, `${label} bottom`).toBeLessThanOrEqual(parent.bottom + tolerance);
  expect(box.right - box.left, `${label} has width`).toBeGreaterThan(8);
}

for (const ratio of RATIOS) {
  const slug = ratio.replace(":", "x");
  test.describe(`aspect ${ratio}`, () => {
    test.beforeEach(async ({ page }) => {
      await mockStudioApi(page, undefined, { aspectRatio: ratio });
    });

    test("Shot stage: focus layout viewer fits its container", async ({ page }) => {
      await page.goto(`/projects/${PROJECT_ID}/shot-board?layout=focus`);
      const viewer = page.getByTestId("shot-viewer");
      await expectInsideParent(viewer, `shot viewer ${ratio}`);
      await expectNoHorizontalOverflow(page, `shot focus ${ratio}`);
      await page.screenshot({ path: `test-results/ui-aspect/shot-focus-${slug}.png` });
    });

    test("Shot stage: storyboard cards fit the storyboard", async ({ page }) => {
      await page.goto(`/projects/${PROJECT_ID}/shot-board?layout=board`);
      const board = page.getByTestId("shot-storyboard");
      await expect(board).toBeVisible();
      const cards = board.getByRole("button");
      expect(await cards.count()).toBeGreaterThan(0);
      for (let index = 0; index < (await cards.count()); index += 1) {
        const card = cards.nth(index);
        const boardBox = await board.boundingBox();
        const box = await card.boundingBox();
        expect(boardBox && box, `card ${index} measured`).toBeTruthy();
        expect(box!.x + box!.width, `card ${index} right edge`).toBeLessThanOrEqual(
          boardBox!.x + boardBox!.width + 1,
        );
        expect(box!.x, `card ${index} left edge`).toBeGreaterThanOrEqual(boardBox!.x - 1);
        // The status row (label + duration) must not be clipped by the card.
        const overflowing = await card.evaluate((element) => {
          const right = element.getBoundingClientRect().right;
          return Array.from(element.querySelectorAll("span")).some(
            (span) => span.getBoundingClientRect().right > right + 1,
          );
        });
        expect(overflowing, `card ${index} content stays inside the card`).toBe(false);
      }
      await expectNoHorizontalOverflow(page, `storyboard ${ratio}`);
      await page.screenshot({ path: `test-results/ui-aspect/shot-board-${slug}.png` });
    });

    test("Edit stage: clip viewer fits its container", async ({ page }) => {
      await page.goto(`/projects/${PROJECT_ID}/timeline-editor`);
      const viewer = page.getByTestId("clip-viewer");
      await expect(viewer).toBeVisible();
      await expectInsideParent(viewer.locator("> div").first(), `clip viewer well ${ratio}`);
      await expectNoHorizontalOverflow(page, `edit ${ratio}`);
      await page.screenshot({ path: `test-results/ui-aspect/edit-${slug}.png` });
    });

    test("Deliver stage: preview well fits its container", async ({ page }) => {
      await page.goto(`/projects/${PROJECT_ID}/deliver`);
      const well = page.getByTestId("deliver-page").locator("figure > div").first();
      await expectInsideParent(well, `deliver preview ${ratio}`);
      await expectNoHorizontalOverflow(page, `deliver ${ratio}`);
      await page.screenshot({ path: `test-results/ui-aspect/deliver-${slug}.png` });
    });
  });
}
