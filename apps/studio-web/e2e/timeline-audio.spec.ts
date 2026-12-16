import { expect, test } from "@playwright/test";
import {
  PROJECT_ID,
  assembledFromCustomClips,
  mockStudioApi,
  timeline,
  type MockResponse,
} from "./support/studio-mocks";

// Music tracks in the Edit stage and the Deliver preflight, against the mocked API (page.route()).

const P = `/api/v1/projects/${PROJECT_ID}`;
const EDIT_URL = `/projects/${PROJECT_ID}/timeline-editor`;
const DELIVER_URL = `/projects/${PROJECT_ID}/deliver`;

const themeAsset = {
  id: "ast_theme",
  project_id: PROJECT_ID,
  asset_type: "audio",
  filename: "theme.wav",
  mime_type: "audio/wav",
  size_bytes: 1_048_576,
  sha256: "0".repeat(64),
  is_locked_reference: false,
  created_at: "2026-10-26T00:00:00Z",
};

test("picking a project audio file, saving and seeing the mixed audio in the Deliver preflight", async ({
  page,
}) => {
  let saved: ReturnType<typeof assembledFromCustomClips> | null = null;
  const requests = await mockStudioApi(page, ({ method, pathname, search, body }): MockResponse => {
    if (method === "GET" && pathname === `${P}/assets`) {
      expect(search).toContain("asset_type=audio");
      return { status: 200, body: [themeAsset] };
    }
    if (method === "POST" && pathname === `${P}/timeline/assemble`) {
      saved = assembledFromCustomClips(
        "seq_e2e_audio",
        body as Parameters<typeof assembledFromCustomClips>[1],
      );
      return { status: 201, body: saved };
    }
    if (method === "GET" && pathname === `${P}/timeline` && saved) {
      return { status: 200, body: saved };
    }
    return undefined;
  });

  // The mock timeline has a music track without a file: Deliver reports it before any change.
  await page.goto(DELIVER_URL);
  await expect(page.getByTestId("export-skipped-features")).toContainText(
    "track nhạc không tắt tiếng nhưng chưa có file âm thanh",
  );

  await page.goto(EDIT_URL);
  await page.getByRole("tab", { name: /^(?:Sequence|Bản dựng)$/ }).click();
  const track = page.getByTestId("music-track");
  await expect(track.getByTestId("music-track-without-asset")).toContainText(
    "audio_track_without_asset",
  );
  await track.getByLabel("File âm thanh").selectOption("ast_theme");
  await expect(track.getByTestId("music-track-without-asset")).toHaveCount(0);
  await expect(page.getByTestId("timeline-music-track")).toContainText("Main Score Track");
  await expect(page.getByTestId("clip-edit-status")).toHaveText("Thay đổi chưa lưu");

  await page.getByRole("button", { name: "Lưu thay đổi" }).click();
  // The mock is a legacy sequence whose subtitle text the server did not keep: confirm as usual.
  await page.getByRole("button", { name: "Lưu không kèm phụ đề" }).click();
  await expect(page.getByTestId("clip-edit-status")).toHaveText("Khớp bản đã lưu");
  const saves = requests.filter(
    (r) => r.method === "POST" && r.pathname === `${P}/timeline/assemble`,
  );
  expect(saves).toHaveLength(1);
  expect((saves[0]!.body as { audio_tracks: unknown[] }).audio_tracks).toEqual([
    { ...timeline.manifest.audio_tracks[0], asset_id: "ast_theme" },
  ]);
  // Saved through the clip-edit path, with the current clips (no re-assembly from shots).
  expect((saves[0]!.body as { custom_clips: unknown[] }).custom_clips).toHaveLength(3);

  await page
    .getByRole("navigation", { name: /Parts of this step|Các phần của bước/i })
    .getByRole("link", { name: /^(?:Xuất|Export)$/ })
    .click();
  await expect(page).toHaveURL(new RegExp(`${DELIVER_URL}$`));
  await expect(page.getByTestId("export-contents-audio")).toContainText(
    "âm thanh đã trộn: 1 track nhạc",
  );
  await expect(page.getByTestId("export-skipped-features")).toHaveCount(0);
});
