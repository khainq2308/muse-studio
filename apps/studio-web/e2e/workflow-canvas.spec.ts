import { expect, test } from "@playwright/test";
import { PROJECT_ID, mockStudioApi, type Recorded } from "./support/studio-mocks";

const BASE = `/api/v1/projects/${PROJECT_ID}/workflows`;
const RUNS = `${BASE}/wf_prod/runs`;

/** Subset of `GET /api/v1/workflow-node-types` (backend NODE_CATALOG + executor kinds). */
const nodeTypes = [
  ["ScriptInput", {}, { script: "Script" }, "real", false],
  ["ManualApproval", { in: "Prompt" }, { out: "Prompt" }, "gate", false],
  ["VideoGenerate", { prompt: "Prompt" }, { task: "TaskRef" }, "real", true],
  ["WaitForTask", { task: "TaskRef" }, { video: "VideoAsset" }, "real", false],
  ["ImageGenerate", { prompt: "Prompt" }, { image: "ImageAsset" }, "simulated", false],
].map(([node_type, inputs, outputs, executor, spends_quota]) => ({
  node_type,
  inputs,
  outputs,
  executor,
  spends_quota,
  cacheable: false,
  config_schema: { type: "object", additionalProperties: true },
}));

/** WorkflowCreateOut: approval gate -> VideoGenerate -> WaitForTask (production_v1 tail). */
const workflow = {
  id: "wf_prod",
  project_id: PROJECT_ID,
  name: "Production pipeline",
  current_version: 3,
  execution_order: ["n_approval", "n_video", "n_wait"],
  cache_keys: { n_approval: "a".repeat(64), n_video: "b".repeat(64), n_wait: "c".repeat(64) },
  nodes: [
    { node_id: "n_approval", node_type: "ManualApproval", config: {}, inputs: {}, outputs: {} },
    {
      node_id: "n_video",
      node_type: "VideoGenerate",
      config: { connection_id: "conn-live", model_id: "veo-3" },
      inputs: {},
      outputs: {},
    },
    { node_id: "n_wait", node_type: "WaitForTask", config: {}, inputs: {}, outputs: {} },
  ],
  edges: [
    {
      edge_id: "e1",
      source_node_id: "n_approval",
      source_port: "out",
      target_node_id: "n_video",
      target_port: "prompt",
    },
    {
      edge_id: "e2",
      source_node_id: "n_video",
      source_port: "task",
      target_node_id: "n_wait",
      target_port: "task",
    },
  ],
  ui_layout: {
    n_approval: { x: 0, y: 0 },
    n_video: { x: 300, y: 80 },
    n_wait: { x: 600, y: 160 },
  },
};

const preflight = {
  workflow_id: "wf_prod",
  workflow_version: 3,
  run_mode: "full",
  start_node_id: null,
  execution_plan_order: workflow.execution_order,
  execution_mode: "real",
  spends_quota: true,
  spending_nodes: [
    {
      node_id: "n_video",
      node_type: "VideoGenerate",
      connection_id: "conn-live",
      connection_name: "Muse gateway",
      provider_type: "muse2api",
      live: true,
      model_id: "veo-3",
      only_changed: true,
      scene_id: null,
      shot_count: 3,
      shot_cap: 50,
    },
  ],
  quota_confirmation: "f".repeat(64),
};

function execution(node_id: string, node_type: string, state: string) {
  return {
    node_id,
    node_type,
    state,
    cache_key: "",
    cache_hit: false,
    logs: [`${node_type} ${state}`],
    output_refs: {},
    error_category: null,
    started_at: null,
    ended_at: null,
  };
}

/** WorkflowRunDetailOut after the confirmed run stopped at the approval gate. */
const waitingRun = {
  run_id: "run_e2e01",
  workflow_id: "wf_prod",
  workflow_version: 3,
  run_mode: "full",
  status: "waiting_approval",
  execution_mode: "real",
  execution_plan_order: workflow.execution_order,
  error_message: null,
  created_at: "2026-10-26T09:00:00Z",
  finished_at: null,
  spending_nodes: preflight.spending_nodes,
  node_executions: [
    execution("n_approval", "ManualApproval", "waiting_approval"),
    execution("n_video", "VideoGenerate", "blocked"),
    execution("n_wait", "WaitForTask", "blocked"),
  ],
};

