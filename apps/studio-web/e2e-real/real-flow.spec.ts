import {
  expect,
  request as playwrightRequest,
  test,
  type APIRequestContext,
  type Locator,
} from "@playwright/test";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { components } from "../src/lib/api/schema";
import {
  WEB_ORIGIN,
  generationTimeoutSeconds,
  isLiveMode,
  readHandoff,
  reportDir,
} from "./support/config";
import {
  audioStreamFacts,
  ffprobeSummary,
  generateSineWav,
  maxVolumeDb,
  sha256Bytes,
  sha256File,
} from "./support/media";
import { NetworkRecorder, normalizePath } from "./support/net";
import { UiReport } from "./support/report";

/**
 * Full product flow through the REAL browser UI against a REAL stack, with NO API mocking:
 * project -> connection -> script -> shots -> generate a take -> select -> Edit (timeline) ->
 * Deliver (export MP4). Offline uses the in-process fake muse2api gateway (free); live uses a real
 * gateway (paid, opt-in) and takes the key from MUSE2API_LIVE_KEY in this process only.
 * See scripts/ui_e2e_real.sh and ops/MUSE2API_LIVE_CHECK.md.
 */
type Schemas = components["schemas"];

const live = isLiveMode();
const handoff = readHandoff();
const gatewayKey = live ? (process.env.MUSE2API_LIVE_KEY ?? "") : (handoff.gateway_key ?? "");
const GENERATION_TIMEOUT_MS = generationTimeoutSeconds() * 1000;
const VIDEO_MODEL = process.env.MUSE2API_LIVE_VIDEO_MODEL?.trim() || "muse-video";
const REQUESTED_SECONDS = 4;
const TRIM_END_SECONDS = 0.5;
const EXPECTED_TIMELINE_SECONDS = REQUESTED_SECONDS - TRIM_END_SECONDS;
// Offline only: a generated WAV is uploaded and attached as background music, so the export must
// carry an audible mixed audio track (ADR-016). Shorter than the timeline, so it also loops.
const WITH_MUSIC = !live;
const MUSIC_SECONDS = 2;
const MUSIC_FILENAME = "ui-e2e-sine.wav";
const CONNECTION_NAME = `ui-e2e muse2api ${Date.now().toString(36)}`;
const PROJECT_NAME = `UI E2E project ${Date.now().toString(36)}`;
// A unique tag per run: a fixed prompt let the gateway/muse.ai return a previously generated
// video (two runs produced byte-identical files from different task ids), which would make a
// "live" pass prove nothing about fresh generation.
const RUN_TAG = randomBytes(3).toString("hex");
// UI_E2E_SHOT_ACTION swaps the subject entirely (one line, no newline): used to tell a fresh
// generation from a replayed asset by comparing the bytes of runs with different subjects.
const SHOT_SUBJECT =
  (process.env.UI_E2E_SHOT_ACTION ?? "").replace(/\s+/g, " ").trim() ||
  "A red fox runs through fresh snow";
const SHOT_ACTION = `${SHOT_SUBJECT}, take ${RUN_TAG}`;
// UI_E2E_SCENE renames the scene together with the subject: the scene title becomes the
// "Environment" of the compiled prompt, so a leftover "Snow forest" would prime the provider.
const SCENE_TITLE = (process.env.UI_E2E_SCENE ?? "").replace(/\s+/g, " ").trim() || "Snow forest";
const SCRIPT = [
  `SCENE 1: ${SCENE_TITLE}`,
  "SHOT 1: Fox runs",
  `- Action: ${SHOT_ACTION}`,
  `- Duration: ${REQUESTED_SECONDS}`,
  "",
].join("\n");

// ----------------------------------------------------------------------------- locale helpers

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Exact match of any alternative (English / Vietnamese labels of the same control). */
const exact = (...alternatives: string[]) =>
  new RegExp(`^(?:${alternatives.map(escapeRegExp).join("|")})$`);
/** Prefix match of any alternative. */
const starts = (...alternatives: string[]) =>
  new RegExp(`^(?:${alternatives.map(escapeRegExp).join("|")})`);
const anyOf = (...alternatives: string[]) => new RegExp(alternatives.map(escapeRegExp).join("|"));

