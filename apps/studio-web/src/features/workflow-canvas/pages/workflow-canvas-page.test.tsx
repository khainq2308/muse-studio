import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { WorkflowCreateResponse } from "@/features/workflow-canvas/api";
import { WorkflowCanvasPage } from "@/features/workflow-canvas/pages/workflow-canvas-page";
import type { components } from "@/lib/api/schema";

type Schemas = components["schemas"];
type NodeType = Schemas["WorkflowNodeTypeOut"];
type RunDetail = Schemas["WorkflowRunDetailOut"];
type RunSummary = Schemas["WorkflowRunSummaryOut"];
type Preflight = Schemas["WorkflowPreflightOut"];

// React Flow measures nodes with ResizeObserver and reads the viewport transform via
// DOMMatrixReadOnly; jsdom implements neither, so install inert stand-ins for this file only.
const originalResizeObserver = globalThis.ResizeObserver;
const originalDOMMatrixReadOnly = globalThis.DOMMatrixReadOnly;

beforeAll(() => {
  class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  class DOMMatrixReadOnlyStub {
    m22 = 1;
  }
  globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
  globalThis.DOMMatrixReadOnly = DOMMatrixReadOnlyStub as unknown as typeof DOMMatrixReadOnly;
});

afterAll(() => {
  globalThis.ResizeObserver = originalResizeObserver;
  globalThis.DOMMatrixReadOnly = originalDOMMatrixReadOnly;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const BASE = "/api/v1/projects/proj-1/workflows";
const RUNS = `${BASE}/wf-1/runs`;

const objectSchema = { type: "object", additionalProperties: true };

/** Mirrors `GET /api/v1/workflow-node-types` for the types used here. */
const catalog: NodeType[] = [
  {
    node_type: "ScriptInput",
    inputs: {},
    outputs: { script: "Script" },
    executor: "real",
    spends_quota: false,
    cacheable: true,
    config_schema: objectSchema,
  },
  {
    node_type: "ManualApproval",
    inputs: { in: "Prompt" },
    outputs: { out: "Prompt" },
    executor: "gate",
    spends_quota: false,
    cacheable: false,
    config_schema: {
      properties: {
        gate_name: {
          anyOf: [{ maxLength: 255, type: "string" }, { type: "null" }],
          default: null,
          title: "Gate Name",
        },
      },
      title: "ManualApprovalConfig",
      type: "object",
    },
  },
  {
    node_type: "PromptTemplate",
    inputs: { shots: "Shot[]" },
    outputs: { prompts: "Prompt" },
    executor: "real",
    spends_quota: false,
    cacheable: true,
    config_schema: {
      properties: { enforce_linter: { default: true, title: "Enforce Linter", type: "boolean" } },
      title: "PromptTemplateConfig",
      type: "object",
    },
  },
  {
    node_type: "VideoGenerate",
    inputs: { prompt: "Prompt" },
    outputs: { task: "TaskRef" },
    executor: "real",
    spends_quota: true,
    cacheable: false,
    config_schema: {
      properties: {
        connection_id: { maxLength: 64, minLength: 1, title: "Connection Id", type: "string" },
        model_id: {
          anyOf: [{ maxLength: 128, minLength: 1, type: "string" }, { type: "null" }],
          default: null,
          title: "Model Id",
        },
        only_changed: { default: true, title: "Only Changed", type: "boolean" },
        scene_id: {
          anyOf: [{ maxLength: 64, minLength: 1, type: "string" }, { type: "null" }],
          default: null,
          title: "Scene Id",
        },
      },
      required: ["connection_id"],
      title: "VideoGenerateConfig",
      type: "object",
    },
  },
  {
    node_type: "ImageGenerate",
    inputs: { prompt: "Prompt" },
    outputs: { image: "ImageAsset" },
    executor: "simulated",
    spends_quota: false,
    cacheable: true,
    config_schema: objectSchema,
  },
];

const connections = [
  {
    id: "conn-live",
    name: "Muse gateway",
    provider_type: "muse2api",
    enabled: true,
    base_url: "https://gateway.example",
    api_key_masked: "sk-***",
    capabilities_snapshot: {},
    health_state: "healthy",
    last_checked_at: null,
    last_error_redacted: null,
    latency_ms: null,
    max_concurrency: 2,
    proxy_display_host: null,
    timeout_seconds: 60,
  },
  {
    id: "conn-mock",
    name: "Local mock",
    provider_type: "mock",
    enabled: true,
    base_url: "mock://",
    api_key_masked: "",
    capabilities_snapshot: {},
    health_state: "healthy",
    last_checked_at: null,
    last_error_redacted: null,
    latency_ms: null,
    max_concurrency: 2,
    proxy_display_host: null,
    timeout_seconds: 60,
  },
];

const createdWorkflow: WorkflowCreateResponse = {
  id: "wf-1",
  project_id: "proj-1",
  name: "Script to Batch Film Pipeline",
  current_version: 1,
  execution_order: ["n_script_in", "n_approval", "n_render"],
  cache_keys: {
    n_script_in: "merkle-script-1234567890",
    n_approval: "merkle-review-1234567890",
    n_render: "merkle-render-1234567890",
  },
  nodes: [
    { node_id: "n_script_in", node_type: "ScriptInput" },
    { node_id: "n_approval", node_type: "ManualApproval" },
    { node_id: "n_render", node_type: "PromptTemplate" },
  ],
  edges: [
    {
      edge_id: "e1",
      source_node_id: "n_script_in",
      source_port: "script",
      target_node_id: "n_approval",
      target_port: "in",
    },
    {
      edge_id: "e2",
      source_node_id: "n_approval",
      source_port: "out",
      target_node_id: "n_render",
      target_port: "shots",
    },
  ],
  // A genuinely custom (operator-saved) layout: positions do not share a single row.
  ui_layout: { n_script_in: { x: 0, y: 120 }, n_approval: { x: 240, y: 320 } },
};

function execution(
  node_id: string,
  state: Schemas["NodeExecutionState"],
  extra: Partial<Schemas["WorkflowNodeExecutionOut"]> = {},
): Schemas["WorkflowNodeExecutionOut"] {
  return {
    node_id,
    node_type: createdWorkflow.nodes.find((n) => n.node_id === node_id)?.node_type ?? "Node",
    state,
    cache_key: createdWorkflow.cache_keys[node_id] ?? "",
    cache_hit: false,
    logs: [`${node_id} log`],
    output_refs: {},
    ...extra,
  };
}

function runDetail(overrides: Partial<RunDetail> = {}): RunDetail {
  return {
    run_id: "run-1",
    workflow_id: "wf-1",
    workflow_version: 1,
    run_mode: "full",
    status: "waiting_approval",
    execution_mode: "real",
    execution_plan_order: ["n_script_in", "n_approval", "n_render"],
    created_at: "2026-10-26T10:00:00Z",
    finished_at: null,
    node_executions: [
      execution("n_script_in", "succeeded"),
      execution("n_approval", "waiting_approval"),
      execution("n_render", "blocked"),
    ],
    ...overrides,
  };
}

function summary(detail: RunDetail): RunSummary {
  const counts: Record<string, number> = {};
  for (const item of detail.node_executions) counts[item.state] = (counts[item.state] ?? 0) + 1;
  return {
    run_id: detail.run_id,
    workflow_version: detail.workflow_version,
    run_mode: detail.run_mode,
    status: detail.status,
    execution_mode: detail.execution_mode,
    created_at: detail.created_at,
    finished_at: detail.finished_at,
    node_state_counts: counts,
  };
}

function preflight(overrides: Partial<Preflight> = {}): Preflight {
  return {
    workflow_id: "wf-1",
    workflow_version: 1,
    run_mode: "full",
    start_node_id: null,
    execution_plan_order: ["n_script_in", "n_approval", "n_render"],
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
        shot_count: 12,
        shot_cap: 50,
      },
      {
        node_id: "n_video_mock",
        node_type: "VideoGenerate",
        connection_id: "conn-mock",
        connection_name: "Local mock",
        provider_type: "mock",
        live: false,
        model_id: "mock-video",
        only_changed: false,
        scene_id: "scene-2",
        shot_count: 3,
        shot_cap: 50,
      },
    ],
    quota_confirmation: "token-1",
    ...overrides,
  };
}

