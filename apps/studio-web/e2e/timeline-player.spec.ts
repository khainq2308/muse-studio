import { expect, test } from "@playwright/test";
import { PROJECT_ID, mockStudioApi, timeline } from "./support/studio-mocks";

// Edit stage sequence preview and title card, against the mocked API (page.route()).

const EDIT_URL = `/projects/${PROJECT_ID}/timeline-editor`;
const VIDEO_DOWNLOAD = /^\/api\/v1\/assets\/ast-video-\d+\/download$/;

test.describe("Edit stage sequence player", () => {
  test("clicking and dragging on the ruler updates the frame-accurate timecode", async ({
    page,
  }) => {
    await mockStudioApi(page);
    await page.goto(EDIT_URL);
    const timecode = page.getByTestId("player-timecode");
    await expect(timecode).toHaveText("00:00:00:00 / 00:00:13:00");

    const scrubber = page.getByRole("slider", { name: /^(?:Đầu phát|Playhead)$/ });
    await scrubber.scrollIntoViewIfNeeded();
    const box = (await scrubber.boundingBox())!;
    // The ruler spans the 13 s sequence.
    const xAt = (seconds: number) => box.x + (seconds / 13) * box.width;
    const y = box.y + box.height / 2;

    await page.mouse.click(xAt(6.5), y);
    await expect(timecode).toHaveText(/^00:00:06:\d\d \/ 00:00:13:00$/);
    await expect(scrubber).toHaveAttribute("aria-valuetext", /^00:00:06:\d\d$/);

    await page.mouse.move(xAt(2.5), y);
    await page.mouse.down();
    await page.mouse.move(xAt(10.5), y, { steps: 5 });
    await page.mouse.up();
    await expect(timecode).toHaveText(/^00:00:10:\d\d \/ 00:00:13:00$/);

    await scrubber.focus();
    const before = await timecode.textContent();
    await page.keyboard.press("ArrowRight");
    await expect(timecode).not.toHaveText(before ?? "");
  });

  test("no clip video is requested until Play is pressed", async ({ page }) => {
    const requests = await mockStudioApi(page);
    await page.goto(EDIT_URL);
    await expect(page.getByTestId("player-timecode")).toBeVisible();
    // Scrubbing and selecting clips does not load video either.
    await page.getByRole("button", { name: /Shot: shot-2/ }).click();
    await page.waitForTimeout(500);
    const videoRequests = () =>
      requests.filter((r) => r.method === "GET" && VIDEO_DOWNLOAD.test(r.pathname));
    expect(videoRequests()).toEqual([]);

    await page.getByTestId("player-play").click();
    await expect
      .poll(() => videoRequests().map((r) => r.pathname))
      .toContain("/api/v1/assets/ast-video-2/download");
    // The mock has no video bytes (404), so the player reports it instead of pretending to play.
    await expect(page.getByTestId("sequence-player-stage").getByRole("alert")).toBeVisible();
  });
});

test.describe("Edit stage title card", () => {
  test("re-assembling from shots keeps the saved title card", async ({ page }) => {
    const assemblePath = `/api/v1/projects/${PROJECT_ID}/timeline/assemble`;
    const titled = {
      ...timeline,
      total_duration_seconds: 15,
      manifest: {
        ...timeline.manifest,
        total_duration_seconds: 15,
        title_card: { text: "Episode 1", duration_seconds: 2 },
      },
    };
    const requests = await mockStudioApi(page, ({ method, pathname }) => {
      if (method === "GET" && pathname === `/api/v1/projects/${PROJECT_ID}/timeline`) {
        return { status: 200, body: titled };
      }
      if (method === "POST" && pathname === assemblePath) {
        return {
          status: 201,
          body: {
            ...titled,
            sequence_id: "seq_e2e03",
            clip_count: titled.manifest.video_clips.length,
            audio_track_count: titled.manifest.audio_tracks.length,
            has_subtitles: titled.manifest.has_subtitles,
          },
        };
      }
      return undefined;
    });
    await page.goto(EDIT_URL);

    // The title card opens the sequence on the track and in the preview.
    await expect(page.getByTestId("timeline-title-card")).toContainText("Episode 1");
    await expect(page.getByTestId("sequence-player-title")).toHaveText("Episode 1");
    await expect(page.getByTestId("player-timecode")).toHaveText("00:00:00:00 / 00:00:15:00");

    await page.getByRole("tab", { name: /^(?:Sequence|Bản dựng)$/ }).click();
    await expect(
      page.getByRole("textbox", { name: /Chữ thẻ tiêu đề|Title card text/ }),
    ).toHaveValue("Episode 1");
    await page
      .getByRole("button", { name: /^(?:Ghép lại từ các shot|Re-assemble from shots)$/ })
      .click();

    await expect
      .poll(() => requests.filter((r) => r.method === "POST" && r.pathname === assemblePath).length)
      .toBe(1);
    const [assemble] = requests.filter((r) => r.method === "POST" && r.pathname === assemblePath);
    expect((assemble.body as { title_card: unknown }).title_card).toEqual({
      text: "Episode 1",
      duration_seconds: 2,
    });
  });
});
