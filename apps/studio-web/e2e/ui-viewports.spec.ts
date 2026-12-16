import { expect, test, type Page } from "@playwright/test";
import { PROJECT_ID, createdWorkflow, mockStudioApi } from "./support/studio-mocks";

/**
 * Viewport evidence: each workspace page and project module loaded with populated mocks, captured as a full-page
 * screenshot under test-results/ui-evidence/, and checked for horizontal page overflow.
 */

const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 1280, height: 800 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
] as const;

interface PageCase {
  /** Screenshot name. */
  name: string;
  path: string;
  /** Project module rendered at `path`; absent for workspace pages. */
  module?: string;
  /** Waits until the populated state is on screen (and drives it there when needed). */
  ready: (page: Page) => Promise<void>;
}

const PAGES: PageCase[] = [
  {
    name: "overview",
    path: "/",
    ready: async (page) => {
      await expect(
        page.getByRole("list", {
          name: /Recently updated projects|Cập nhật gần đây|Dự án gần đây/i,
        }),
      ).toBeVisible();
      await expect(page.getByText(/(?:Next step|Bước tiếp theo)/i).first()).toBeVisible();
    },
  },
  {
    name: "projects",
    path: "/projects",
    ready: async (page) => {
      await expect(page.getByText("Episode 02 - Glass Citadel")).toBeVisible();
    },
  },
  {
    name: "connections",
    path: "/connections",
    ready: async (page) => {
      await expect(page.getByText("Primary account", { exact: true })).toBeVisible();
    },
  },
  {
    name: "system",
    path: "/system",
    ready: async (page) => {
      await expect(
        page.getByRole("region", {
          name: /^(?:Observability summary|Tổng quan quan sát hệ thống)$/i,
        }),
      ).toBeVisible();
    },
  },
  {
    name: "settings",
    path: `/projects/${PROJECT_ID}/settings`,
    module: "settings",
    ready: async (page) => {
      await expect(page.getByText("Imported script revision v2")).toBeVisible();
      await expect(
        page.getByRole("region", { name: /^(?:Project backups|Bản sao lưu của dự án)$/i }),
      ).toContainText(/Project Backups \(2\)|Bản sao lưu dự án \(2\)/);
    },
  },
  {
    name: "workflow-canvas",
    path: `/projects/${PROJECT_ID}/workflow-canvas`,
    module: "workflow-canvas",
    ready: async (page) => {
      await page
        .getByRole("button", { name: /^(?:Create pipeline workflow|Tạo workflow pipeline)$/i })
        .click();
      await expect(page.locator(".react-flow__node")).toHaveCount(7);
    },
  },
  {
    name: "timeline-editor",
    path: `/projects/${PROJECT_ID}/timeline-editor`,
    module: "timeline-editor",
    ready: async (page) => {
      await expect(page.getByText("Shot: shot-1")).toBeVisible();
    },
  },
  {
    name: "deliver",
    path: `/projects/${PROJECT_ID}/deliver`,
    module: "deliver",
    ready: async (page) => {
      await expect(page.getByRole("radiogroup", { name: "Độ phân giải" })).toBeVisible();
    },
  },
  {
    name: "shot-board",
    path: `/projects/${PROJECT_ID}/shot-board?layout=focus`,
    module: "shot-board",
    ready: async (page) => {
      // Shot 1 opens with its selected take in the viewer (last frame loaded) and its action bar.
      const panel = page.getByTestId("shot-workspace-shot-1");
      // Frames load lazily near the viewport.
      const still = panel.getByTestId("shot-viewer").getByRole("img", {
        name: /^(?:Viewer: Take 1 last frame|Trình xem: frame cuối của Take 1)$/,
      });
      await still.scrollIntoViewIfNeeded();
      await expect(still).toHaveAttribute("src", /^blob:/);
      const take = panel.getByTestId("take-detail-take-1");
      await take.scrollIntoViewIfNeeded();
      await expect(
        take.getByRole("button", { name: /^(?:Preview|Xem trước) Take 1$/ }),
      ).toBeVisible();
      await expect(panel.getByTestId("shot-composer")).toBeAttached();
      await page.evaluate(() => window.scrollTo(0, 0));
    },
  },
  {
    name: "shot-board-storyboard",
    path: `/projects/${PROJECT_ID}/shot-board`,
    module: "shot-board",
    ready: async (page) => {
      // Without a shot in the URL the stage opens on the storyboard.
      await expect(page.getByTestId("shot-storyboard")).toBeVisible();
      await expect(
        page.getByRole("heading", { level: 1, name: /^(?:Storyboard|Phân cảnh)$/ }),
      ).toBeVisible();
    },
  },
  {
    name: "script-studio",
    path: `/projects/${PROJECT_ID}/script-studio`,
    module: "script-studio",
    ready: async (page) => {
      await expect(page.getByText("Detective Linh").first()).toBeVisible();
    },
  },
  {
    name: "character-dna-cast",
    path: `/projects/${PROJECT_ID}/character-dna`,
    module: "character-dna",
    ready: async (page) => {
      await expect(page.getByTestId("cast-gallery")).toBeVisible();
    },
  },
  {
    name: "props",
    path: `/projects/${PROJECT_ID}/props`,
    module: "props",
    ready: async (page) => {
      await expect(page.getByTestId("props-page")).toBeVisible();
    },
  },
  {
    name: "set-design",
    path: `/projects/${PROJECT_ID}/set-design`,
    module: "set-design",
    ready: async (page) => {
      await expect(page.getByRole("heading", { name: "Grand Hall" })).toBeVisible();
      await expect(page.getByTestId("camera-marker-C1")).toBeVisible();
    },
  },
];