interface ApiCall {
  method: string;
  path: string;
  search: URLSearchParams;
  body: unknown;
}

type Handler = (call: ApiCall) => { status: number; body: unknown } | undefined;

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * Routes fetch calls through `handler`; defaults: no workflow yet (404), the catalog, the
 * connections and an empty run history. Unmatched calls fail loudly with a 500.
 */
function mockApi(handler: Handler = () => undefined) {
  const calls: ApiCall[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://localhost");
    const call: ApiCall = {
      method: (init?.method ?? "GET").toUpperCase(),
      path: url.pathname,
      search: url.searchParams,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    const response = handler(call);
    if (response) return jsonResponse(response.status, response.body);
    if (call.method === "GET") {
      if (call.path === BASE) return jsonResponse(404, { detail: "Project chưa có Workflow nào." });
      if (call.path === "/api/v1/workflow-node-types") return jsonResponse(200, catalog);
      if (call.path === "/api/v1/connections") return jsonResponse(200, connections);
      if (call.path === RUNS) return jsonResponse(200, []);
    }
    return jsonResponse(500, { detail: `Unmocked ${call.method} ${call.path}` });
  });
  vi.stubGlobal("fetch", fetchMock);
  return {
    calls,
    to: (method: string, path: string) =>
      calls.filter((call) => call.method === method && call.path === path),
  };
}

const existingWorkflow: Handler = ({ method, path }) =>
  method === "GET" && path === BASE ? { status: 200, body: createdWorkflow } : undefined;

/** Combines handlers; the first one that answers wins. */
function routes(...handlers: Handler[]): Handler {
  return (call) => {
    for (const handler of handlers) {
      const response = handler(call);
      if (response) return response;
    }
    return undefined;
  };
}

/** Run history containing `detail`, and its detail route. */
function withRun(detail: () => RunDetail): Handler {
  return ({ method, path }) => {
    if (method !== "GET") return undefined;
    if (path === RUNS) return { status: 200, body: [summary(detail())] };
    if (path === `${RUNS}/${detail().run_id}`) return { status: 200, body: detail() };
    return undefined;
  };
}

