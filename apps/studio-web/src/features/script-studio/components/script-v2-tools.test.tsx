import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
}));

import { NormalizeDialog } from "@/features/script-studio/components/normalize-dialog";
import { ScriptImportPanel } from "@/features/script-studio/components/script-import-panel";
import {
  lineRange,
  mapScriptImportError,
  scriptValidationIssues,
  type ScriptIssue,
  type ScriptNormalization,
} from "@/features/script-studio/state";
import { ApiError } from "@/lib/api/client";
import { useSessionStore } from "@/lib/stores/session-store";

type Handler = (method: string, path: string, body: unknown) => { status: number; body: unknown };

function stubApi(handler: Handler) {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const path = new URL(String(input)).pathname;
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ method, path, body });
      const response = handler(method, path, body);
      return new Response(JSON.stringify(response.body), {
        status: response.status,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  return calls;
}

function wrap(node: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

const ISSUE: ScriptIssue = {
  code: "V2_BAD_VOCAB",
  level: "error",
  line: 2,
  shot: "1.1",
  message: "Shot size 'giant' is not one of: close_up.",
};

function job(overrides: Partial<ScriptNormalization>): ScriptNormalization {
  return {
    id: "nrm_1",
    state: "queued",
    connection_id: "conn_gw",
    model_id: "muse-chat",
    progress_done: 0,
    progress_total: 0,
    requests: 0,
    valid: false,
    result_content: "",
    issues: [],
    error_message: null,
    stale: false,
    created_at: "2026-10-27T00:00:00Z",
    finished_at: null,
    ...overrides,
  };
}

const CONNECTIONS = [
  { id: "conn_mock", name: "Mock", provider_type: "mock", enabled: true },
  { id: "conn_gw", name: "Gateway", provider_type: "muse2api", enabled: true },
];

beforeEach(() => {
  useSessionStore.getState().setAdminToken("test-token");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useSessionStore.getState().clearAdminToken();
});

describe("MuseFlow v2 helpers", () => {
  it("finds a line's character range", () => {
    expect(lineRange("a\nbc\nd", 2)).toEqual({ start: 2, end: 4 });
    expect(lineRange("a\nbc", 3)).toBeNull();
    expect(lineRange("a", 0)).toBeNull();
  });

  it("reads line issues of a script_validation error and maps the import error", () => {
    const error = new ApiError({
      status: 422,
      detail: { message: "SHOT 1.1, line 2: bad", issues: [ISSUE] },
      category: "script_validation",
      retryable: false,
    });
    expect(scriptValidationIssues(error)).toEqual([ISSUE]);
    const mapped = mapScriptImportError(error);
    expect(mapped.issues).toEqual([ISSUE]);
    expect(mapped.fieldErrors.raw_content).toMatch(/1/);
    expect(scriptValidationIssues(new ApiError({ status: 422, detail: "x" }))).toBeNull();
  });
});

describe("NormalizeDialog", () => {
  it("converts with a muse2api connection, polls progress and hands back the reviewed draft", async () => {
    let polls = 0;
    const calls = stubApi((method, path) => {
      if (path === "/api/v1/connections") return { status: 200, body: CONNECTIONS };
      if (method === "POST" && path.endsWith("/scripts/normalize"))
        return { status: 202, body: job({}) };
      if (path.endsWith("/scripts/normalize/nrm_1")) {
        polls += 1;
        return {
          status: 200,
          body:
            polls === 1
              ? job({ state: "running", progress_done: 1, progress_total: 2 })
              : job({
                  state: "succeeded",
                  progress_done: 2,
                  progress_total: 2,
                  requests: 3,
                  result_content: "MUSEFLOW 2\nCỡ cảnh: giant",
                  issues: [ISSUE],
                }),
        };
      }
      if (path.endsWith("/scripts/validate"))
        return {
          status: 200,
          body: {
            format: "museflow_v2",
            valid: true,
            issues: [],
            detected_characters: 0,
            detected_locations: 0,
            detected_scenes: 1,
            detected_shots: 1,
          },
        };
      return { status: 404, body: { detail: "Not mocked" } };
    });
    const onUseDraft = vi.fn();
    const user = userEvent.setup();
    wrap(
      <NormalizeDialog
        projectId="p1"
        sourceContent={"CẢNH 1: Đồng hồ\nĐồng hồ điểm chín giờ."}
        onClose={() => {}}
        onUseDraft={onUseDraft}
      />,
    );

    const dialog = await screen.findByTestId("normalize-dialog");
    const select = await within(dialog).findByRole("combobox");
    expect(
      within(select)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Gateway"]);
    await user.click(within(dialog).getByRole("button", { name: "Bắt đầu chuẩn hóa" }));

    const post = calls.find((c) => c.method === "POST" && c.path.endsWith("/scripts/normalize"));
    expect(post?.body).toEqual({
      raw_content: "CẢNH 1: Đồng hồ\nĐồng hồ điểm chín giờ.",
      connection_id: "conn_gw",
      model_id: "muse-chat",
    });
    expect(await within(dialog).findByText("Đang soạn: 1/2 lượt")).toBeInTheDocument();

    const review = await within(dialog).findByTestId("normalize-review", undefined, {
      timeout: 8000,
    });
    expect(within(review).getByText(/Bản nháp còn 1 lỗi/)).toBeInTheDocument();
    const draft = within(review).getByLabelText("Bản MuseFlow v2 (sửa được)");
    expect(draft).toHaveValue("MUSEFLOW 2\nCỡ cảnh: giant");

    await user.click(within(review).getByRole("button", { name: /Đến dòng 2/ }));
    const field = draft as HTMLTextAreaElement;
    expect([field.selectionStart, field.selectionEnd]).toEqual([11, 25]);

    await user.clear(draft);
    await user.type(draft, "MUSEFLOW 2");
    await user.click(within(review).getByRole("button", { name: "Kiểm tra lại bản nháp" }));
    expect(
      await within(review).findByText("Bản nháp hợp lệ, sẵn sàng để nhập."),
    ).toBeInTheDocument();

    await user.click(within(review).getByRole("button", { name: "Dùng bản v2" }));
    expect(onUseDraft).toHaveBeenCalledWith("MUSEFLOW 2");
  }, 15000);

  it("explains a failed conversion and offers to run it again", async () => {
    stubApi((method, path) => {
      if (path === "/api/v1/connections") return { status: 200, body: CONNECTIONS };
      if (method === "POST") return { status: 202, body: job({}) };
      return {
        status: 200,
        body: job({ state: "failed", error_message: "[auth_failed] bad key" }),
      };
    });
    const user = userEvent.setup();
    wrap(
      <NormalizeDialog
        projectId="p1"
        sourceContent="CẢNH 1: x\ny"
        onClose={() => {}}
        onUseDraft={() => {}}
      />,
    );
    await user.click(await screen.findByRole("button", { name: "Bắt đầu chuẩn hóa" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Chuẩn hóa thất bại: [auth_failed] bad key",
    );
    await user.click(screen.getByRole("button", { name: "Chuẩn hóa lại" }));
    expect(screen.getByRole("button", { name: "Bắt đầu chuẩn hóa" })).toBeInTheDocument();
  });
});

describe("ScriptImportPanel v2 tools", () => {
  function panel(importIssues?: ScriptIssue[]) {
    return wrap(
      <ScriptImportPanel
        projectId="p1"
        isImporting={false}
        fieldErrors={{}}
        formError={null}
        importIssues={importIssues}
        requiresReplaceConfirmation={false}
        result={null}
        onImport={() => {}}
        onDismissResult={() => {}}
      />,
    );
  }

  it("inserts the v2 template and checks it, jumping to an issue's line", async () => {
    stubApi((_method, path) => {
      if (path.endsWith("/scripts/v2-template"))
        return { status: 200, body: { version: 2, content: "MUSEFLOW 2\nCỡ cảnh: giant\n" } };
      if (path.endsWith("/scripts/validate"))
        return {
          status: 200,
          body: {
            format: "museflow_v2",
            valid: false,
            issues: [ISSUE],
            detected_characters: 0,
            detected_locations: 0,
            detected_scenes: 0,
            detected_shots: 0,
          },
        };
      return { status: 404, body: { detail: "Not mocked" } };
    });
    const user = userEvent.setup();
    panel();
    await user.click(screen.getByRole("button", { name: "Mẫu MuseFlow v2" }));
    const editor = screen.getByLabelText("Nội dung kịch bản") as HTMLTextAreaElement;
    await waitFor(() => expect(editor).toHaveValue("MUSEFLOW 2\nCỡ cảnh: giant\n"));

    await user.click(screen.getByRole("button", { name: "Kiểm tra" }));
    const result = await screen.findByTestId("script-check-result");
    expect(result).toHaveTextContent("Kịch bản MuseFlow v2 có 1 lỗi cần sửa trước khi nhập.");
    await user.click(within(result).getByRole("button", { name: /Đến dòng 2/ }));
    expect([editor.selectionStart, editor.selectionEnd]).toEqual([11, 25]);

    // Editing the script hides the result of the previous check.
    await user.type(editor, "x");
    expect(screen.queryByTestId("script-check-result")).not.toBeInTheDocument();
  });

  it("lists the line issues of a rejected v2 import", () => {
    stubApi(() => ({ status: 404, body: {} }));
    panel([ISSUE]);
    const list = screen.getByTestId("script-issue-list");
    expect(within(list).getByRole("button", { name: /Đến dòng 2/ })).toHaveTextContent(
      "V2_BAD_VOCAB",
    );
  });
});

describe("local outline", () => {
  it("counts MuseFlow v2 scenes and strips the v2 shot heading from the preview", () => {
    stubApi(() => ({ status: 404, body: {} }));
    wrap(
      <ScriptImportPanel
        projectId="p1"
        isImporting={false}
        fieldErrors={{}}
        formError={null}
        requiresReplaceConfirmation={false}
        result={null}
        onImport={() => {}}
        onDismissResult={() => {}}
      />,
    );
    const editor = screen.getByLabelText("Nội dung kịch bản");
    return userEvent
      .setup()
      .type(editor, "CẢNH 1 (0:00–0:04): Đồng hồ{enter}  SHOT 1.1 (4s): Mặt đồng hồ")
      .then(() => {
        const outline = screen.getByTestId("local-scene-outline");
        expect(outline).toHaveTextContent("#1");
        expect(outline).toHaveTextContent("Mặt đồng hồ");
        expect(outline).not.toHaveTextContent("SHOT 1.1");
      });
  });
});