const L = {
  adminTokenLabel: exact("Studio admin token", "Token quản trị Studio"),
  connect: exact("Connect", "Kết nối"),
  online: exact("Online", "Trực tuyến"),
  noToken: /no token|chưa có token/i,
  newConnection: exact("New connection", "Kết nối mới"),
  connectionForm: exact("Create provider connection", "Tạo kết nối nhà cung cấp"),
  connectionName: starts("Connection name", "Tên kết nối"),
  baseUrl: starts("Base URL"),
  apiKey: starts("Default API key", "API key mặc định"),
  createConnection: exact("Create connection", "Tạo kết nối"),
  testProbe: exact("Test & probe", "Kiểm tra kết nối"),
  healthy: exact("healthy", "Hoạt động tốt"),
  models: /^\d+ (?:items?|mục)$/,
  newProject: exact("New project", "Dự án mới"),
  projectForm: exact("New project", "Tạo dự án mới"),
  projectName: starts("Project name", "Tên dự án"),
  aspectRatio: starts("Aspect ratio", "Tỉ lệ khung hình"),
  createProject: exact("Create project", "Tạo dự án"),
  startWithScript: starts("Start with the script", "Bắt đầu với kịch bản"),
  scriptContent: exact("Script content", "Nội dung kịch bản"),
  saveDraft: exact("Save draft revision & analyze", "Lưu bản thảo revision & phân tích"),
  importedRevision: anyOf("Imported script revision", "Đã nhập revision kịch bản"),
  applyRevision: exact(
    "Apply revision to Story Bible & shots",
    "Áp dụng revision vào Story Bible & shot",
  ),
  scenesDetected: exact("Scenes detected", "Scene phát hiện"),
  shotsGenerated: exact("Generated shots", "Shot đã sinh"),
  backToScript: exact("Back to script", "Quay lại kịch bản"),
  scriptApplied: anyOf("Script applied", "Kịch bản đã áp dụng"),
  sceneRegion: new RegExp(`^(?:Scene|Cảnh) 1 · ${escapeRegExp(SCENE_TITLE)}$`),
  openShotLink: /^(?:Open shot 1 · Fox runs|Mở shot 1 · Fox runs)/,
  storyBible: exact("Story Bible"),
  shotRailEntry: /^Shot 1 · Fox runs/,
  shotAction: exact("Shot action", "Mô tả hành động của shot"),
  setupTitle: exact("Generation setup", "Cấu hình sinh take"),
  connection: exact("Connection", "Kết nối"),
  done: exact("Done", "Xong"),
  generate: /^(?:Generate|Sinh take)\s+Shot 1/,
  confirmGenerate: exact("Confirm and queue", "Xác nhận và đưa vào hàng đợi"),
  inFlight: /Queued|Running|Đang chờ|Đang chạy/,
  succeeded: /Succeeded|Thành công/,
  failedLike: /Failed|Timed out|Canceled|Thất bại|Hết thời gian|Đã hủy/,
  awaiting: /Awaiting input|Chờ phản hồi/,
  takesList: exact("Takes", "Các take"),
  showTake1: exact("Show Take 1", "Xem Take 1"),
  previewTake1: exact("Preview Take 1", "Xem trước Take 1"),
  selectTake1: exact("Select Take 1", "Chọn Take 1"),
  openQueuePage: exact("Open queue page", "Mở trang hàng đợi"),
  assemble: exact("Assemble timeline", "Ghép timeline"),
  trimEnd: exact("Trim end (s)", "Trim cuối (s)"),
  unsaved: /Unsaved changes|Thay đổi chưa lưu/,
  saveEdits: exact("Save clip edits", "Lưu thay đổi"),
  matchesSaved: /Matches saved sequence|Khớp bản đã lưu/,
  exportMp4: exact("Export MP4", "Xuất MP4"),
  loadPreview: exact("Load video preview", "Tải video xem trước"),
  download: /^(?:Download verified MP4|Tải MP4 đã kiểm tra)/,
  ffprobeOk: /FFprobe verification passed|Đã kiểm tra bằng FFprobe/,
  sequenceTab: exact("Sequence"),
  addMusic: exact("Add music track", "Thêm track nhạc"),
  audioFile: exact("Audio file", "File âm thanh"),
  mixedAudio: /mixed audio: 1 music track|âm thanh đã trộn: 1 track nhạc/,
};

const STAGE_HREF = {
  script: "script-studio",
  shot: "shot-board",
  edit: "timeline-editor",
  deliver: "deliver",
} as const;

// ----------------------------------------------------------------------------- spec