function renderPage(props: Partial<Parameters<typeof WorkflowCanvasPage>[0]> = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const ui: ReactNode = <WorkflowCanvasPage projectId="proj-1" {...props} />;
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

async function waitForCanvas() {
  await screen.findByRole("region", { name: "Canvas DAG của workflow" });
}

function nodeList() {
  return within(screen.getByRole("region", { name: "Các nút của workflow" }));
}

function inspector() {
  return within(screen.getByRole("region", { name: "Trình kiểm tra nút" }));
}

function runButton() {
  return within(screen.getByRole("region", { name: "Điều khiển thực thi workflow" })).getByRole(
    "button",
    { name: /Chạy kế hoạch dry-run|Thực thi|Đang/ },
  );
}

describe("WorkflowCanvasPage: loading and creating", () => {
  it("loads the project workflow and labels every node with its executor from the catalog", async () => {
    const api = mockApi(existingWorkflow);
    renderPage();

    await waitForCanvas();
    expect(api.to("GET", BASE)).toHaveLength(1);
    expect(screen.getByText("v1")).toBeInTheDocument();
    expect(document.querySelectorAll(".react-flow__node")).toHaveLength(3);
    await waitFor(() =>
      expect(screen.getByTestId("workflow-node-n_script_in")).toHaveAttribute(
        "data-executor",
        "real",
      ),
    );
    expect(screen.getByTestId("workflow-node-executor-n_script_in")).toHaveTextContent("Thật");
    expect(screen.getByTestId("workflow-node-executor-n_approval")).toHaveTextContent("Cổng");
    // No page-wide "simulation" claim: nothing in this graph is simulated.
    expect(screen.queryByText("Mô phỏng")).not.toBeInTheDocument();
    expect(screen.getByRole("note")).not.toHaveTextContent(/chưa được hỗ trợ/);
  });

  it("renders a retryable alert when loading the project workflow fails with a server error", async () => {
    mockApi(({ method, path }) =>
      method === "GET" && path === BASE
        ? { status: 503, body: { detail: "Database busy." } }
        : undefined,
    );
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      "Không thể tải workflow của dự án. Kiểm tra Orchestrator và thử lại.",
    );
    expect(within(alert).getByRole("button", { name: "Thử lại" })).toBeInTheDocument();
  });

  it("offers production_v1 (default) and m3_default templates with a description each", async () => {
    const api = mockApi(({ method, path }) =>
      method === "POST" && path === BASE ? { status: 201, body: createdWorkflow } : undefined,
    );
    renderPage();

    const production = await screen.findByRole("radio", {
      name: /Sản xuất: từ kịch bản đến bản xuất/,
    });
    expect(production).toBeChecked();
    expect(screen.getByText(/sinh video → chờ → ghép timeline → xuất/)).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("radio", { name: /Lập kế hoạch: từ kịch bản đến cổng duyệt/ }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Tạo workflow pipeline" }));
    await waitForCanvas();

    expect(api.to("POST", BASE).map((call) => call.body)).toEqual([
      {
        name: "Từ kịch bản đến phim",
        description:
          "Đọc kịch bản, dựng Story Bible và shot, sinh video rồi ghép và xuất phim; dừng ở các bước cần bạn duyệt.",
        use_default_m3_template: true,
        template: "m3_default",
      },
    ]);
    expect(screen.getByTestId("workflow-node-n_script_in")).toHaveAttribute(
      "data-state",
      "not_run",
    );
    expect(nodeList().getByRole("button", { name: /n_approval/ })).toHaveTextContent("Chưa chạy");
    expect(screen.getByLabelText("Chế độ chạy")).toHaveValue("dry_run");
  });

  it("asks for confirmation (with a template choice) before replacing an existing workflow", async () => {
    const api = mockApi(
      routes(existingWorkflow, ({ method, path }) =>
        method === "POST" && path === BASE ? { status: 201, body: createdWorkflow } : undefined,
      ),
    );
    renderPage();
    await waitForCanvas();

    fireEvent.click(screen.getByRole("button", { name: "Tạo một workflow mới" }));
    const dialog = screen.getByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: /hủy/i }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(api.to("POST", BASE)).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "Tạo một workflow mới" }));
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Tạo và thay thế" }),
    );
    await waitFor(() => expect(api.to("POST", BASE)).toHaveLength(1));
    expect(api.to("POST", BASE)[0]?.body).toMatchObject({ template: "production_v1" });
  });

  it("shows a failed replace inside the confirmation instead of behind its overlay", async () => {
    mockApi(
      routes(existingWorkflow, ({ method, path }) =>
        method === "POST" && path === BASE
          ? { status: 422, body: { detail: "Name is too long." } }
          : undefined,
      ),
    );
    renderPage();
    await waitForCanvas();

    fireEvent.click(screen.getByRole("button", { name: "Tạo một workflow mới" }));
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Tạo và thay thế" }),
    );

    const alert = await within(screen.getByRole("alertdialog")).findByRole("alert");
    expect(alert).toHaveTextContent("Không thể tạo workflow: Name is too long.");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  it("uses short run mode labels and explains the selected mode in helper text", async () => {
    mockApi(existingWorkflow);
    renderPage();
    await waitForCanvas();

    const select = screen.getByLabelText("Chế độ chạy");
    expect(
      within(select)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual([
      "Chạy thử (chỉ lập kế hoạch)",
      "Từ nút đã chọn",
      "Nút đã chọn + phía sau",
      "Toàn bộ DAG",
    ]);
    expect(select).toHaveAccessibleDescription(/Chỉ lập kế hoạch/);
    fireEvent.change(select, { target: { value: "full" } });
    expect(select).toHaveAccessibleDescription(/có thể tốn quota/);
  });
});