/** Describes up to 8 elements whose right edge extends past the viewport, for the report. */
async function overflowCulprits(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const limit = window.innerWidth + 1;
    const describe = (element: Element) => {
      const id = element.id ? `#${element.id}` : "";
      const testId = element.getAttribute("data-testid");
      const label = element.getAttribute("aria-label");
      const className =
        typeof element.className === "string"
          ? `.${element.className.trim().split(/\s+/).slice(0, 4).join(".")}`
          : "";
      const right = Math.round(element.getBoundingClientRect().right);
      return `${element.tagName.toLowerCase()}${id}${testId ? `[data-testid=${testId}]` : ""}${
        label ? `[aria-label="${label}"]` : ""
      }${className} right=${right}`;
    };
    const offenders = Array.from(document.body.querySelectorAll("*")).filter(
      (element) => element.getBoundingClientRect().right > limit,
    );
    // Report the outermost offenders only; their descendants overflow by inheritance.
    return offenders
      .filter((element) => !offenders.some((other) => other !== element && other.contains(element)))
      .slice(0, 8)
      .map(describe);
  });
}

for (const viewport of VIEWPORTS) {
  const size = `${viewport.width}x${viewport.height}`;
  test.describe(`viewport ${size}`, () => {
    test.use({ viewport });

    for (const { name, path, module, ready } of PAGES) {
      test(`${name} renders without horizontal overflow`, async ({ page }) => {
        await mockStudioApi(page, ({ method, pathname }) =>
          method === "POST" && pathname === `/api/v1/projects/${PROJECT_ID}/workflows`
            ? { status: 201, body: createdWorkflow }
            : undefined,
        );

        await page.goto(path);
        if (module) {
          await expect(page.getByTestId("project-module-route")).toHaveAttribute(
            "data-module",
            module,
          );
        }
        await ready(page);

        await page.screenshot({
          path: `test-results/ui-evidence/${name}-${size}.png`,
          fullPage: true,
        });

        const { scrollWidth, innerWidth } = await page.evaluate(() => ({
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        }));
        const culprits = scrollWidth > innerWidth + 1 ? await overflowCulprits(page) : [];
        expect(
          scrollWidth,
          `${name} @ ${size}: documentElement.scrollWidth=${scrollWidth} > innerWidth=${innerWidth}. Overflowing elements:\n${culprits.join("\n")}`,
        ).toBeLessThanOrEqual(innerWidth + 1);
      });
    }
  });
}
