import { expect, test } from "@playwright/test";
import { PROJECT_ID, emptyQueue, mockStudioApi } from "./support/studio-mocks";

// Task-based check: a shot whose last generation failed shows why on the Shot Board, and a new
// task is only requested (with force_retry) after an explicit confirmation.

const failedTask = {
  id: "task-failed-1",
  project_id: PROJECT_ID,
  scene_id: "scene-1",
  shot_id: "shot-1",
  connection_id: "conn-mock",
  task_type: "video",
  model_id: "muse-video-mock-v1",
  idempotency_key: "server-key",
  priority: 10,
  state: "failed",
  external_task_id: null,
  account_used: null,
  attempt_count: 3,
  max_attempts: 3,
  poll_count: 4,
  max_polls: 60,
  next_poll_delay_seconds: null,
  error_category: "provider_error",
  retryable: true,
  error_message_redacted: "Upstream returned HTTP 503 three times.",
  result_asset_id: null,
  take_id: null,
  history_log: [],
  pending_input: null,
};

test("a failed shot explains why and starts a new task only after confirmation", async ({
  page,
}) => {
  const requests = await mockStudioApi(page, ({ method, pathname, body }) => {
    if (method === "GET" && pathname === "/api/v1/queue/tasks") {
      return {
        status: 200,
        body: {
          ...emptyQueue,
          items: [failedTask],
          total: 1,
          summary: { total_tasks: 1, active_tasks: 0, failed_tasks: 1, awaiting_input_tasks: 0 },
        },
      };
    }
    if (method === "POST" && pathname === "/api/v1/queue/tasks") {
      const request = body as { force_retry: boolean };
      return {
        status: 201,
        body: {
          ...failedTask,
          id: "task-new-1",
          state: "queued",
          created_new: request.force_retry,
        },
      };
    }
    return undefined;
  });

  await page.goto(`/projects/${PROJECT_ID}/shot-board?shot=shot-1`);

  // The page has no activity bar: the selected shot's latest task explains the failure and
  // links to the queue.
  const latest = page.getByTestId("shot-latest-task");
  await expect(latest).toContainText(/Failed|Thất bại/);
  await expect(latest).toContainText("Upstream returned HTTP 503 three times. (provider_error)");
  await expect(
    latest.getByRole("link", {
      name: /Open Generation Queue|Mở Hàng đợi sinh media/,
    }),
  ).toHaveAttribute("href", `/projects/${PROJECT_ID}/queue-monitor`);

  // Two connections exist, so the user picks one before generating, from the composer's
  // model chip.
  const retry = latest.getByRole("button", { name: /^(?:Start a new task|Bắt đầu tác vụ mới)$/ });
  await expect(retry).toBeDisabled();
  const composer = page.getByTestId("shot-composer");
  await composer
    .getByRole("button", { name: /^(?:No provider chosen|Chưa chọn nhà cung cấp)$/ })
    .click();
  const setup = page.getByRole("dialog", { name: /^(?:Generation setup|Cấu hình sinh take)$/ });
  await expect(setup.getByTestId("generation-setup")).toBeVisible();
  await setup.getByLabel(/^(?:Connection|Kết nối)$/).selectOption("conn-mock");
  await setup.getByLabel("Model").fill("muse-video-mock-v1");
  await expect(setup.getByTestId("connection-cost-label")).toContainText(
    /Mock provider: no provider cost\.|Nhà cung cấp mock: không tốn chi phí nhà cung cấp\./,
  );
  await setup.getByRole("button", { name: /^(?:Done|Xong)$/ }).click();
  await expect(setup).toBeHidden();
  await expect(
    composer.getByRole("button", { name: "muse-video-mock-v1 · Mock provider", exact: true }),
  ).toBeVisible();

  await retry.click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText(/always creates a new task|luôn tạo tác vụ mới/);
  expect(requests.filter((r) => r.method === "POST")).toEqual([]);
  await confirm.getByRole("button", { name: /^(?:Confirm new task|Xác nhận tác vụ mới)$/ }).click();

  await expect(page.getByTestId("shot-enqueue-result")).toContainText(
    /Queued video task task-new-1|Đã đưa tác vụ video vào hàng đợi: task-new-1/,
  );
  expect(
    requests
      .filter((r) => r.method === "POST" && r.pathname === "/api/v1/queue/tasks")
      .map((r) => (r.body as { force_retry: boolean }).force_retry),
  ).toEqual([true]);
});