describe("WorkflowCanvasPage: quota confirmation", () => {
  it("runs a dry run with one click and no preflight", async () => {
    const dry = runDetail({
      run_id: "run-dry",
      run_mode: "dry_run",
      status: "succeeded",
      execution_mode: "planning_only",
      node_executions: [],
    });
    let started = false;
    const api = mockApi(
      routes(
        existingWorkflow,
        ({ method, path }) => {
          if (method === "POST" && path === RUNS) {
            started = true;
            return {
              status: 201,
              body: {
                run_id: "run-dry",
                run_mode: "dry_run",
                status: "succeeded",
                execution_mode: "planning_only",
                execution_plan_order: dry.execution_plan_order,
                cache_keys: {},
              },
            };
          }
          return undefined;
        },
        (call) => (started ? withRun(() => dry)(call) : undefined),
      ),
    );
    renderPage();
    await waitForCanvas();

    fireEvent.click(runButton());
    await waitFor(() =>
      expect(api.to("POST", RUNS).map((call) => call.body)).toEqual([
        { run_mode: "dry_run", force_rerun: false, start_node_id: null },
      ]),
    );
    expect(api.to("POST", `${RUNS}/preflight`)).toHaveLength(0);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    const detail = await screen.findByTestId("workflow-run-detail");
    expect(detail).toHaveTextContent("Chỉ lập kế hoạch: không nút nào được thực thi.");
  });

  it("preflights a full run, lists every spending node and runs with the confirmation token", async () => {
    let started = false;
    const api = mockApi(
      routes(
        existingWorkflow,
        ({ method, path }) => {
          if (method === "POST" && path === `${RUNS}/preflight`) {
            return { status: 200, body: preflight() };
          }
          if (method === "POST" && path === RUNS) {
            started = true;
            return {
              status: 201,
              body: {
                run_id: "run-1",
                status: "waiting_approval",
                execution_mode: "real",
                execution_plan_order: [],
                node_executions: [],
              },
            };
          }
          return undefined;
        },
        (call) => (started ? withRun(() => runDetail())(call) : undefined),
      ),
    );
    renderPage();
    await waitForCanvas();

    fireEvent.change(screen.getByLabelText("Chế độ chạy"), { target: { value: "full" } });
    const trigger = runButton();
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = await screen.findByRole("alertdialog");
    expect(api.to("POST", `${RUNS}/preflight`).map((call) => call.body)).toEqual([
      { run_mode: "full", force_rerun: false, start_node_id: null },
    ]);
    expect(api.to("POST", RUNS)).toHaveLength(0);
    expect(dialog).toHaveTextContent("Xác nhận chạy workflow (full)");
    expect(dialog).toHaveTextContent("Lần chạy này có thể tốn quota của nhà cung cấp.");
    const live = within(screen.getByTestId("quota-node-n_video"));
    expect(live.getByText("muse2api")).toBeInTheDocument();
    expect(live.getByText("thật, có thể tốn quota")).toBeInTheDocument();
    expect(live.getByText("Muse gateway")).toBeInTheDocument();
    expect(live.getByText("veo-3")).toBeInTheDocument();
    expect(live.getByText("mọi cảnh")).toBeInTheDocument();
    expect(screen.getByTestId("quota-node-n_video")).toHaveTextContent("tối đa 12 shot.");
    const mock = within(screen.getByTestId("quota-node-n_video_mock"));
    expect(mock.getByText("mock, không tốn phí nhà cung cấp")).toBeInTheDocument();
    expect(mock.getByText("scene-2")).toBeInTheDocument();
    expect(dialog).toHaveTextContent("Mỗi lần chạy sinh tối đa 50 shot");

    // A double click on confirm starts a single run.
    fireEvent.click(within(dialog).getByRole("button", { name: "Xác nhận và chạy" }));
    fireEvent.click(within(dialog).getByRole("button", { name: /Xác nhận và chạy|Đang bắt đầu/ }));
    await waitFor(() =>
      expect(api.to("POST", RUNS).map((call) => call.body)).toEqual([
        {
          run_mode: "full",
          force_rerun: false,
          start_node_id: null,
          quota_confirmation: "token-1",
        },
      ]),
    );
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    // Focus returns to the run button that opened the confirmation.
    await waitFor(() => expect(trigger).toHaveFocus());

    const history = within(screen.getByRole("region", { name: "Lịch sử chạy" }));
    const row = await history.findByTestId("workflow-run-run-1");
    expect(row).toHaveTextContent("Chờ duyệt");
    expect(row).toHaveAttribute("aria-pressed", "true");
    await waitFor(() =>
      expect(screen.getByTestId("workflow-node-n_approval")).toHaveAttribute(
        "data-state",
        "waiting_approval",
      ),
    );
    expect(nodeList().getByRole("button", { name: /n_render/ })).toHaveTextContent("Bị chặn");
  });

  it("canceling the quota dialog starts nothing", async () => {
    const api = mockApi(
      routes(existingWorkflow, ({ method, path }) =>
        method === "POST" && path === `${RUNS}/preflight`
          ? { status: 200, body: preflight() }
          : undefined,
      ),
    );
    renderPage();
    await waitForCanvas();
    fireEvent.change(screen.getByLabelText("Chế độ chạy"), { target: { value: "full" } });
    fireEvent.click(runButton());

    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Hủy" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(api.to("POST", RUNS)).toHaveLength(0);
    expect(runButton()).toBeEnabled();
  });

  it("on 409 quota_confirmation_stale preflights again and asks again with the new token", async () => {
    let preflights = 0;
    let runs = 0;
    const api = mockApi(
      routes(existingWorkflow, ({ method, path }) => {
        if (method === "POST" && path === `${RUNS}/preflight`) {
          preflights += 1;
          return {
            status: 200,
            body: preflight({
              quota_confirmation: `token-${preflights}`,
              spending_nodes: [{ ...preflight().spending_nodes[0]!, shot_count: 10 + preflights }],
            }),
          };
        }
        if (method === "POST" && path === RUNS) {
          runs += 1;
          return runs === 1
            ? {
                status: 409,
                body: {
                  detail: "The workflow changed since the preflight.",
                  category: "quota_confirmation_stale",
                  retryable: true,
                },
              }
            : {
                status: 201,
                body: {
                  run_id: "run-2",
                  status: "running",
                  execution_mode: "real",
                  execution_plan_order: [],
                  node_executions: [],
                },
              };
        }
        return undefined;
      }),
    );
    renderPage();
    await waitForCanvas();
    fireEvent.change(screen.getByLabelText("Chế độ chạy"), { target: { value: "full" } });
    fireEvent.click(runButton());

    let dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("tối đa 11 shot.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Xác nhận và chạy" }));

    await waitFor(() => expect(api.to("POST", `${RUNS}/preflight`)).toHaveLength(2));
    dialog = await screen.findByRole("alertdialog");
    await waitFor(() => expect(dialog).toHaveTextContent("tối đa 12 shot."));
    expect(within(dialog).getByRole("status")).toHaveTextContent(
      "Workflow hoặc các shot được nhắm tới đã thay đổi",
    );
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("button", { name: "Xác nhận và chạy" }));
    await waitFor(() => expect(api.to("POST", RUNS)).toHaveLength(2));
    expect(
      api
        .to("POST", RUNS)
        .map((call) => (call.body as { quota_confirmation: string }).quota_confirmation),
    ).toEqual(["token-1", "token-2"]);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  });

  it("disables running while a preflight is pending so a double click starts one check", async () => {
    let release: (value: Response) => void = () => {};
    const pending = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const api = mockApi(existingWorkflow);
    const baseFetch = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input), "http://localhost");
        if (url.pathname === `${RUNS}/preflight`) {
          api.calls.push({
            method: "POST",
            path: url.pathname,
            search: url.searchParams,
            body: JSON.parse(String(init?.body)),
          });
          return pending;
        }
        return baseFetch(input, init);
      }),
    );
    renderPage();
    await waitForCanvas();
    fireEvent.change(screen.getByLabelText("Chế độ chạy"), { target: { value: "full" } });
    fireEvent.click(runButton());
    fireEvent.click(runButton());

    await waitFor(() => expect(runButton()).toBeDisabled());
    expect(runButton()).toHaveTextContent("Đang kiểm tra mức chi tiêu...");
    expect(inspector().getByRole("button", { name: "Chạy từ nút này" })).toBeDisabled();
    expect(api.to("POST", `${RUNS}/preflight`)).toHaveLength(1);
    await act(async () => release(jsonResponse(200, preflight())));
    await screen.findByRole("alertdialog");
  });

  it("shows a refused preflight (invalid spending config) as an error without a dialog", async () => {
    const api = mockApi(
      routes(existingWorkflow, ({ method, path }) =>
        method === "POST" && path === `${RUNS}/preflight`
          ? {
              status: 422,
              body: {
                detail: "Node 'n_video' (VideoGenerate) has an invalid config: connection_id.",
                category: "invalid_node_config",
                retryable: false,
              },
            }
          : undefined,
      ),
    );
    renderPage();
    await waitForCanvas();
    fireEvent.change(screen.getByLabelText("Chế độ chạy"), { target: { value: "full" } });
    fireEvent.click(runButton());

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "has an invalid config: connection_id.",
    );
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(api.to("POST", RUNS)).toHaveLength(0);
  });

  it("preflights from the selected node with run_mode from_here and its start_node_id", async () => {
    const api = mockApi(
      routes(existingWorkflow, ({ method, path }) =>
        method === "POST" && path === `${RUNS}/preflight`
          ? {
              status: 200,
              body: preflight({
                run_mode: "from_here",
                start_node_id: "n_approval",
                spending_nodes: [],
                spends_quota: false,
              }),
            }
          : undefined,
      ),
    );
    renderPage();
    await waitForCanvas();

    fireEvent.click(nodeList().getByRole("button", { name: /n_approval/ }));
    fireEvent.click(inspector().getByRole("button", { name: "Chạy từ nút này" }));

    const dialog = await screen.findByRole("alertdialog");
    expect(api.to("POST", `${RUNS}/preflight`).map((call) => call.body)).toEqual([
      { run_mode: "from_here", force_rerun: false, start_node_id: "n_approval" },
    ]);
    expect(dialog).toHaveTextContent("Không nút nào trong kế hoạch này sinh media hay tốn quota.");
  });
});