test.describe("Workflow Canvas module", () => {
  test("preflight, quota confirmation, confirmed run and its history row", async ({ page }) => {
    let started = false;
    const requests = await mockStudioApi(page, ({ method, pathname }: Recorded) => {
      if (method === "GET" && pathname === BASE) return { status: 200, body: workflow };
      if (method === "GET" && pathname === "/api/v1/workflow-node-types") {
        return { status: 200, body: nodeTypes };
      }
      if (method === "GET" && pathname === RUNS) {
        return {
          status: 200,
          body: started
            ? [
                {
                  run_id: "run_e2e01",
                  workflow_version: 3,
                  run_mode: "full",
                  status: "waiting_approval",
                  execution_mode: "real",
                  error_message: null,
                  created_at: waitingRun.created_at,
                  finished_at: null,
                  node_state_counts: { waiting_approval: 1, blocked: 2 },
                },
              ]
            : [],
        };
      }
      if (method === "GET" && pathname === `${RUNS}/run_e2e01`) {
        return { status: 200, body: waitingRun };
      }
      if (method === "POST" && pathname === `${RUNS}/preflight`) {
        return { status: 200, body: preflight };
      }
      if (method === "POST" && pathname === RUNS) {
        started = true;
        return {
          status: 201,
          body: {
            run_id: "run_e2e01",
            status: "waiting_approval",
            execution_mode: "real",
            execution_plan_order: workflow.execution_order,
            node_executions: waitingRun.node_executions,
          },
        };
      }
      return undefined;
    });

    await page.goto(`/projects/${PROJECT_ID}/workflow-canvas`);
    const canvas = page.getByRole("region", {
      name: /^(?:Workflow DAG canvas|Canvas DAG của workflow)$/i,
    });
    await expect(canvas.locator(".react-flow__node")).toHaveCount(3);
    await expect(canvas.getByTestId("workflow-node-executor-n_video")).toHaveText(
      /^(?:Real|Thật)$/,
    );
    await expect(canvas.getByTestId("workflow-node-executor-n_approval")).toHaveText(
      /^(?:Gate|Cổng)$/,
    );
    await expect(
      page.getByRole("region", { name: /^(?:Run history|Lịch sử chạy)$/ }),
    ).toContainText(/No runs yet|Chưa có lần chạy nào/);

    await page.getByLabel(/^(?:Run mode|Chế độ chạy)$/i).selectOption("full");
    const execute = page.getByRole("button", { name: /^(?:Execute|Thực thi) \(full\)$/ });
    await execute.click();

    const dialog = page.getByRole("alertdialog");
    await expect(dialog).toContainText(
      /Confirm workflow run \(full\)|Xác nhận chạy workflow \(full\)/,
    );
    await expect(dialog).toContainText(/may use provider quota|có thể tốn quota của nhà cung cấp/);
    const spending = dialog.getByTestId("quota-node-n_video");
    await expect(spending).toContainText("muse2api");
    await expect(spending).toContainText("Muse gateway");
    await expect(spending).toContainText("veo-3");
    await expect(spending).toContainText(/up to 3 shots|tối đa 3 shot/);
    await expect(dialog).toContainText(/at most 50 shots|tối đa 50 shot/);
    expect(requests.filter((r) => r.method === "POST" && r.pathname === RUNS)).toEqual([]);

    await dialog.getByRole("button", { name: /^(?:Confirm and run|Xác nhận và chạy)$/ }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(execute).toBeFocused();
    expect(
      requests.filter((r) => r.method === "POST" && r.pathname === RUNS).map((r) => r.body),
    ).toEqual([
      {
        run_mode: "full",
        force_rerun: false,
        start_node_id: null,
        quota_confirmation: preflight.quota_confirmation,
      },
    ]);
    expect(requests.filter((r) => r.pathname === `${RUNS}/preflight`).map((r) => r.body)).toEqual([
      { run_mode: "full", force_rerun: false, start_node_id: null },
    ]);

    const row = page.getByTestId("workflow-run-run_e2e01");
    await expect(row).toHaveAttribute("data-status", "waiting_approval");
    await expect(row).toHaveAttribute("aria-pressed", "true");
    await expect(canvas.getByTestId("workflow-node-n_approval")).toHaveAttribute(
      "data-state",
      "waiting_approval",
    );
    // The selected run is kept in the URL, so it survives a reload.
    await expect(page).toHaveURL(/[?&]run=run_e2e01/);
    await page.reload();
    await expect(page.getByTestId("workflow-run-run_e2e01")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(
      page.getByRole("button", { name: /^(?:Review gate|Xem xét cổng) n_approval$/ }),
    ).toBeVisible();
  });
});