test("real browser flow: project -> connection -> script -> take -> edit -> export, no mocks", async ({
  page,
}) => {
  const dir = reportDir();
  const report = new UiReport(handoff.mode, dir);
  report.addSecret(handoff.admin_token);
  report.addSecret(gatewayKey);
  const net = new NetworkRecorder(page, report);
  const pageErrors: string[] = [];
  const consoleErrors: { text: string; status: number | null }[] = [];
  let stepNumber = 0;
  let currentStep = "boot";
  let keyOnScreen = false;
  let projectId = "";

  /**
   * Keep the generated clip next to the report (git-ignored) and record its hash before any
   * later assertion can fail: the stack's media root is deleted afterwards, and a paid video
   * must not be lost. The hash also lets a reader tell a fresh generation from a replay.
   */
  let musicPath = "";
  async function keepGeneratedClip(): Promise<void> {
    const shotList = (await (await api.get(`/api/v1/projects/${projectId}/shots`)).json()) as {
      id: string;
    }[];
    const takeList = (await (
      await api.get(`/api/v1/queue/shots/${shotList[0].id}/takes`)
    ).json()) as { id: string; asset_id: string }[];
    const bytes = await (await api.get(`/api/v1/assets/${takeList[0].asset_id}/download`)).body();
    fs.mkdirSync(path.join(dir, "media"), { recursive: true });
    fs.writeFileSync(path.join(dir, "media", "generated-clip.mp4"), bytes);
    report.data.generated_clip = {
      take_id: takeList[0].id,
      size_bytes: bytes.length,
      sha256: sha256Bytes(bytes),
    };
  }

  const api: APIRequestContext = await playwrightRequest.newContext({
    baseURL: handoff.api_url,
    extraHTTPHeaders: { "X-Studio-Admin-Token": handoff.admin_token },
  });
  const control: APIRequestContext = await playwrightRequest.newContext({
    baseURL: handoff.control_url,
  });

  // No API mocking, enforced at runtime: any attempt to intercept network traffic fails the test.
  // (Names are assembled from pieces so this file never contains the forbidden calls literally.)
  const interceptorNames = ["rou" + "te", "rou" + "teFromHAR"];
  for (const name of interceptorNames) {
    const refuse = () => {
      throw new Error(`${name} is forbidden: this suite must talk to the real backend.`);
    };
    Object.defineProperty(page, name, { value: refuse, configurable: true });
    Object.defineProperty(page.context(), name, { value: refuse, configurable: true });
  }

  page.on("pageerror", (error) => {
    const text = report.scrub(`${error.name}: ${error.message}`);
    pageErrors.push(text);
    report.consoleEntries.push({ type: "pageerror", text, step: currentStep });
  });
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = report.scrub(message.text());
    const status = /status of (\d{3})/.exec(text)?.[1];
    consoleErrors.push({ text, status: status ? Number(status) : null });
    report.consoleEntries.push({ type: "console.error", text, step: currentStep });
  });
  if (process.env.UI_E2E_LOCALE) {
    // Optional: run the same flow in the other locale (the app default is Vietnamese).
    await page.addInitScript(
      `window.localStorage.setItem("muse:studio:locale", ${JSON.stringify(process.env.UI_E2E_LOCALE)});`,
    );
  }

  // ---- step runner: timing, per-step screenshot, failure evidence --------------------------
  interface StepContext {
    shot: (label?: string) => Promise<void>;
    deferShot: () => void;
  }
  async function step(name: string, body: (s: StepContext) => Promise<void>): Promise<void> {
    stepNumber += 1;
    const number = String(stepNumber).padStart(2, "0");
    await test.step(name, async () => {
      currentStep = name;
      net.step = name;
      const started = Date.now();
      let firstShot: string | null = null;
      let deferred = false;
      const shot = async (label?: string) => {
        if (keyOnScreen) throw new Error("screenshot refused: a gateway key is on screen");
        const slug = (label ?? name)
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .slice(0, 60);
        const rel = path.join("screenshots", `${number}-${slug}.png`);
        // Let finite CSS/Web animations (drawer slide-in, dialog fade) finish: no mid-transition frames.
        await page.evaluate(() =>
          Promise.all(
            document
              .getAnimations()
              .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
              .map((animation) => animation.finished.catch(() => undefined)),
          ),
        );
        await page.screenshot({ path: path.join(dir, rel), fullPage: true });
        firstShot ??= rel;
      };
      try {
        await body({ shot, deferShot: () => (deferred = true) });
        expect(pageErrors, `uncaught page errors during "${name}"`).toEqual([]);
        if (!deferred && firstShot === null) await shot();
        report.steps.push({
          name,
          status: "passed",
          seconds: Number(((Date.now() - started) / 1000).toFixed(2)),
          screenshot: firstShot,
        });
      } catch (error) {
        let failureShot: string | null = null;
        if (!keyOnScreen) {
          try {
            failureShot = path.join("screenshots", `${number}-FAILED.png`);
            await page.screenshot({ path: path.join(dir, failureShot), fullPage: true });
          } catch {
            failureShot = null;
          }
        }
        report.steps.push({
          name,
          status: "failed",
          seconds: Number(((Date.now() - started) / 1000).toFixed(2)),
          screenshot: failureShot,
          error: report
            .scrub(String(error instanceof Error ? error.message : error))
            .slice(0, 1500),
        });
        throw error;
      }
    });
  }

  // ---- small UI helpers -------------------------------------------------------------------
  const workspaceLink = (href: string) => page.locator(`header a[href="${href}"]`).first();
  const stageLink = (stage: keyof typeof STAGE_HREF) =>
    page.locator(`header a[href$="/${STAGE_HREF[stage]}"]`).first();
  const queuePill = () => page.getByTestId("queue-pill");

  /** Decoder state plus the mean brightness of the frame the element currently shows (0-255). */
  async function videoFacts(video: Locator) {
    return video.evaluate((element: HTMLVideoElement) => {
      let meanBrightness: number | null = null;
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 64;
        canvas.height = 36;
        const context = canvas.getContext("2d");
        if (context && element.videoWidth > 0) {
          context.drawImage(element, 0, 0, canvas.width, canvas.height);
          const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
          let sum = 0;
          for (let index = 0; index < data.length; index += 4) {
            sum += (data[index] + data[index + 1] + data[index + 2]) / 3;
          }
          meanBrightness = Number((sum / (data.length / 4)).toFixed(1));
        }
      } catch {
        meanBrightness = null; // tainted canvas: not measurable
      }
      return {
        readyState: element.readyState,
        width: element.videoWidth,
        height: element.videoHeight,
        duration: element.duration,
        error: element.error?.code ?? null,
        meanBrightness,
      };
    });
  }

  /** Types the gateway key. Live mode avoids `fill(key)`: Playwright echoes fill values in logs. */
  async function typeGatewayKey(field: Locator): Promise<void> {
    if (!gatewayKey) {
      throw new Error(
        live
          ? "MUSE2API_LIVE_KEY is not set in the Playwright environment."
          : "The offline handoff has no gateway key.",
      );
    }
    keyOnScreen = true;
    if (!live) {
      await field.fill(gatewayKey);
      return;
    }
    await field.evaluate((element: HTMLInputElement, value: string) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(element, value);
      element.dispatchEvent(new Event("input", { bubbles: true }));
    }, gatewayKey);
  }

  async function cancelActiveTasks(): Promise<void> {
    // Stop paying: ask the orchestrator (and through it the gateway) to cancel unfinished tasks.
    if (!projectId) return;
    try {
      const tasks = await api.get("/api/v1/queue/tasks", {
        params: { project_id: projectId, limit: 100 },
      });
      if (!tasks.ok()) return;
      const page_ = (await tasks.json()) as Schemas["QueueTaskPageOut"];
      for (const task of page_.items) {
        if (!["succeeded", "failed", "poll_timeout", "canceled"].includes(task.state)) {
          await api.post(`/api/v1/queue/tasks/${task.id}/cancel`);
        }
      }
    } catch {
      // best effort
    }
  }

  async function getJson<T>(url: string, params?: Record<string, string | number>): Promise<T> {
    const response = await api.get(url, { params });
    expect(response.status(), `GET ${normalizePath(url)}`).toBe(200);
    return (await response.json()) as T;
  }

  // =========================================================================================
  try {
    // ---- a. open the app, enter the admin token ------------------------------------------
    await step("a. open the app and enter the admin token", async ({ shot }) => {
      await page.goto("/");
      await expect(page.getByTestId("session-menu")).toBeVisible();
      await page.getByTestId("session-menu").click();
      await page.getByLabel(L.adminTokenLabel).fill(handoff.admin_token);
      await page.getByRole("button", { name: L.connect }).click();
      net.tokenEntered = true;
      await expect(page.getByText(L.online)).toBeVisible();
      await expect(page.getByTestId("session-menu")).not.toHaveAttribute("aria-label", L.noToken);
      await page.keyboard.press("Escape");
      await expect(page.getByLabel(L.adminTokenLabel)).toBeHidden();
      // With the token in place no alert (auth warning) remains on the page.
      await expect.poll(() => page.getByRole("alert").count(), { timeout: 15_000 }).toBe(0);
      await shot();
    });

    // ---- b. create a muse2api connection, run the connection test --------------------------
    await step("b. create the muse2api connection and test it", async ({ shot, deferShot }) => {
      deferShot();
      await workspaceLink("/connections").click();
      await expect(page.getByTestId("connections-page")).toBeVisible();
      await page.getByRole("button", { name: L.newConnection }).click();
      const form = page.getByRole("form", { name: L.connectionForm });
      await form.getByLabel(L.connectionName).fill(CONNECTION_NAME);
      // The create form only offers muse2api now (shown as text); older builds had a <select>.
      const providerType = form.getByLabel(/^(?:Provider type|Loại nhà cung cấp)/);
      if (await providerType.evaluate((element) => element.tagName === "SELECT")) {
        await providerType.selectOption("muse2api");
      } else {
        await expect(providerType).toHaveText("muse2api");
      }
      await form.getByLabel(L.baseUrl).fill(handoff.gateway_url);
      const keyField = form.getByLabel(L.apiKey);
      await typeGatewayKey(keyField); // no screenshot is taken while the key is on screen
      await form.getByRole("button", { name: L.createConnection }).click();
      // The product clears the key and closes the form after creating the connection.
      await expect(form).toBeHidden();
      const keyStillInDom = await page.evaluate(
        (value) =>
          document.body.innerText.includes(value) || document.body.innerHTML.includes(value),
        gatewayKey,
      );
      expect(keyStillInDom, "the gateway key must not remain anywhere in the page").toBe(false);
      keyOnScreen = false;

      const card = page.locator('[data-testid^="connection-card-"]').filter({
        hasText: CONNECTION_NAME,
      });
      await expect(card).toBeVisible();
      await expect(card).toContainText("muse2api");
      await expect(card).toContainText(handoff.gateway_url.replace(/\/$/, ""));
      await expect(card).toContainText("********");
      await card.getByRole("button", { name: L.testProbe }).click();
      await expect(card.getByText(L.healthy)).toBeVisible({ timeout: 60_000 });
      // Capability probe snapshot: the model list of the gateway (count shown by the product).
      const modelsValue = page
        .locator("dt")
        .filter({ hasText: /^models$/ })
        .locator("xpath=following-sibling::dd[1]");
      await expect(modelsValue).toHaveText(L.models);
      const modelCount = Number(/\d+/.exec((await modelsValue.textContent()) ?? "")?.[0] ?? "0");
      expect(modelCount).toBeGreaterThanOrEqual(1);
      report.data.probe_models_count = modelCount;
      await shot();
    });

    // ---- c. create a project through the UI form -------------------------------------------
    await step("c. create a 16:9 project and land in it", async ({ shot }) => {
      await workspaceLink("/projects").click();
      await page.getByRole("button", { name: L.newProject }).first().click();
      const form = page.getByRole("form", { name: L.projectForm });
      await form.getByLabel(L.projectName).fill(PROJECT_NAME);
      await form.getByLabel(L.aspectRatio).selectOption("16:9");
      await form.getByRole("button", { name: L.createProject }).click();
      const notice = page.getByRole("status").filter({ hasText: PROJECT_NAME });
      await expect(notice).toBeVisible();
      await shot("project-created");
      await notice.getByRole("link", { name: L.startWithScript }).click();
      await expect(page).toHaveURL(/\/projects\/[^/]+\/script-studio/);
      projectId = /\/projects\/([^/?#]+)/.exec(page.url())?.[1] ?? "";
      expect(projectId).toMatch(/^proj_/);
      await expect(page.locator("header")).toContainText(PROJECT_NAME);
    });

    // ---- d. script stage -------------------------------------------------------------------
    await step(
      "d. import the script, apply the proposal, see scene + shot + Story Bible",
      async ({ shot }) => {
        await page.getByLabel(L.scriptContent).fill(SCRIPT);
        await page.getByRole("button", { name: L.saveDraft }).click();
        const result = page.getByRole("status").filter({ hasText: L.importedRevision });
        await expect(result).toBeVisible();
        await expect(
          result
            .locator("dt", { hasText: L.scenesDetected })
            .locator("xpath=following-sibling::dd[1]"),
        ).toHaveText("1");
        await shot("proposal-reviewed");
        await result.getByRole("button", { name: L.applyRevision }).click();
        await expect(
          result
            .locator("dt", { hasText: L.shotsGenerated })
            .locator("xpath=following-sibling::dd[1]"),
        ).toHaveText("1");
        await shot("proposal-applied");
        await page.getByRole("button", { name: L.backToScript }).click();
        await expect(page.getByRole("article", { name: PROJECT_NAME })).toContainText(
          L.scriptApplied,
        );
        await expect(page.getByRole("region", { name: L.sceneRegion })).toBeVisible();
        await expect(page.getByRole("link", { name: L.openShotLink })).toBeVisible();
        await expect(page.getByRole("complementary", { name: L.storyBible })).toContainText(
          SCENE_TITLE,
        );
      },
    );

    // ---- e. shot stage: generate, observe polling, play, select ----------------------------
    await step(
      "e. generate a take, watch it arrive without reload, play it, select it",
      async ({ shot }) => {
        await page.getByRole("link", { name: L.openShotLink }).click();
        await expect(page).toHaveURL(/\/shot-board\?shot=/);
        await expect(
          page.getByTestId("shot-rail").getByRole("button", { name: L.shotRailEntry }),
        ).toBeVisible();
        await expect(page.getByTestId("shot-latest-task")).toHaveCount(0);

        const composer = page.getByTestId("shot-composer");
        const action = composer.getByRole("textbox", { name: L.shotAction });
        const original = await action.inputValue();
        expect(original).toContain(SHOT_ACTION);

        // Hotkey G ("generate") must do nothing while typing in the action field.
        const tasksPostsBefore = net.count("POST", /^\/api\/v1\/queue\/tasks$/);
        await action.click();
        await page.keyboard.press("End");
        await page.keyboard.type("g");
        await expect(action).toHaveValue(`${original}g`);
        await expect(page.getByRole("alertdialog")).toHaveCount(0);
        await expect(page.getByRole("dialog")).toHaveCount(0);
        await page.keyboard.press("Backspace");
        await expect(action).toHaveValue(original);
        expect(net.count("POST", /^\/api\/v1\/queue\/tasks$/)).toBe(tasksPostsBefore);

        // Generation setup: connection + model; duration and format are shown by the composer.
        await composer
          .getByRole("button", { name: /muse-video|No provider chosen|Chưa chọn provider/ })
          .click();
        const setup = page.getByRole("dialog", { name: L.setupTitle });
        await setup
          .getByLabel(L.connection)
          .selectOption({ label: `${CONNECTION_NAME} (muse2api)` });
        await setup.getByLabel("Model").fill(VIDEO_MODEL);
        await shot("generation-setup");
        await setup.getByRole("button", { name: L.done }).click();
        await expect(setup).toBeHidden();
        await expect(composer).toContainText(`${VIDEO_MODEL} · ${CONNECTION_NAME}`);
        await expect(composer).toContainText(new RegExp(`${REQUESTED_SECONDS}\\s?s`));
        await expect(composer).toContainText("16:9");

        // Generate with the button; the confirmation names provider and model.
        await composer.getByRole("button", { name: L.generate }).click();
        const confirm = page.getByRole("alertdialog");
        await expect(confirm).toContainText(CONNECTION_NAME);
        await expect(confirm).toContainText(VIDEO_MODEL);
        await expect(confirm).toContainText("muse2api");
        await shot("confirm-dialog");
        const navigationsBefore = net.mainFrameNavigations;
        await page.evaluate(() => {
          (window as unknown as Record<string, string>).__e2eNoReload = "alive";
        });
        await confirm.getByRole("button", { name: L.confirmGenerate }).click();
        await expect(confirm).toBeHidden();

        // In flight: latest-task panel + queue pill show a running task.
        const latest = page.getByTestId("shot-latest-task");
        await expect(latest).toContainText(L.inFlight);
        await expect(queuePill()).toContainText(/1 (?:running|đang chạy)/);
        await shot("generating");

        // The UI polls: wait for the terminal state WITHOUT reloading the page.
        await expect
          .poll(
            async () => {
              const text = (await latest.innerText()).replace(/\s+/g, " ");
              if (L.failedLike.test(text) || L.awaiting.test(text)) {
                throw new Error(`generation did not succeed: ${report.scrub(text).slice(0, 400)}`);
              }
              return L.succeeded.test(text);
            },
            { timeout: GENERATION_TIMEOUT_MS, intervals: [1000] },
          )
          .toBe(true);
        const strip = page.getByRole("list", { name: L.takesList });
        await expect(strip.getByRole("button", { name: L.showTake1 })).toBeVisible();
        expect(
          await page.evaluate(() => (window as unknown as Record<string, string>).__e2eNoReload),
          "the page must not have been reloaded while generating",
        ).toBe("alive");
        expect(net.mainFrameNavigations).toBe(navigationsBefore);
        await shot("take-arrived");
        await keepGeneratedClip();

        // Play the take: the <video> must really decode.
        await page.getByRole("button", { name: L.previewTake1 }).click();
        const video = page.locator("video").first();
        await expect(video).toBeVisible();
        await expect
          .poll(async () => (await videoFacts(video)).readyState, { timeout: 60_000 })
          .toBeGreaterThanOrEqual(2);
        const facts = await videoFacts(video);
        expect(facts.error).toBeNull();
        expect(facts.width).toBeGreaterThan(0);
        expect(facts.height).toBeGreaterThan(0);
        expect(Math.abs(facts.duration - REQUESTED_SECONDS)).toBeLessThanOrEqual(live ? 1.5 : 0.5);
        // The element reports readyState >= 2 slightly before the first frame is painted, so a
        // single sample can read black (seen against the real gateway): poll like the export step.
        const takeBrightnessTrail: (number | null)[] = [facts.meanBrightness];
        try {
          await expect
            .poll(
              async () => {
                const sample = (await videoFacts(video)).meanBrightness;
                takeBrightnessTrail.push(sample);
                return sample;
              },
              { timeout: 15_000 },
            )
            .toBeGreaterThan(15);
        } catch (error) {
          throw new Error(
            `the take must show a real picture, not black (brightness trail ${takeBrightnessTrail}): ${(error as Error).message}`,
          );
        }
        report.data.take_video_in_browser = { ...facts, brightnessTrail: takeBrightnessTrail };
        await shot("take-playing");

        // Select the take. The backend may already have selected the first take on its own.
        const selectButton = page.getByRole("button", { name: L.selectTake1 });
        if (await selectButton.isVisible()) {
          await selectButton.click();
        } else {
          report.observe(
            "The first take was selected automatically (no explicit select click was possible).",
          );
        }
        await expect(page.getByTestId("take-selected-badge")).toBeVisible();
      },
    );

    // ---- f. queue drawer and page ----------------------------------------------------------
    await step("f. queue drawer and queue page show the task as succeeded", async ({ shot }) => {
      await queuePill().click();
      const drawer = page.getByRole("dialog", { name: /^(?:Queue|Hàng đợi)$/ });
      await expect(drawer).toBeVisible();
      await expect(drawer).toContainText(/Shot 1 · Fox runs/);
      await shot("queue-drawer");
      await drawer.getByRole("link", { name: L.openQueuePage }).click();
      await expect(page).toHaveURL(/\/queue-monitor/);
      const task = page.getByRole("article").filter({ hasText: /tsk_/ });
      await expect(task).toContainText(L.succeeded);
      await expect(task).toContainText(/1\/\d+/);
    });

    // ---- g. edit stage: take bin, assemble, trim, save --------------------------------------
    await step("g. assemble the timeline, trim the clip end, save", async ({ shot }) => {
      await stageLink("edit").click();
      await expect(page.getByTestId("timeline-editor-page")).toBeVisible();
      const bin = page.getByTestId("take-bin");
      await expect(bin).toContainText("1/1");
      await expect(bin).toContainText(/Shot 1/);
      await shot("take-bin-before-assemble");
      await page.getByRole("button", { name: L.assemble }).click();
      await expect(page.getByTestId("timeline-clip")).toHaveCount(1);
      const viewerImage = page.getByTestId("clip-viewer").getByRole("img").first();
      await expect(viewerImage).toBeVisible();
      await expect
        .poll(() =>
          viewerImage.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth),
        )
        .toBeGreaterThan(0);
      await expect(page.getByTestId("clip-effective-duration")).toContainText(/4\s?s/);

      await page.getByRole("spinbutton", { name: L.trimEnd }).fill(String(TRIM_END_SECONDS));
      await expect(page.getByTestId("clip-edit-status")).toContainText(L.unsaved);
      await page.getByRole("button", { name: L.saveEdits }).click();
      await expect(page.getByTestId("clip-edit-status")).toContainText(L.matchesSaved);
      await expect(page.getByTestId("clip-effective-duration")).toContainText(/3[.,]5\s?s/);
      await shot("edit-saved");

      if (WITH_MUSIC) {
        // Background music: upload a generated WAV through the music section, attach, save.
        fs.mkdirSync(path.join(dir, "media"), { recursive: true });
        musicPath = path.join(dir, "media", MUSIC_FILENAME);
        generateSineWav(musicPath, MUSIC_SECONDS);
        await page.getByRole("tab", { name: L.sequenceTab }).click();
        await page.getByRole("button", { name: L.addMusic }).click();
        const musicTrack = page.getByTestId("music-track");
        await expect(musicTrack.getByTestId("music-track-without-asset")).toBeVisible();
        await musicTrack.getByTestId("music-upload-input").setInputFiles(musicPath);
        await expect(musicTrack.getByTestId("music-track-without-asset")).toHaveCount(0, {
          timeout: 60_000,
        });
        await expect(musicTrack.getByLabel(L.audioFile)).not.toHaveValue("");
        await expect(page.getByTestId("timeline-music-track")).toContainText(MUSIC_FILENAME);
        await expect(page.getByTestId("clip-edit-status")).toContainText(L.unsaved);
        await page.getByRole("button", { name: L.saveEdits }).click();
        await expect(page.getByTestId("clip-edit-status")).toContainText(L.matchesSaved);
        await shot("edit-music-saved");
      }
    });

    // ---- h. deliver stage: export, preview, download -----------------------------------------
    let downloadedPath = "";
    const brightnessTrail: (number | null)[] = [];
    await step("h. export 1280x720 @ 30 fps, preview and download the MP4", async ({ shot }) => {
      await stageLink("deliver").click();
      await expect(page.getByTestId("deliver-page")).toBeVisible();
      await page
        .locator("label")
        .filter({ has: page.getByRole("radio", { name: /^1280x720/ }) })
        .click();
      await page
        .locator("label")
        .filter({ has: page.getByRole("radio", { name: /^30 fps$/ }) })
        .click();
      await expect(page.getByTestId("export-contents")).toContainText(/1280x720/);
      await expect(page.getByTestId("export-contents")).toContainText(/30 fps/);
      if (WITH_MUSIC) {
        await expect(page.getByTestId("export-contents-audio")).toContainText(L.mixedAudio);
        await expect(page.getByTestId("export-skipped-features")).toHaveCount(0);
      }
      await page.getByRole("button", { name: L.exportMp4 }).click();
      const status = page.getByTestId("export-job-status");
      await expect(status).toBeVisible();
      await expect(status).toContainText(/Succeeded|Thành công/, { timeout: 300_000 });
      await expect(status).toContainText(L.ffprobeOk);
      await shot("export-succeeded");

      await page.getByRole("button", { name: L.loadPreview }).click();
      const video = page.locator("video").first();
      await expect(video).toBeVisible();
      await expect
        .poll(async () => (await videoFacts(video)).readyState, { timeout: 60_000 })
        .toBeGreaterThanOrEqual(2);
      const facts = await videoFacts(video);
      brightnessTrail.push(facts.meanBrightness);
      expect(facts.error).toBeNull();
      expect(facts.width).toBe(1280);
      expect(facts.height).toBe(720);
      expect(Math.abs(facts.duration - EXPECTED_TIMELINE_SECONDS)).toBeLessThanOrEqual(0.5);
      await expect
        .poll(async () => (await videoFacts(video)).meanBrightness, {
          message: `the exported preview must show a real picture, not black (trail ${brightnessTrail})`,
          timeout: 10_000,
        })
        .toBeGreaterThan(15);
      report.data.export_video_in_browser = facts;
      await shot("export-preview");

      const downloadPromise = page.waitForEvent("download");
      await page.getByRole("button", { name: L.download }).click();
      const download = await downloadPromise;
      fs.mkdirSync(path.join(dir, "media"), { recursive: true });
      downloadedPath = path.join(dir, "media", "exported-via-ui.mp4");
      await download.saveAs(downloadedPath);
      expect(download.suggestedFilename()).toMatch(/\.mp4$/i);
    });

    // ---- i. ground truth through the real API + SQLite + gateway ----------------------------
    await step("i. ground truth: API, database hashes, ffprobe, gateway, request log", async () => {
      const projects = await getJson<Schemas["ProjectOut"][]>("/api/v1/projects");
      expect(projects.map((project) => project.id)).toEqual([projectId]);
      expect(projects[0].name).toBe(PROJECT_NAME);
      expect(projects[0].aspect_ratio).toBe("16:9");

      const shots = await getJson<Schemas["ProjectShotOut"][]>(
        `/api/v1/projects/${projectId}/shots`,
      );
      expect(shots).toHaveLength(1);
      expect(shots[0].duration_seconds).toBe(REQUESTED_SECONDS);

      const takes = await getJson<Schemas["ShotTakeOut"][]>(
        `/api/v1/queue/shots/${shots[0].id}/takes`,
      );
      expect(takes).toHaveLength(1);
      const take = takes[0];
      expect(take.is_selected).toBe(true);
      expect(shots[0].selected_take_id).toBe(take.id);
      expect(take.first_frame_asset_id).toBeTruthy();
      expect(take.last_frame_asset_id).toBeTruthy();

      const connections = await getJson<Schemas["ConnectionOut"][]>("/api/v1/connections");
      expect(connections).toHaveLength(1);
      const connection = connections[0];
      expect(connection.provider_type).toBe("muse2api"); // never the fabricating mock provider
      expect(connection.base_url.replace(/\/$/, "")).toBe(handoff.gateway_url.replace(/\/$/, ""));
      expect(connection.name).toBe(CONNECTION_NAME);
      expect(connection.health_state).toBe("healthy");
      expect(connection.api_key_masked.includes(gatewayKey)).toBe(false);

      const tasks = await getJson<Schemas["QueueTaskPageOut"]>("/api/v1/queue/tasks", {
        project_id: projectId,
        limit: 100,
      });
      expect(tasks.items).toHaveLength(1);
      const task = tasks.items[0];
      expect(task.state).toBe("succeeded");
      expect(task.attempt_count).toBe(1);
      expect(task.task_type).toBe("video");
      expect(task.model_id).toBe(VIDEO_MODEL);
      expect(task.connection_id).toBe(connection.id);
      expect(task.take_id).toBe(take.id);
      expect(task.result_asset_id).toBe(take.asset_id);
      expect(task.external_task_id).toBeTruthy();

      const timeline = await getJson<Schemas["TimelineSequenceOut"]>(
        `/api/v1/projects/${projectId}/timeline`,
      );
      expect(timeline.manifest.video_clips).toHaveLength(1);
      const [clip] = timeline.manifest.video_clips;
      expect(clip.take_id).toBe(take.id);
      expect(clip.trim_end_seconds).toBeCloseTo(TRIM_END_SECONDS, 3);
      expect(Math.abs(timeline.total_duration_seconds - EXPECTED_TIMELINE_SECONDS)).toBeLessThan(
        0.1,
      );
      const musicAssetId = timeline.manifest.audio_tracks[0]?.asset_id ?? null;
      if (WITH_MUSIC) {
        expect(timeline.manifest.audio_tracks).toHaveLength(1);
        expect(timeline.manifest.audio_tracks[0]).toMatchObject({ muted: false });
        expect(musicAssetId).toBeTruthy();
      } else {
        expect(timeline.manifest.audio_tracks).toEqual([]);
      }

      const exports = await getJson<Schemas["ExportJobStatusOut"][]>(
        `/api/v1/projects/${projectId}/timeline/exports`,
      );
      expect(exports).toHaveLength(1);
      const exported = exports[0];
      expect(exported.state).toBe("succeeded");
      expect(exported.resolution).toBe("1280x720");
      expect(exported.fps).toBe(30);
      expect(exported.output_asset_id).toBeTruthy();
      expect(exported.ffprobe_verification).toBeTruthy();

      // Recorded asset rows (read-only SQLite behind the stack's control server).
      const assetsResponse = await control.get("/assets", { params: { project_id: projectId } });
      const rows = (
        (await assetsResponse.json()) as {
          assets: {
            id: string;
            asset_type: string;
            mime_type: string;
            size_bytes: number;
            sha256: string;
            storage_rel_path: string;
          }[];
        }
      ).assets;
      expect(new Set(rows.map((row) => row.id))).toEqual(
        new Set([
          take.asset_id,
          take.first_frame_asset_id,
          take.last_frame_asset_id,
          exported.output_asset_id,
          ...(musicAssetId ? [musicAssetId] : []),
        ]),
      );
      const byId = new Map(rows.map((row) => [row.id, row]));
      for (const row of rows) {
        expect(row.size_bytes).toBeGreaterThan(0);
        const onDisk = path.join(handoff.media_root, row.storage_rel_path);
        expect(sha256File(onDisk), `asset ${row.id} hash on disk`).toBe(row.sha256);
      }
      const outRow = byId.get(exported.output_asset_id as string);
      expect(outRow?.mime_type).toBe("video/mp4");

      // The MP4 downloaded through the UI is the backend asset, byte for byte.
      const downloadedHash = sha256File(downloadedPath);
      expect(downloadedHash).toBe(outRow?.sha256);
      const viaApi = await api.get(`/api/v1/assets/${exported.output_asset_id}/download`);
      expect(viaApi.status()).toBe(200);
      expect(sha256Bytes(await viaApi.body())).toBe(downloadedHash);
      const probe = ffprobeSummary(downloadedPath);
      expect(probe.hasVideo).toBe(true);
      expect(probe.codec).toBe("h264");
      expect(probe.width).toBe(1280);
      expect(probe.height).toBe(720);
      expect(probe.fps).toBeCloseTo(30, 1);
      expect(
        Math.abs((probe.durationSeconds ?? 0) - EXPECTED_TIMELINE_SECONDS),
      ).toBeLessThanOrEqual(0.5);
      // Every export carries an AAC track; with music it must be audible and as long as the cut.
      const audio = audioStreamFacts(downloadedPath);
      expect(audio.hasAudio).toBe(true);
      expect(audio.codec).toBe("aac");
      expect(
        Math.abs((audio.durationSeconds ?? 0) - EXPECTED_TIMELINE_SECONDS),
      ).toBeLessThanOrEqual(0.5);
      let exportMaxVolumeDb: number | null = null;
      if (WITH_MUSIC) {
        exportMaxVolumeDb = maxVolumeDb(downloadedPath);
        expect(exportMaxVolumeDb).toBeGreaterThan(-60);
        const musicRow = byId.get(musicAssetId as string);
        expect(musicRow?.asset_type).toBe("audio");
        expect(musicRow?.mime_type).toBe("audio/wav");
        // The uploaded file is the generated WAV, byte for byte.
        expect(musicRow?.sha256).toBe(sha256File(musicPath));
      }

      const clipRow = byId.get(take.asset_id);
      expect(clipRow?.mime_type).toBe("video/mp4");
      const clipProbe = ffprobeSummary(
        path.join(handoff.media_root, clipRow?.storage_rel_path ?? ""),
      );
      expect(clipProbe.hasVideo).toBe(true);
      expect(Math.abs((clipProbe.durationSeconds ?? 0) - REQUESTED_SECONDS)).toBeLessThanOrEqual(
        live ? 1.5 : 0.5,
      );

      // The gateway (offline fake): exactly one paid-style POST, nothing unauthorized.
      const gateway = (await (await control.get("/gateway")).json()) as {
        available: boolean;
        video_posts?: number;
        paths_seen?: string[];
        unauthorized_requests?: number;
      };
      if (live) {
        expect(gateway.available).toBe(false);
      } else {
        expect(gateway.available).toBe(true);
        expect(gateway.video_posts).toBe(1);
        expect(
          (gateway.paths_seen ?? []).filter((entry) => entry === "POST /v1/videos"),
        ).toHaveLength(1);
        expect(gateway.unauthorized_requests).toBe(0);
        expect((gateway.paths_seen ?? []).some((entry) => entry.includes("/v1/images"))).toBe(
          false,
        );
      }

      report.data.ground_truth = {
        project_id: projectId,
        shot_id: shots[0].id,
        take_id: take.id,
        task: {
          id: task.id,
          state: task.state,
          attempt_count: task.attempt_count,
          poll_count: task.poll_count,
        },
        connection: {
          provider_type: connection.provider_type,
          health_state: connection.health_state,
        },
        timeline_total_seconds: timeline.total_duration_seconds,
        export: { id: exported.export_id, resolution: exported.resolution, fps: exported.fps },
        assets: rows.map((row) => ({
          id: row.id,
          type: row.asset_type,
          mime: row.mime_type,
          size_bytes: row.size_bytes,
          sha256: row.sha256,
        })),
        downloaded_sha256: downloadedHash,
        downloaded_ffprobe: probe,
        downloaded_audio: { ...audio, max_volume_db: exportMaxVolumeDb },
        gateway: live ? "live gateway (not observable from here)" : gateway,
      };
    });

    // ---- proof that the browser really talked to the real backend ---------------------------
    await step("proof: real traffic, no mocks, no server errors, console clean", async () => {
      // 1. No interception anywhere in this suite's sources (mocked specs live in e2e/, not here).
      const suiteDir = path.dirname(fileURLToPath(import.meta.url));
      const forbidden = [
        "." + "rou" + "te(",
        "rou" + "teFromHAR",
        "." + "ful" + "fill(",
        "m" + "sw/",
      ];
      const sources = fs
        .readdirSync(suiteDir, { recursive: true })
        .map(String)
        .filter((name) => name.endsWith(".ts"));
      expect(sources.length).toBeGreaterThan(0);
      for (const name of sources) {
        const text = fs.readFileSync(path.join(suiteDir, name), "utf8");
        for (const token of forbidden) {
          expect(text.includes(token), `${name} must not use ${token}`).toBe(false);
        }
      }
      report.data.sources_checked_for_mocking = sources.sort();

      // 2. All browser traffic went to the vite preview origin.
      expect([...net.origins]).toEqual([WEB_ORIGIN]);
      expect(net.api.length).toBeGreaterThan(0);

      // 3. No server errors; 4xx only where the product legitimately triggers them.
      const serverErrors = net.api.filter((entry) => entry.status >= 500);
      expect(serverErrors, "5xx responses seen by the page").toEqual([]);
      const unexpected4xx = net.api.filter((entry) => {
        if (entry.status < 400) return false;
        if (entry.status === 401 && !entry.tokenEntered) return false; // before the token was typed
        if (
          entry.status === 404 &&
          entry.method === "GET" &&
          entry.path.endsWith("/{id}/timeline")
        ) {
          return false; // "no timeline yet" is signalled as 404 before the first assemble
        }
        return true;
      });
      expect(unexpected4xx, "unexpected 4xx responses seen by the page").toEqual([]);
      const timeline404 = net.api.filter((entry) => entry.status === 404).length;
      const preToken401 = net.api.filter((entry) => entry.status === 401).length;
      if (timeline404 > 0) {
        report.observe(
          `GET /api/v1/projects/{id}/timeline answered 404 ${timeline404}x before the first assemble ("no timeline yet"); the browser logs each as a console error.`,
        );
      }
      if (preToken401 > 0) {
        report.observe(
          `${preToken401} request(s) were sent and answered 401 before the admin token was entered (the app queries before a token exists).`,
        );
      }

      // 4. The stack's own API log shows the same requests.
      const logged = (
        (await (await control.get("/api-requests")).json()) as {
          requests: { method: string; path: string; status: number }[];
        }
      ).requests.map((entry) => ({ ...entry, path: normalizePath(entry.path) }));
      expect(logged.filter((entry) => entry.status >= 500)).toEqual([]);
      const key = (method: string, pattern: RegExp) => ({
        method,
        pattern,
        browser: net.count(method, pattern),
        api: logged.filter(
          (entry) => entry.method === method && pattern.test(entry.path) && entry.status < 300,
        ).length,
      });
      const keyEndpoints = [
        key("GET", /^\/api\/v1\/connections$/),
        key("POST", /^\/api\/v1\/connections$/),
        key("POST", /^\/api\/v1\/connections\/\{id\}\/test$/),
        key("POST", /^\/api\/v1\/projects$/),
        key("POST", /^\/api\/v1\/projects\/\{id\}\/scripts\/import$/),
        key("GET", /^\/api\/v1\/projects\/\{id\}\/shots$/),
        key("POST", /^\/api\/v1\/queue\/tasks$/),
        key("GET", /^\/api\/v1\/queue\/tasks$/),
        key("GET", /^\/api\/v1\/queue\/shots\/\{id\}\/takes$/),
        key("GET", /^\/api\/v1\/assets\/\{id\}\/download$/),
        key("POST", /^\/api\/v1\/projects\/\{id\}\/timeline\/assemble$/),
        key("GET", /^\/api\/v1\/projects\/\{id\}\/timeline$/),
        key("POST", /^\/api\/v1\/projects\/\{id\}\/timeline\/exports$/),
        key("GET", /^\/api\/v1\/projects\/\{id\}\/timeline\/exports\/\{id\}$/),
        ...(WITH_MUSIC
          ? [
              key("GET", /^\/api\/v1\/projects\/\{id\}\/assets$/),
              key("POST", /^\/api\/v1\/assets\/upload$/),
            ]
          : []),
      ];
      for (const entry of keyEndpoints) {
        const label = `${entry.method} ${entry.pattern.source}`;
        expect(entry.browser, `page never called ${label}`).toBeGreaterThan(0);
        expect(entry.api, `API log lacks ${label}`).toBeGreaterThanOrEqual(entry.browser);
      }
      report.data.key_endpoints = keyEndpoints.map((entry) => ({
        endpoint: `${entry.method} ${entry.pattern.source}`,
        seen_by_page: entry.browser,
        in_api_log: entry.api,
      }));
      report.data.page_origins = [...net.origins];
      report.data.aborted_api_requests = net.failed.length;

      // 5. Console: only the logged consequences of the allowed 4xx may appear.
      const budget = new Map<number, number>([
        [401, preToken401],
        [404, timeline404],
      ]);
      const unexplained = consoleErrors.filter((entry) => {
        if (entry.status === null) return true;
        const left = budget.get(entry.status) ?? 0;
        if (left <= 0) return true;
        budget.set(entry.status, left - 1);
        return false;
      });
      for (const entry of unexplained) report.defect(`console.error: ${entry.text}`);
      expect(unexplained, "console errors not explained by an allowed 4xx").toEqual([]);
      expect(pageErrors).toEqual([]);
    });

    report.result = "passed";
  } catch (error) {
    if (!report.data.error) report.data.error = report.scrub(String(error)).slice(0, 3000);
    await cancelActiveTasks();
    throw error;
  } finally {
    report.data.console_error_count = consoleErrors.length;
    report.data.page_error_count = pageErrors.length;
    const written = report.write();
    console.log(`[ui-e2e] ${report.result}; report: ${written.md}`);
    await api.dispose();
    await control.dispose();
  }
});