describe("WorkflowCanvasPage: run history, gates and cancel", () => {
  it("shows the newest run's node executions on load and approves a gate after confirmation", async () => {
    let detail = runDetail();
    const approvePath = `${RUNS}/run-1/nodes/n_approval/approve`;
    const api = mockApi(
      routes(
        existingWorkflow,
        withRun(() => detail),
        ({ method, path }) => {
          if (method === "POST" && path === approvePath) {
            detail = runDetail({
              status: "succeeded",
              node_executions: [
                execution("n_script_in", "succeeded"),
                execution("n_approval", "succeeded"),
                execution("n_render", "succeeded"),
              ],
            });
            return {
              status: 200,
              body: {
                run_id: "run-1",
                status: "succeeded",
                execution_mode: "real",
                node_executions: [],
              },
            };
          }
          return undefined;
        },
      ),
    );
    renderPage();

    const review = await screen.findByRole("button", { name: "Xem xét cổng n_approval" });
    expect(screen.getByTestId("workflow-node-n_approval")).toHaveAttribute(
      "data-state",
      "waiting_approval",
    );
    fireEvent.click(review);
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: /hủy/i }));
    expect(api.to("POST", approvePath)).toHaveLength(0);

    fireEvent.click(inspector().getByRole("button", { name: "Duyệt cổng" }));
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Duyệt & tiếp tục" }),
    );
    await waitFor(() => expect(api.to("POST", approvePath)).toHaveLength(1));
    const summaryRegion = within(screen.getByRole("region", { name: "Tóm tắt lần chạy" }));
    await waitFor(() => expect(summaryRegion.getByText("Thành công")).toBeInTheDocument());
    expect(screen.getByTestId("workflow-node-n_render")).toHaveAttribute("data-state", "succeeded");
  });

  it("restores the run chosen in the URL instead of the newest one", async () => {
    const older = runDetail({
      run_id: "run-old",
      status: "failed",
      created_at: "2026-10-25T10:00:00Z",
      node_executions: [
        execution("n_script_in", "failed", {
          logs: ["Script missing"],
          error_category: "no_script",
        }),
        execution("n_approval", "blocked"),
        execution("n_render", "blocked"),
      ],
    });
    const newer = runDetail({ run_id: "run-new" });
    const onSelectedRunChange = vi.fn();
    mockApi(
      routes(existingWorkflow, ({ method, path }) => {
        if (method !== "GET") return undefined;
        if (path === RUNS) return { status: 200, body: [summary(newer), summary(older)] };
        if (path === `${RUNS}/run-old`) return { status: 200, body: older };
        if (path === `${RUNS}/run-new`) return { status: 200, body: newer };
        return undefined;
      }),
    );
    renderPage({ selectedRunId: "run-old", onSelectedRunChange });

    const alert = await screen.findByText("Lần chạy thất bại");
    expect(alert.closest("[role=alert]")).toHaveTextContent(
      "n_script_in [no_script]: Script missing",
    );
    expect(screen.getByTestId("workflow-node-n_script_in")).toHaveAttribute("data-state", "failed");
    const history = within(screen.getByRole("region", { name: "Lịch sử chạy" }));
    expect(
      history.getAllByRole("button", { pressed: false }).map((row) => row.dataset.testid),
    ).toContain("workflow-run-run-new");
    fireEvent.click(history.getByTestId("workflow-run-run-new"));
    expect(onSelectedRunChange).toHaveBeenCalledWith("run-new");
  });

  it("shows the server conflict when approving a gate that is no longer waiting", async () => {
    const approvePath = `${RUNS}/run-1/nodes/n_approval/approve`;
    mockApi(
      routes(
        existingWorkflow,
        withRun(() => runDetail()),
        ({ method, path }) =>
          method === "POST" && path === approvePath
            ? { status: 409, body: { detail: "Node is not waiting_approval." } }
            : undefined,
      ),
    );
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Xem xét cổng n_approval" }));
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Duyệt & tiếp tục" }),
    );

    expect(
      await screen.findByText(/Không thể duyệt cổng thủ công: Node is not waiting_approval\./),
    ).toBeInTheDocument();
  });

  it("polls a running run with backoff and stops once nothing is running", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let listCalls = 0;
    const running = runDetail({
      status: "running",
      node_executions: [execution("n_script_in", "running")],
    });
    const done = runDetail({
      status: "succeeded",
      node_executions: [execution("n_script_in", "succeeded")],
    });
    const current = () => (listCalls >= 3 ? done : running);
    mockApi(
      routes(existingWorkflow, ({ method, path }) => {
        if (method !== "GET") return undefined;
        if (path === RUNS) {
          listCalls += 1;
          return { status: 200, body: [summary(current())] };
        }
        if (path === `${RUNS}/run-1`) return { status: 200, body: current() };
        return undefined;
      }),
    );
    renderPage();
    await screen.findByTestId("workflow-run-run-1");
    expect(listCalls).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_100);
    });
    expect(listCalls).toBe(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_100);
    });
    expect(listCalls).toBe(3);
    await waitFor(() =>
      expect(screen.getByTestId("workflow-run-run-1")).toHaveAttribute("data-status", "succeeded"),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(listCalls).toBe(3);
  });

  it("stops auto-refresh after 30 minutes with a notice, and Refresh resumes it", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let listCalls = 0;
    const running = runDetail({ status: "running" });
    mockApi(
      routes(existingWorkflow, ({ method, path }) => {
        if (method !== "GET") return undefined;
        if (path === RUNS) {
          listCalls += 1;
          return { status: 200, body: [summary(running)] };
        }
        if (path === `${RUNS}/run-1`) return { status: 200, body: running };
        return undefined;
      }),
    );
    renderPage();
    await screen.findByTestId("workflow-run-run-1");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(31 * 60_000);
    });
    const history = within(screen.getByRole("region", { name: "Lịch sử chạy" }));
    expect(history.getByRole("status")).toHaveTextContent("Đã dừng tự động làm mới sau 30 phút.");
    const stoppedAt = listCalls;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
    });
    expect(listCalls).toBe(stoppedAt);

    fireEvent.click(history.getByRole("button", { name: "Làm mới" }));
    await waitFor(() => expect(listCalls).toBe(stoppedAt + 1));
    await waitFor(() => expect(history.queryByRole("status")).not.toBeInTheDocument());
  });

  it("cancels a running run, optionally with the generation tasks it started", async () => {
    let detail = runDetail({
      status: "running",
      node_executions: [execution("n_script_in", "running")],
    });
    const cancelPath = `${RUNS}/run-1/cancel`;
    const api = mockApi(
      routes(
        existingWorkflow,
        withRun(() => detail),
        ({ method, path }) => {
          if (method === "POST" && path === cancelPath) {
            detail = runDetail({
              status: "canceled",
              error_message: "Workflow run was canceled by the operator.",
              node_executions: [],
            });
            return {
              status: 200,
              body: {
                ...detail,
                canceled_work_ids: ["tsk-1", "tsk-2"],
                already_finished_work_ids: [],
              },
            };
          }
          return undefined;
        },
      ),
    );
    renderPage();
    const detailRegion = await screen.findByTestId("workflow-run-detail");
    fireEvent.click(within(detailRegion).getByRole("button", { name: "Hủy lần chạy" }));

    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent("Hủy lần chạy run-1?");
    fireEvent.click(
      within(dialog).getByRole("checkbox", {
        name: "Hủy luôn các task sinh video và bản xuất mà lần chạy này đã tạo",
      }),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Hủy lần chạy" }));

    await waitFor(() => expect(api.to("POST", cancelPath)).toHaveLength(1));
    expect(api.to("POST", cancelPath)[0]?.search.get("cancel_tasks")).toBe("true");
    expect(
      await within(screen.getByTestId("workflow-run-detail")).findByText(
        "Đã hủy lần chạy cùng 2 task hoặc bản xuất.",
      ),
    ).toBeInTheDocument();
  });

  it("treats 409 workflow_run_already_finished on cancel as a neutral notice", async () => {
    const cancelPath = `${RUNS}/run-1/cancel`;
    const api = mockApi(
      routes(
        existingWorkflow,
        withRun(() => runDetail({ status: "running" })),
        ({ method, path }) =>
          method === "POST" && path === cancelPath
            ? {
                status: 409,
                body: {
                  detail: "Workflow run already finished (status: succeeded).",
                  category: "workflow_run_already_finished",
                  retryable: false,
                },
              }
            : undefined,
      ),
    );
    renderPage();
    const detailRegion = await screen.findByTestId("workflow-run-detail");
    fireEvent.click(within(detailRegion).getByRole("button", { name: "Hủy lần chạy" }));
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Hủy lần chạy" }),
    );

    await waitFor(() => expect(api.to("POST", cancelPath)).toHaveLength(1));
    expect(api.to("POST", cancelPath)[0]?.search.get("cancel_tasks")).toBe("false");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(within(screen.getByTestId("workflow-run-detail")).getByRole("status")).toHaveTextContent(
      "Lần chạy đã kết thúc trước đó; không có gì bị hủy.",
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("links generation and export outputs to the Queue Monitor, the shot and Deliver", async () => {
    const productionWorkflow: WorkflowCreateResponse = {
      ...createdWorkflow,
      execution_order: ["n_video", "n_export"],
      nodes: [
        { node_id: "n_video", node_type: "VideoGenerate", config: { connection_id: "conn-live" } },
        { node_id: "n_export", node_type: "VideoExport" },
      ],
      edges: [],
      ui_layout: {},
    };
    const detail = runDetail({
      status: "running",
      execution_plan_order: ["n_video", "n_export"],
      node_executions: [
        {
          ...execution("n_video", "succeeded"),
          node_type: "VideoGenerate",
          output_refs: { task_ids: ["tsk-1", "tsk-2"], blocked_shot_ids: ["shot-7"] },
        },
        {
          ...execution("n_export", "running"),
          node_type: "VideoExport",
          output_refs: { export_id: "exp-1", status: "running" },
        },
      ],
    });
    const onNavigate = vi.fn();
    mockApi(
      routes(
        ({ method, path }) =>
          method === "GET" && path === BASE ? { status: 200, body: productionWorkflow } : undefined,
        withRun(() => detail),
      ),
    );
    renderPage({ onNavigate });

    await screen.findByTestId("node-output-links-n_video");
    const links = within(screen.getByTestId("node-output-links-n_video"));
    expect(links.getByText("2 task sinh video")).toBeInTheDocument();
    fireEvent.click(links.getByRole("button", { name: "Mở Hàng đợi" }));
    fireEvent.click(links.getByRole("button", { name: "Mở shot shot-7" }));

    fireEvent.click(nodeList().getByRole("button", { name: /n_export/ }));
    const exportLinks = within(await screen.findByTestId("node-output-links-n_export"));
    expect(exportLinks.getByText("Bản xuất exp-1")).toBeInTheDocument();
    fireEvent.click(exportLinks.getByRole("button", { name: "Mở Xuất" }));

    expect(onNavigate.mock.calls.map(([target]) => target)).toEqual([
      { module: "queue-monitor" },
      { module: "shot-board", shotId: "shot-7" },
      { module: "deliver" },
    ]);
  });
});

describe("WorkflowCanvasPage: graph editing", () => {
  it("adds, connects, configures and disconnects nodes, then saves the exact graph with PUT", async () => {
    const graphPath = `${BASE}/wf-1/graph`;
    const onDirtyChange = vi.fn();
    const api = mockApi(
      routes(existingWorkflow, ({ method, path }) =>
        method === "PUT" && path === graphPath
          ? {
              status: 200,
              body: {
                id: "wf-1",
                current_version: 2,
                execution_order: ["n_script_in", "n_approval", "n_render", "n_image_generate"],
                cache_keys: {},
              },
            }
          : undefined,
      ),
    );
    renderPage({ onDirtyChange });
    await waitForCanvas();
    const palette = within(screen.getByRole("region", { name: "Bảng nút" }));
    fireEvent.click(await palette.findByRole("button", { name: "Thêm ImageGenerate" }));

    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));
    expect(screen.getByTestId("workflow-save-bar")).toHaveTextContent(
      "Đồ thị có thay đổi chưa lưu",
    );
    expect(
      screen.getByText(
        "Hãy lưu hoặc bỏ các thay đổi đồ thị trước: lần chạy luôn dùng phiên bản đã lưu.",
      ),
    ).toBeInTheDocument();
    expect(runButton()).toBeDisabled();
    // The new simulated node is labelled as such on the canvas; nothing else is.
    expect(screen.getByTestId("workflow-node-executor-n_image_generate")).toHaveTextContent(
      "Mô phỏng",
    );

    // Connect n_approval.out (Prompt) -> n_image_generate.prompt (Prompt) from the inspector.
    fireEvent.click(nodeList().getByRole("button", { name: /n_approval/ }));
    const target = inspector().getByRole("combobox", { name: "Cổng vào đích" });
    expect(
      within(target)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Chọn cổng vào", "n_image_generate.prompt"]);
    fireEvent.change(target, { target: { value: "n_image_generate:prompt" } });
    fireEvent.click(inspector().getByRole("button", { name: "Nối" }));
    expect(
      inspector().getByText(/n_approval\.out → n_image_generate\.\s*prompt/),
    ).toBeInTheDocument();

    // Turn off enforce_linter on the PromptTemplate node.
    fireEvent.click(nodeList().getByRole("button", { name: /n_render/ }));
    fireEvent.click(inspector().getByRole("checkbox", { name: "Thất bại khi linter có lỗi chặn" }));
    fireEvent.click(inspector().getByRole("button", { name: "Áp dụng vào bản nháp" }));
    expect(
      await inspector().findByText("Đã áp dụng vào bản nháp. Lưu đồ thị để giữ lại."),
    ).toBeInTheDocument();

    // Remove the e2 edge with a confirmation.
    fireEvent.click(inspector().getByRole("button", { name: "Gỡ kết nối e2" }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent("n_approval.out → n_render.shots");
    fireEvent.click(within(dialog).getByRole("button", { name: "Gỡ kết nối" }));

    fireEvent.click(screen.getByRole("button", { name: "Lưu đồ thị" }));
    await waitFor(() => expect(api.to("PUT", graphPath)).toHaveLength(1));
    const body = api.to("PUT", graphPath)[0]?.body as {
      nodes: unknown[];
      edges: unknown[];
      ui_layout: Record<string, unknown>;
    };
    expect(body.nodes).toEqual([
      { node_id: "n_script_in", node_type: "ScriptInput", config: {}, inputs: {}, outputs: {} },
      { node_id: "n_approval", node_type: "ManualApproval", config: {}, inputs: {}, outputs: {} },
      {
        node_id: "n_render",
        node_type: "PromptTemplate",
        config: { enforce_linter: false },
        inputs: {},
        outputs: {},
      },
      {
        node_id: "n_image_generate",
        node_type: "ImageGenerate",
        config: {},
        inputs: { prompt: "Prompt" },
        outputs: { image: "ImageAsset" },
      },
    ]);
    expect(body.edges).toEqual([
      {
        edge_id: "e1",
        source_node_id: "n_script_in",
        source_port: "script",
        target_node_id: "n_approval",
        target_port: "in",
      },
      {
        edge_id: "e3",
        source_node_id: "n_approval",
        source_port: "out",
        target_node_id: "n_image_generate",
        target_port: "prompt",
      },
    ]);
    expect(Object.keys(body.ui_layout).sort()).toEqual([
      "n_approval",
      "n_image_generate",
      "n_render",
      "n_script_in",
    ]);
    expect(await screen.findByText("Đã lưu đồ thị thành phiên bản v2.")).toBeInTheDocument();
    expect(screen.getByText("v2")).toBeInTheDocument();
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    expect(runButton()).toBeEnabled();
  });

  it("shows a 422 from the graph save inline and keeps the draft", async () => {
    const graphPath = `${BASE}/wf-1/graph`;
    mockApi(
      routes(existingWorkflow, ({ method, path }) =>
        method === "PUT" && path === graphPath
          ? {
              status: 422,
              body: {
                detail: "Phát hiện chu trình (cycle) trong Workflow Graph!",
                category: "validation",
              },
            }
          : undefined,
      ),
    );
    renderPage();
    await waitForCanvas();
    fireEvent.click(
      await within(screen.getByRole("region", { name: "Bảng nút" })).findByRole("button", {
        name: "Thêm ImageGenerate",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Lưu đồ thị" }));

    const bar = within(screen.getByTestId("workflow-save-bar"));
    expect(await bar.findByRole("alert")).toHaveTextContent(
      "Không thể lưu đồ thị workflow: Phát hiện chu trình (cycle) trong Workflow Graph!",
    );
    expect(bar.getByText("Đồ thị có thay đổi chưa lưu")).toBeInTheDocument();
  });

  it("deletes a node and its connections only after confirmation", async () => {
    const graphPath = `${BASE}/wf-1/graph`;
    const api = mockApi(
      routes(existingWorkflow, ({ method, path }) =>
        method === "PUT" && path === graphPath
          ? {
              status: 200,
              body: {
                id: "wf-1",
                current_version: 2,
                execution_order: ["n_script_in", "n_render"],
                cache_keys: {},
              },
            }
          : undefined,
      ),
    );
    renderPage();
    await waitForCanvas();
    fireEvent.click(nodeList().getByRole("button", { name: /n_approval/ }));
    fireEvent.click(inspector().getByRole("button", { name: "Xóa nút" }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent("Nút và 2 kết nối của nó sẽ bị gỡ khỏi bản nháp");
    fireEvent.click(within(dialog).getByRole("button", { name: /hủy/i }));
    expect(document.querySelectorAll(".react-flow__node")).toHaveLength(3);

    fireEvent.click(inspector().getByRole("button", { name: "Xóa nút" }));
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Xóa nút" }),
    );
    await waitFor(() => expect(document.querySelectorAll(".react-flow__node")).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Lưu đồ thị" }));
    await waitFor(() => expect(api.to("PUT", graphPath)).toHaveLength(1));
    const body = api.to("PUT", graphPath)[0]?.body as {
      nodes: { node_id: string }[];
      edges: unknown[];
    };
    expect(body.nodes.map((node) => node.node_id)).toEqual(["n_script_in", "n_render"]);
    expect(body.edges).toEqual([]);
  });

  it("validates the VideoGenerate form and offers the existing connections with a mock label", async () => {
    const graphPath = `${BASE}/wf-1/graph`;
    const videoWorkflow: WorkflowCreateResponse = {
      ...createdWorkflow,
      execution_order: ["n_video"],
      nodes: [{ node_id: "n_video", node_type: "VideoGenerate", config: {} }],
      edges: [],
      ui_layout: {},
    };
    const api = mockApi(
      routes(
        ({ method, path }) =>
          method === "GET" && path === BASE ? { status: 200, body: videoWorkflow } : undefined,
        ({ method, path }) =>
          method === "PUT" && path === graphPath
            ? {
                status: 200,
                body: {
                  id: "wf-1",
                  current_version: 2,
                  execution_order: ["n_video"],
                  cache_keys: {},
                },
              }
            : undefined,
      ),
    );
    renderPage();
    await waitForCanvas();

    const connection = await inspector().findByRole("combobox", { name: /Kết nối/ });
    await waitFor(() =>
      expect(
        within(connection)
          .getAllByRole("option")
          .map((o) => o.textContent),
      ).toEqual([
        "Chọn kết nối",
        "Muse gateway (muse2api)",
        "Local mock (mock, không tốn phí nhà cung cấp)",
      ]),
    );
    fireEvent.click(inspector().getByRole("button", { name: "Áp dụng vào bản nháp" }));
    expect(await inspector().findByText("Bắt buộc.")).toBeInTheDocument();
    expect(connection).toHaveAttribute("aria-invalid", "true");

    fireEvent.change(connection, { target: { value: "conn-mock" } });
    fireEvent.change(inspector().getByRole("textbox", { name: /Model ID/ }), {
      target: { value: "mock-video" },
    });
    fireEvent.change(inspector().getByRole("textbox", { name: /Scene ID/ }), {
      target: { value: "scene-1" },
    });
    fireEvent.click(inspector().getByRole("button", { name: "Áp dụng vào bản nháp" }));
    await inspector().findByText("Đã áp dụng vào bản nháp. Lưu đồ thị để giữ lại.");
    fireEvent.click(screen.getByRole("button", { name: "Lưu đồ thị" }));

    await waitFor(() => expect(api.to("PUT", graphPath)).toHaveLength(1));
    expect(
      (api.to("PUT", graphPath)[0]?.body as { nodes: { config: unknown }[] }).nodes[0]?.config,
    ).toEqual({
      connection_id: "conn-mock",
      model_id: "mock-video",
      only_changed: true,
      scene_id: "scene-1",
    });
  });

  it("discards the draft only after confirmation", async () => {
    mockApi(existingWorkflow);
    renderPage();
    await waitForCanvas();
    fireEvent.click(
      await within(screen.getByRole("region", { name: "Bảng nút" })).findByRole("button", {
        name: "Thêm ImageGenerate",
      }),
    );
    expect(document.querySelectorAll(".react-flow__node")).toHaveLength(4);
    fireEvent.click(screen.getByRole("button", { name: "Bỏ thay đổi" }));
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Bỏ thay đổi" }),
    );
    await waitFor(() => expect(document.querySelectorAll(".react-flow__node")).toHaveLength(3));
    expect(screen.queryByTestId("workflow-save-bar")).not.toBeInTheDocument();
  });

  it("keeps saving node positions with a PATCH (layout only)", async () => {
    const layoutPath = `${BASE}/wf-1/layout`;
    const api = mockApi(
      routes(existingWorkflow, ({ method, path }) =>
        method === "PATCH" && path === layoutPath
          ? { status: 200, body: { workflow_id: "wf-1", version_number: 1, ui_layout_saved: true } }
          : undefined,
      ),
    );
    renderPage();
    await waitForCanvas();
    fireEvent.click(screen.getByRole("button", { name: "Lưu bố cục canvas" }));

    await waitFor(() =>
      expect(api.to("PATCH", layoutPath).map((call) => call.body)).toEqual([
        {
          ui_layout: {
            n_script_in: { x: 0, y: 120 },
            n_approval: { x: 240, y: 320 },
            // Missing from ui_layout: falls back to the grid slot for index 2.
            n_render: { x: 560, y: 0 },
          },
        },
      ]),
    );
    expect(
      await screen.findByText("Đã lưu bố cục canvas (v1); khóa cache Merkle không thay đổi."),
    ).toBeInTheDocument();
  });

  it("replaces the backend default single-row layout with a wrapped grid in execution order", async () => {
    const layoutPath = `${BASE}/wf-1/layout`;
    const singleRow: WorkflowCreateResponse = {
      ...createdWorkflow,
      // Backend M3 template default: {x: idx * 240, y: 120} for every node.
      ui_layout: {
        n_script_in: { x: 0, y: 120 },
        n_approval: { x: 240, y: 120 },
        n_render: { x: 480, y: 120 },
      },
    };
    const api = mockApi(({ method, path }) => {
      if (method === "GET" && path === BASE) return { status: 200, body: singleRow };
      if (method === "PATCH" && path === layoutPath) {
        return {
          status: 200,
          body: { workflow_id: "wf-1", version_number: 2, ui_layout_saved: true },
        };
      }
      return undefined;
    });
    renderPage();
    await waitForCanvas();
    fireEvent.click(screen.getByRole("button", { name: "Lưu bố cục canvas" }));

    await waitFor(() =>
      expect(api.to("PATCH", layoutPath).map((call) => call.body)).toEqual([
        {
          ui_layout: {
            n_script_in: { x: 0, y: 0 },
            n_approval: { x: 280, y: 0 },
            n_render: { x: 560, y: 0 },
          },
        },
      ]),
    );
  });
});
