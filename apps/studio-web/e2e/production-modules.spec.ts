import { expect, test } from "@playwright/test";
import {
  PROJECT_ID,
  approvalResult,
  assembledFromCustomClips,
  backups,
  createdWorkflow,
  exportLaunched,
  exportStatus,
  mockStudioApi,
  orphanCleanup,
  testProject,
  waitingApprovalRun,
} from "./support/studio-mocks";

const ASPECT_RATIO_PATTERN = /^(16:9|9:16|1:1|21:9)$/;

test.describe("Projects and project settings", () => {
  test("creates a project from the workspace list and duplicates settings from the project", async ({
    page,
  }) => {
    const requests = await mockStudioApi(page, ({ method, pathname, body }) => {
      if (method === "POST" && pathname === "/api/v1/projects") {
        const request = body as Record<string, unknown>;
        return {
          status: 201,
          body: {
            ...testProject,
            ...request,
            id: "created-project",
            asset_count: 0,
            current_revision_num: 1,
          },
        };
      }
      if (method === "POST" && pathname === `/api/v1/projects/${PROJECT_ID}/duplicate`) {
        return {
          status: 201,
          body: {
            ...testProject,
            id: "duplicated-project",
            name: "Test project (copy)",
            asset_count: 0,
            current_revision_num: 1,
          },
        };
      }
      return undefined;
    });

    await page.goto("/projects");
    await expect(
      page.getByRole("heading", { name: /^(?:Projects|Dự án)$/i, exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("region", { name: /^(?:All projects|Tất cả dự án)/i }),
    ).toContainText("Episode 02 - Glass Citadel");

    await page.getByRole("button", { name: /^(?:New project|Dự án mới)$/i }).click();
    const form = page.getByRole("form", { name: /^(?:Create new project|Tạo dự án mới)$/i });
    await form.getByLabel(/^(?:Project name|Tên dự án)$/i).fill("Episode 03 - Vertical teaser");
    await expect(
      form.getByLabel(/^(?:Aspect ratio|Tỉ lệ khung hình)/i).locator("option"),
    ).toHaveText(["16:9", "9:16", "1:1", "21:9"]);
    await form.getByLabel(/^(?:Aspect ratio|Tỉ lệ khung hình)/i).selectOption("9:16");
    await form.getByRole("button", { name: /^(?:Create project|Tạo dự án)$/i }).click();

    await expect(page.getByRole("status")).toContainText(
      /(?:Created project Episode 03 - Vertical teaser|Đã tạo dự án Episode 03 - Vertical teaser)/i,
    );
    const creates = requests.filter(
      (request) => request.method === "POST" && request.pathname === "/api/v1/projects",
    );
    expect(creates).toHaveLength(1);
    const createBody = creates[0].body as Record<string, unknown>;
    expect(createBody.aspect_ratio).toMatch(ASPECT_RATIO_PATTERN);
    expect(createBody).toEqual({
      name: "Episode 03 - Vertical teaser",
      description: "",
      aspect_ratio: "9:16",
      fps: 24,
      language: "vi",
      style_preset: "2d_anime_cinematic",
      output_profile: "1080p_h264",
    });

    await page.goto(`/projects/${PROJECT_ID}/settings`);
    await expect(
      page.getByRole("heading", { name: /^(?:Project settings|Cài đặt dự án)$/i }),
    ).toBeVisible();
    const profile = page.getByRole("region", {
      name: /^(?:Active project profile|Hồ sơ dự án đang hoạt động)$/i,
    });
    await expect(profile).toContainText("Test project");
    await expect(profile).toContainText("16:9 · 24 fps");
    await expect(profile).toContainText("2d_anime_cinematic");
    const history = page.getByRole("region", { name: /^(?:Revision history|Lịch sử revision)/i });
    await expect(history).toContainText(/(?:Project Revision History|Lịch sử revision dự án)/i);
    await expect(history).toContainText(
      /(?:Imported script revision v2|Đã nhập revision kịch bản v2)/i,
    );

    await page.getByRole("button", { name: /^(?:Duplicate settings|Nhân bản cài đặt)$/i }).click();
    const duplicated = page.getByRole("status");
    await expect(duplicated).toContainText(
      /(?:Duplicated project settings as Test project|Đã nhân bản cài đặt dự án thành Test project)/i,
    );
    await expect(duplicated).toContainText(
      /(?:Only project settings are copied|Chỉ sao chép cấu hình cài đặt)/i,
    );
    expect(
      requests.filter((request) => request.pathname.endsWith("/duplicate")).map((r) => r.body),
    ).toEqual([undefined]);
  });
});

test.describe("Connections module", () => {
  test("lists connections and pool accounts; removing an account requires confirmation", async ({
    page,
  }) => {
    const requests = await mockStudioApi(page, ({ method, pathname }) =>
      method === "DELETE" && pathname === "/api/v1/connections/conn-live/accounts/acc-primary"
        ? { status: 204, body: null }
        : undefined,
    );

    await page.goto("/connections");

    await expect(page.getByRole("heading", { name: /^(?:Connections|Kết nối)$/i })).toBeVisible();
    await expect(page.getByText("Live gateway", { exact: true })).toBeVisible();
    await expect(page.getByText("Mock provider", { exact: true })).toBeVisible();
    await expect(page.getByText("Upstream returned HTTP 503")).toBeVisible();
    await expect(
      page.getByRole("heading", {
        name: /^(?:Live gateway — Account Pool|Live gateway — Nhóm tài khoản)$/i,
      }),
    ).toBeVisible();

    const primary = page.getByRole("listitem").filter({ hasText: "Primary account" });
    const backup = page.getByRole("listitem").filter({ hasText: "Backup account" });
    await expect(primary).toContainText(/priority 10|ưu tiên 10/i);
    await expect(primary).toContainText("proxy: proxy.example:8080");
    await expect(backup).toContainText(/auth_error|Lỗi xác thực/);
    await expect(backup).toContainText("HTTP 401: invalid API key");

    await primary.getByRole("button", { name: /^(?:Remove|Xóa)$/i }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText(
      /(?:Remove pool account "Primary account"\?|Xóa tài khoản "Primary account" khỏi nhóm\?)/i,
    );
    await expect(dialog.getByRole("button", { name: /^(?:Cancel|Hủy)$/i })).toBeFocused();
    await dialog.getByRole("button", { name: /^(?:Cancel|Hủy)$/i }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    expect(requests.filter((request) => request.method === "DELETE")).toEqual([]);

    await primary.getByRole("button", { name: /^(?:Remove|Xóa)$/i }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: /^(?:Remove account|Xóa tài khoản)$/i })
      .click();
    await expect
      .poll(() => requests.filter((request) => request.method === "DELETE").map((r) => r.pathname))
      .toEqual(["/api/v1/connections/conn-live/accounts/acc-primary"]);
  });
});

test.describe("Workflow Canvas module", () => {
  test("creates a workflow rendered as React Flow nodes and approving a gate requires confirmation", async ({
    page,
  }) => {
    const base = `/api/v1/projects/${PROJECT_ID}/workflows`;
    const requests = await mockStudioApi(page, ({ method, pathname }) => {
      if (method === "POST" && pathname === base) return { status: 201, body: createdWorkflow };
      if (method === "POST" && pathname === `${base}/wf_e2e01/runs`) {
        return { status: 201, body: waitingApprovalRun };
      }
      if (
        method === "POST" &&
        pathname === `${base}/wf_e2e01/runs/run_e2e01/nodes/n_approval/approve`
      ) {
        return { status: 200, body: approvalResult };
      }
      return undefined;
    });

    await page.goto(`/projects/${PROJECT_ID}/workflow-canvas`);
    await expect(
      page.getByRole("heading", { name: /^(?:Workflow Automation|Tự động hóa workflow)$/i }),
    ).toBeVisible();

    await page
      .getByRole("button", { name: /^(?:Create pipeline workflow|Tạo workflow pipeline)$/i })
      .click();
    const canvas = page.getByRole("region", {
      name: /^(?:Workflow DAG canvas|Canvas DAG của workflow)$/i,
    });
    await expect(canvas.locator(".react-flow__node")).toHaveCount(7);
    await expect(canvas.getByTestId("workflow-node-n_approval")).toContainText("ManualApproval");
    await expect(page.getByText(/^(?:7 nodes · 6 edges|7 nút · 6 cạnh)$/)).toBeVisible();
    expect(
      requests.filter((r) => r.method === "POST" && r.pathname === base).map((r) => r.body),
    ).toEqual([
      {
        name: "Script to Batch Film Pipeline",
        description:
          "Typed DAG pipeline with Merkle cache keys and human-in-the-loop approval gates",
        use_default_m3_template: true,
      },
    ]);

    await page.getByLabel(/^(?:Run mode|Chế độ chạy)$/i).selectOption("full");
    const execute = page.getByRole("button", { name: /^(?:Execute|Thực thi) \(full\)$/ });
    await expect(execute).toBeDisabled();
    await page
      .getByRole("checkbox", {
        name: /Confirm full DAG execution across all 7 nodes|Xác nhận chạy toàn bộ DAG trên cả 7 nút/,
      })
      .check();
    await execute.click();
    await expect(
      page.getByRole("region", { name: /^(?:Execution run summary|Tóm tắt lần chạy)$/i }),
    ).toContainText(/waiting approval|Chờ duyệt/);
    expect(requests.filter((r) => r.pathname.endsWith("/runs")).map((r) => r.body)).toEqual([
      { run_mode: "full", force_rerun: false, start_node_id: null },
    ]);

    const approvals = () => requests.filter((r) => r.pathname.endsWith("/approve"));
    await page.getByRole("button", { name: /^(?:Review gate|Xem xét cổng) n_approval$/ }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText(
      /Approve manual gate n_approval\?|Duyệt cổng thủ công n_approval\?/,
    );
    await expect(dialog).toContainText(
      /Approval cannot be undone\.|Không thể hoàn tác việc duyệt\./,
    );
    await dialog.getByRole("button", { name: /^(?:Cancel|Hủy)$/i }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    expect(approvals()).toEqual([]);

    await page.getByRole("button", { name: /^(?:Review gate|Xem xét cổng) n_approval$/ }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: /^(?:Approve & resume|Duyệt & tiếp tục)$/i })
      .click();
    await expect(canvas.getByTestId("workflow-node-n_approval")).toHaveAttribute(
      "data-state",
      "succeeded",
    );
    expect(approvals().map((r) => r.pathname)).toEqual([
      `${base}/wf_e2e01/runs/run_e2e01/nodes/n_approval/approve`,
    ]);
  });
});

test.describe("Timeline Editor module", () => {
  test("renders clips, restricts resolutions to the aspect ratio and exports a matching pair", async ({
    page,
  }) => {
    const base = `/api/v1/projects/${PROJECT_ID}/timeline/exports`;
    let launchedRequest: { resolution: string; aspect_ratio: string; fps: number } | null = null;
    const requests = await mockStudioApi(page, ({ method, pathname, body }) => {
      if (method === "POST" && pathname === base) {
        launchedRequest = body as { resolution: string; aspect_ratio: string; fps: number };
        return { status: 202, body: exportLaunched(launchedRequest) };
      }
      if (method === "GET" && pathname === `${base}/exp_e2e01` && launchedRequest) {
        return { status: 200, body: exportStatus(launchedRequest) };
      }
      return undefined;
    });

    await page.goto(`/projects/${PROJECT_ID}/timeline-editor`);

    const ruler = page.getByRole("region", { name: "Timeline" });
    await expect(ruler.getByText("Shot: shot-1")).toBeVisible();
    await expect(ruler.getByText("Shot: shot-2")).toBeVisible();
    await expect(ruler.getByText("Shot: shot-3")).toBeVisible();
    await expect(ruler).toContainText("Shot 4 has no selected take and was skipped.");

    // Clip posters are first frames, never the last frame of a clip that has a first frame.
    const downloaded = () =>
      requests
        .filter((r) => r.method === "GET" && /^\/api\/v1\/assets\/frame-/.test(r.pathname))
        .map((r) => r.pathname);
    await expect.poll(downloaded).toContain("/api/v1/assets/frame-clip-1-first/download");
    expect(downloaded()).not.toContain("/api/v1/assets/frame-clip-1-last/download");

    // Export is its own stage and renders the saved sequence.
    await page
      .getByRole("navigation", { name: /Project modules|Module dự án/i })
      .getByRole("link", { name: /^(?:Xuất|Deliver)$/ })
      .click();
    await expect(page).toHaveURL(new RegExp(`/projects/${PROJECT_ID}/deliver$`));
    const aspect = page.getByRole("radiogroup", { name: "Tỉ lệ khung hình" });
    const resolution = page.getByRole("radiogroup", { name: "Độ phân giải" });
    await expect(resolution.getByRole("radio")).toHaveCount(2);
    await expect(resolution.getByRole("radio", { name: /1920x1080/ })).toBeChecked();
    await expect(resolution.getByRole("radio", { name: /1280x720/ })).not.toBeChecked();

    await aspect.getByText("9:16", { exact: true }).click();
    await expect(resolution.getByRole("radio", { name: /1080x1920/ })).toBeChecked();
    await expect(resolution.getByRole("radio", { name: /720x1280/ })).toHaveCount(1);
    await expect(resolution.getByRole("radio", { name: /1920x1080/ })).toHaveCount(0);
    await resolution.getByText("720x1280", { exact: true }).click();

    const skipped = page.getByTestId("export-skipped-features");
    await expect(skipped).toBeVisible();
    await expect(skipped).toContainText(/Không có|Will not include/);
    await expect(skipped.getByRole("listitem")).toHaveText([
      "âm thanh của clip (MP4 mang một track AAC câm)",
      "track âm thanh (nhạc nền)",
    ]);

    await page.getByRole("button", { name: /^(?:Xuất MP4|Export MP4)$/ }).click();
    const status = page.getByTestId("export-job-status");
    await expect(status).toHaveAttribute("data-state", "succeeded");
    await expect(status).toContainText("Thành công");
    await expect(status).toContainText("audio_tracks");

    const launches = requests.filter((r) => r.method === "POST" && r.pathname === base);
    expect(launches.map((r) => r.body)).toEqual([
      { sequence_id: "seq_e2e01", resolution: "720x1280", aspect_ratio: "9:16", fps: 24 },
    ]);
    const [width, height] = (launches[0].body as { resolution: string }).resolution
      .split("x")
      .map(Number);
    expect(height).toBeGreaterThan(width);
  });
});

test.describe("Timeline Editor clip editing", () => {
  test("trims, reorders with the keyboard and saves custom clips with carried-over settings", async ({
    page,
  }) => {
    const assemblePath = `/api/v1/projects/${PROJECT_ID}/timeline/assemble`;
    let saved: ReturnType<typeof assembledFromCustomClips> | null = null;
    const requests = await mockStudioApi(page, ({ method, pathname, body }) => {
      if (method === "POST" && pathname === assemblePath) {
        saved = assembledFromCustomClips(
          "seq_e2e02",
          body as Parameters<typeof assembledFromCustomClips>[1],
        );
        return { status: 201, body: saved };
      }
      if (method === "GET" && pathname === `/api/v1/projects/${PROJECT_ID}/timeline` && saved) {
        // TimelineSequenceOut: the assemble result without its count fields.
        const { sequence_id, name, aspect_ratio, fps, resolution, total_duration_seconds } = saved;
        const sequence = {
          sequence_id,
          name,
          aspect_ratio,
          fps,
          resolution,
          total_duration_seconds,
          warnings: saved.warnings,
          manifest: saved.manifest,
        };
        return { status: 200, body: sequence };
      }
      return undefined;
    });

    await page.goto(`/projects/${PROJECT_ID}/timeline-editor`);
    const tracks = page.getByRole("region", { name: "Timeline" });
    const inspector = page.getByRole("tabpanel", { name: "Clip" });
    const edits = page.getByRole("region", { name: "Chỉnh sửa clip" });
    await expect(tracks.getByText("Shot: shot-1")).toBeVisible();
    await expect(edits.getByTestId("clip-edit-status")).toHaveText("Khớp bản đã lưu");

    // Trim the second clip (5 s source) to 3.5 s.
    await tracks.getByRole("button", { name: /Shot: shot-2/ }).click();
    await inspector.getByLabel(/^(?:Trim start|Trim đầu) \(s\)$/i).fill("0.5");
    await inspector.getByLabel(/^(?:Trim end|Trim cuối) \(s\)$/i).fill("1");
    await expect(inspector.getByTestId("clip-effective-duration")).toHaveText(
      /^3[.,]5 ?s (?:of|trên) 5 ?s (?:source|nguồn)$/,
    );
    await expect(edits.getByTestId("clip-edit-status")).toHaveText("Thay đổi chưa lưu");

    // Leaving the stage with unsaved edits asks first; staying keeps the draft.
    await page
      .getByRole("navigation", { name: /Project modules|Module dự án/i })
      .getByRole("link", { name: /^(?:Xuất|Deliver)$/ })
      .click();
    const leave = page.getByRole("alertdialog").filter({ hasText: /Rời stage Dựng|Leave Edit/ });
    await expect(leave).toBeVisible();
    await leave.getByRole("button", { name: /^(?:Hủy|Cancel)$/ }).click();
    await expect(page).toHaveURL(new RegExp(`/projects/${PROJECT_ID}/timeline-editor$`));
    await expect(edits.getByTestId("clip-edit-status")).toHaveText("Thay đổi chưa lưu");

    // Keyboard reorder through dnd-kit: pick up clip 3, move it left twice, drop it.
    const handle = tracks.getByRole("button", {
      name: /^(?:Reorder clip|Sắp xếp lại clip) 3 \(shot shot-3\)$/i,
    });
    // Tabbing to the grip scrolls it into view; programmatic focus does not, so do it here.
    await handle.scrollIntoViewIfNeeded();
    await handle.focus();
    // Each step waits for dnd-kit's live-region announcement before the next key.
    const announcement = page.locator("[id^='DndLiveRegion']");
    await page.keyboard.press("Space");
    // The drag is ready for arrow keys once dnd-kit has measured it over its own position.
    await expect(announcement).toHaveText(
      /^clip 3 \(shot shot-3\) (?:is over position|đang ở vị trí) 3\.$/,
    );
    await page.keyboard.press("ArrowLeft");
    await expect(announcement).toContainText(/(?:is over position|đang ở vị trí) 2\./);
    await page.keyboard.press("ArrowLeft");
    await expect(announcement).toContainText(/(?:is over position|đang ở vị trí) 1\./);
    await page.keyboard.press("Space");
    await expect(announcement).toContainText(/(?:dropped at position|tại vị trí) 1\./);
    await expect(tracks.getByRole("button", { name: /Shot: shot-/ })).toHaveText([
      /shot-3/,
      /shot-1/,
      /shot-2/,
    ]);

    // The mocked (legacy) sequence has subtitles but no saved subtitle text, so saving asks first.
    await edits.getByRole("button", { name: "Lưu thay đổi" }).click();
    const confirm = page.getByRole("alertdialog");
    await expect(confirm).toContainText("phụ đề đã lưu sẽ bị xoá");
    await page.screenshot({
      path: "test-results/ui-evidence/timeline-editor-clip-edits-dirty.png",
      fullPage: true,
    });
    await confirm.getByRole("button", { name: "Lưu không kèm phụ đề" }).click();

    await expect(edits.getByTestId("clip-edit-status")).toHaveText("Khớp bản đã lưu");
    await expect(tracks).toContainText("Tổng 00:00:11");

    const saves = requests.filter((r) => r.method === "POST" && r.pathname === assemblePath);
    expect(saves).toHaveLength(1);
    const body = saves[0].body as {
      name: string;
      aspect_ratio: string;
      fps: number;
      subtitle_content: string;
      audio_tracks: unknown[];
      custom_clips: Array<Record<string, unknown>>;
    };
    expect(body).toMatchObject({
      name: "Master Cut v1",
      aspect_ratio: "16:9",
      fps: 24,
      subtitle_content: "",
      audio_tracks: [
        {
          track_type: "music",
          name: "Main Score Track",
          volume: 0.8,
          fade_in_seconds: 0.5,
          fade_out_seconds: 1,
          muted: false,
          asset_id: null,
        },
      ],
    });
    expect(
      body.custom_clips.map((c) => ({
        shot_id: c.shot_id,
        take_id: c.take_id,
        asset_id: c.asset_id,
        order_index: c.order_index,
        start_time_seconds: c.start_time_seconds,
        trim_start_seconds: c.trim_start_seconds,
        trim_end_seconds: c.trim_end_seconds,
        transition_type: c.transition_type,
      })),
    ).toEqual([
      {
        shot_id: "shot-3",
        take_id: "take-3",
        asset_id: "ast-video-3",
        order_index: 1,
        start_time_seconds: null,
        trim_start_seconds: 0,
        trim_end_seconds: 0,
        transition_type: "hard_cut",
      },
      {
        shot_id: "shot-1",
        take_id: "take-1",
        asset_id: "ast-video-1",
        order_index: 2,
        start_time_seconds: null,
        trim_start_seconds: 0,
        trim_end_seconds: 0,
        transition_type: "hard_cut",
      },
      {
        shot_id: "shot-2",
        take_id: "take-2",
        asset_id: "ast-video-2",
        order_index: 3,
        start_time_seconds: null,
        trim_start_seconds: 0.5,
        trim_end_seconds: 1,
        transition_type: "hard_cut",
      },
    ]);
  });
});

test.describe("Project backups and System maintenance", () => {
  test("lists backups, confirms backup deletion and gates real orphan cleanup behind a dry-run", async ({
    page,
  }) => {
    const requests = await mockStudioApi(page, ({ method, pathname, body }) => {
      if (method === "DELETE" && pathname === "/api/v1/backups/bak-1") {
        return { status: 204, body: null };
      }
      if (method === "POST" && pathname === "/api/v1/maintenance/orphans/cleanup") {
        return {
          status: 200,
          body: orphanCleanup(body as { dry_run: boolean; retention_hours: number }),
        };
      }
      return undefined;
    });

    await page.goto(`/projects/${PROJECT_ID}/settings`);

    const backupsRegion = page.getByRole("region", {
      name: /^(?:Project backups|Bản sao lưu của dự án)$/i,
    });
    await expect(backupsRegion).toContainText(/Project Backups \(2\)|Bản sao lưu dự án \(2\)/);
    for (const backup of backups) {
      await expect(backupsRegion.getByText(backup.filename)).toBeVisible();
    }
    const deletes = () => requests.filter((r) => r.method === "DELETE");
    const backupFile = backups[0].filename.replace(/\./g, "\\.");
    const deleteBackupName = new RegExp(`^(?:Delete backup|Xóa bản sao lưu) ${backupFile}$`);
    const deleteBackupTitle = new RegExp(`(?:Delete backup|Xóa bản sao lưu) ${backupFile}\\?`);
    await backupsRegion.getByRole("button", { name: deleteBackupName }).click();
    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText(deleteBackupTitle);
    await dialog.getByRole("button", { name: /^(?:Cancel|Hủy)$/i }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    expect(deletes()).toEqual([]);

    await backupsRegion.getByRole("button", { name: deleteBackupName }).click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: /^(?:Delete backup|Xóa bản sao lưu)$/i })
      .click();
    await expect.poll(() => deletes().map((r) => r.pathname)).toEqual(["/api/v1/backups/bak-1"]);

    // Orphan cleanup touches every project, so it lives on the workspace System page.
    await expect(
      page.getByRole("region", { name: /^(?:Orphan media maintenance|Bảo trì media mồ côi)$/i }),
    ).toHaveCount(0);
    await page.goto("/system");
    await expect(
      page.getByRole("region", {
        name: /^(?:Observability summary|Tổng quan quan sát hệ thống)$/i,
      }),
    ).toContainText(/2 archives|2 bản sao lưu/);
    const orphans = page.getByRole("region", {
      name: /^(?:Orphan media maintenance|Bảo trì media mồ côi)$/i,
    });
    const realCleanup = orphans.getByRole("button", {
      name: /^(?:Delete Orphan Files|Xóa file mồ côi)$/,
    });
    await expect(realCleanup).toBeDisabled();
    await expect(orphans).toContainText(
      /Run a dry-run with the current retention window before deleting orphan files\.|Hãy chạy dry-run với khoảng lưu giữ hiện tại trước khi xóa file mồ côi\./,
    );

    await orphans
      .getByRole("button", { name: /^(?:Dry-Run Cleanup|Dọn dẹp thử \(dry-run\))$/i })
      .click();
    await expect(orphans.getByTestId("dry-run-report")).toContainText(
      /Dry-run report: 2 orphan files would be deleted|Báo cáo dry-run: 2 file mồ côi sẽ bị xóa/,
    );
    await expect(realCleanup).toBeEnabled();

    await realCleanup.click();
    const cleanupDialog = page.getByRole("alertdialog");
    await expect(cleanupDialog).toContainText(
      /Delete orphan files older than 24h across all projects\?|Xóa các file mồ côi cũ hơn 24 giờ trên mọi dự án\?/,
    );
    await cleanupDialog.getByRole("button", { name: /^(?:Cancel|Hủy)$/i }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);

    // Changing the retention window invalidates the preview and disables real cleanup again.
    await orphans.getByLabel(/^(?:Retention window \(hours\)|Khoảng lưu giữ \(giờ\))$/i).fill("48");
    await expect(realCleanup).toBeDisabled();

    const cleanups = requests.filter((r) => r.pathname === "/api/v1/maintenance/orphans/cleanup");
    expect(cleanups.map((r) => r.body)).toEqual([{ dry_run: true, retention_hours: 24 }]);
  });
});
