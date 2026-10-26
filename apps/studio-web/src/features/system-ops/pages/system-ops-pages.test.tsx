import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "@/lib/i18n";
import { ProjectDataPage } from "@/features/system-ops/pages/project-data-page";
import { SystemPage } from "@/features/system-ops/pages/system-page";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderWithQueryClient(ui: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const metricsBody = {
  projects: { total: 2 },
  connections: { total: 1, accounts_total: 2, by_health: { healthy: 1 } },
  queue: { depth: 0, generation_tasks_total: 4, generation_tasks_by_state: {} },
  assets: { total: 5, total_bytes: 204800 },
  backups: { total: 1, total_bytes: 102400 },
  exports: { total: 1, by_state: { succeeded: 1 } },
  storage: { media_root: "/tmp/media", file_count: 5, total_bytes: 204800 },
  service: {
    name: "muse-orchestrator",
    version: "0.7.0",
    environment: "test",
    started_at: 1700000000,
    uptime_seconds: 120,
  },
};

const backupBody = {
  id: "bk-1",
  project_id: "proj-1",
  filename: "proj-1-20261024.zip",
  size_bytes: 2048,
  sha256: "abcdef0123456789abcdef",
  created_at: "2026-10-24T10:00:00Z",
};

type Route = (url: string, init: RequestInit | undefined) => Response | undefined;

/** Stub fetch with default read responses; `route` may override any request first. */
function stubFetch(route: Route = () => undefined) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const overridden = route(url, init);
    if (overridden) return overridden;
    if (url.includes("/projects/proj-1/backups")) return json([backupBody]);
    if (url.includes("/metrics/summary")) return json(metricsBody);
    return json([]);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function requestsTo(fetchMock: ReturnType<typeof stubFetch>, fragment: string, method: string) {
  return fetchMock.mock.calls.filter(
    ([input, init]) => String(input).includes(fragment) && (init?.method ?? "GET") === method,
  );
}

function cleanupBody(dryRun: boolean, retentionHours: number, errors: string[] = []) {
  return {
    dry_run: dryRun,
    retention_hours: retentionHours,
    scanned_orphans: 2,
    deleted: dryRun ? 0 : 2 - errors.length,
    freed_bytes: dryRun ? 0 : 1024,
    errors,
    orphans: [
      { rel_path: "proj-1/orphan-a.png", size_bytes: 512, age_hours: 30 },
      { rel_path: "proj-2/orphan-b.png", size_bytes: 512, age_hours: 48 },
    ],
  };
}

describe("System and project data pages", () => {
  it("keeps workspace maintenance on the System page and states its workspace scope", async () => {
    const fetchMock = stubFetch();
    renderWithQueryClient(<SystemPage />);

    expect(screen.getByRole("heading", { name: "Hệ thống & bảo trì" })).toBeInTheDocument();
    expect(screen.getByText(/Công cụ dùng chung cho toàn workspace/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Xóa file mồ côi" })).toBeDisabled();
    expect(screen.getByRole("form", { name: "Phục hồi dự án từ file ZIP sao lưu" })).toBeVisible();
    expect(screen.queryByRole("region", { name: "Bản sao lưu của dự án" })).toBeNull();
    expect(await screen.findByText(/v0.7.0/i)).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Tổng quan quan sát hệ thống" })).toHaveTextContent(
      "5 file trên đĩa · 5 asset trong CSDL",
    );
    // Logs are not filtered to one project on the workspace page.
    const logCall = fetchMock.mock.calls.find(([input]) => String(input).includes("/system/logs"));
    expect(String(logCall?.[0])).not.toContain("project_id");
  });

  it("keeps project backups and assets on the project page, without workspace tools", async () => {
    const fetchMock = stubFetch();
    renderWithQueryClient(<ProjectDataPage projectId="proj-1" />);

    expect(screen.getByRole("heading", { name: "Sao lưu & asset" })).toBeInTheDocument();
    expect(await screen.findByText("proj-1-20261024.zip")).toBeVisible();
    expect(screen.getByRole("form", { name: "Tải lên asset cho dự án" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Xóa file mồ côi" })).toBeNull();
    // Deleting by global asset ID is a workspace action, not a project one.
    expect(screen.queryByRole("form", { name: "Xóa asset theo ID" })).toBeNull();
    // This page shows the project's own logs.
    const logCall = fetchMock.mock.calls.find(([input]) => String(input).includes("/system/logs"));
    expect(String(logCall?.[0])).toContain("project_id=proj-1");
    expect(screen.queryByRole("form", { name: "Phục hồi dự án từ file ZIP sao lưu" })).toBeNull();
  });

  it("requires confirming a backup delete and sends nothing on cancel", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch((url, init) =>
      init?.method === "DELETE" && url.includes("/backups/bk-1")
        ? json({ detail: "Backup locked" }, 409)
        : undefined,
    );
    renderWithQueryClient(<ProjectDataPage projectId="proj-1" />);

    await user.click(
      await screen.findByRole("button", { name: "Xóa bản sao lưu proj-1-20261024.zip" }),
    );
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent("proj-1-20261024.zip");
    await user.click(within(dialog).getByRole("button", { name: /cancel|hủy/i }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(requestsTo(fetchMock, "/backups/bk-1", "DELETE")).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: "Xóa bản sao lưu proj-1-20261024.zip" }));
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Xóa bản sao lưu" }),
    );
    expect(await screen.findByText("Không thể xóa bản sao lưu: Backup locked")).toBeVisible();
    // The failure is announced inside the modal, not behind its overlay.
    expect(within(screen.getByRole("alertdialog")).getByRole("alert")).toHaveTextContent(
      "Không thể xóa bản sao lưu: Backup locked",
    );
    expect(requestsTo(fetchMock, "/backups/bk-1", "DELETE")).toHaveLength(1);
  });

  it("rejects an out-of-range retention window", async () => {
    const user = userEvent.setup();
    stubFetch();
    renderWithQueryClient(<SystemPage />);

    const retention = screen.getByRole("spinbutton", { name: "Khoảng lưu giữ (giờ)" });
    await user.clear(retention);
    await user.type(retention, "0");
    expect(screen.getByText("Khoảng lưu giữ phải từ 1 đến 8760 giờ.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Quét file mồ côi (chỉ đọc)" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Dọn dẹp thử (dry-run)" })).toBeDisabled();

    await user.clear(retention);
    expect(screen.getByRole("button", { name: "Dọn dẹp thử (dry-run)" })).toBeDisabled();

    await user.type(retention, "48");
    expect(screen.queryByText(/Khoảng lưu giữ phải từ/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Dọn dẹp thử (dry-run)" })).toBeEnabled();
  });

  it("enables real cleanup only after a dry-run for the same retention window", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch((url, init) => {
      if (!url.includes("/maintenance/orphans/cleanup")) return undefined;
      const body = JSON.parse(String(init?.body)) as { dry_run: boolean; retention_hours: number };
      return json(
        cleanupBody(
          body.dry_run,
          body.retention_hours,
          body.dry_run ? [] : ["proj-2/orphan-b.png: permission denied"],
        ),
      );
    });
    renderWithQueryClient(<SystemPage />);

    const deleteButton = screen.getByRole("button", { name: "Xóa file mồ côi" });
    expect(deleteButton).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Dọn dẹp thử (dry-run)" }));
    const dryRun = await screen.findByTestId("dry-run-report");
    expect(dryRun).toHaveTextContent("proj-1/orphan-a.png");
    expect(dryRun).toHaveTextContent("proj-2/orphan-b.png");
    expect(deleteButton).toBeEnabled();

    const retention = screen.getByRole("spinbutton", { name: "Khoảng lưu giữ (giờ)" });
    await user.type(retention, "0");
    expect(deleteButton).toBeDisabled();
    expect(screen.queryByTestId("dry-run-report")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Dọn dẹp thử (dry-run)" }));
    await screen.findByTestId("dry-run-report");
    await user.click(deleteButton);
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent(/trên mọi dự án/i);
    await user.click(within(dialog).getByRole("button", { name: "Xóa vĩnh viễn file mồ côi" }));

    const report = await screen.findByTestId("cleanup-report");
    expect(report).toHaveAttribute("data-warning", "true");
    expect(report).toHaveAttribute("role", "alert");
    expect(report).toHaveTextContent("Dọn dẹp kết thúc với 1 lỗi: đã xóa 1/2 file");
    expect(report).toHaveTextContent("proj-2/orphan-b.png: permission denied");
    expect(report).not.toHaveTextContent("Dọn dẹp hoàn tất");

    const realCalls = requestsTo(fetchMock, "/maintenance/orphans/cleanup", "POST").filter(
      ([, init]) => (JSON.parse(String(init?.body)) as { dry_run: boolean }).dry_run === false,
    );
    expect(realCalls).toHaveLength(1);
    expect(JSON.parse(String(realCalls[0]?.[1]?.body))).toEqual({
      dry_run: false,
      retention_hours: 240,
    });
  });

  it("confirms a restore and renders its error", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch((url) =>
      url.includes("/backups/restore") ? json({ detail: "Archive is corrupt" }, 422) : undefined,
    );
    renderWithQueryClient(<SystemPage />);

    const file = new File(["zip"], "backup.zip", { type: "application/zip" });
    await user.upload(screen.getByLabelText("File ZIP sao lưu"), file);
    await user.click(screen.getByRole("button", { name: "Phục hồi ZIP" }));
    expect(requestsTo(fetchMock, "/backups/restore", "POST")).toHaveLength(0);

    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Phục hồi bản sao lưu" }),
    );
    expect(
      await screen.findByText("Không thể phục hồi bản sao lưu: Archive is corrupt"),
    ).toBeVisible();
    expect(requestsTo(fetchMock, "/backups/restore", "POST")).toHaveLength(1);
  });

  it("highlights skipped rows and neutralized tasks in the restore report", async () => {
    const user = userEvent.setup();
    stubFetch((url) =>
      url.includes("/backups/restore")
        ? json({
            project_id: "proj-9",
            project_name: "Restored",
            report: {
              tables_restored: { shots: 3 },
              rows_skipped: { takes: 1 },
              skipped_rows: [{ table: "takes", original_id: "take-1", reason: "missing shot" }],
              media_restored: 4,
              media_missing: [],
              tasks_neutralized: 2,
              exports_neutralized: 1,
              tasks_with_placeholder_connection: 1,
            },
          })
        : undefined,
    );
    renderWithQueryClient(<SystemPage />);

    await user.upload(
      screen.getByLabelText("File ZIP sao lưu"),
      new File(["zip"], "backup.zip", { type: "application/zip" }),
    );
    await user.click(screen.getByRole("button", { name: "Phục hồi ZIP" }));
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Phục hồi bản sao lưu" }),
    );

    const report = await screen.findByTestId("restore-report");
    expect(report).toHaveAttribute("data-warning", "true");
    expect(report).toHaveTextContent("Task bị vô hiệu hóa: 2");
    expect(report).toHaveTextContent("Bản xuất bị vô hiệu hóa: 1");
    expect(report).toHaveTextContent("Task dùng kết nối giữ chỗ: 1");
    expect(report).toHaveTextContent("takes: 1");
    expect(report).toHaveTextContent("takes/take-1: missing shot");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Phục hồi ZIP" })).toBeDisabled(),
    );
  });

  it("deletes assets from the System page, stating that asset IDs are global", async () => {
    const user = userEvent.setup();
    const fetchMock = stubFetch((url, init) =>
      init?.method === "DELETE" && url.includes("/assets/asset-7")
        ? new Response(null, { status: 204 })
        : undefined,
    );
    renderWithQueryClient(<SystemPage />);

    await user.type(screen.getByLabelText("ID asset cần xóa"), "asset-7");
    await user.click(screen.getByRole("checkbox", { name: "Cưỡng bức" }));
    await user.click(screen.getByRole("button", { name: /^Xóa asset$/ }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent(/xóa cưỡng bức kể cả khi asset đang được take\/shot/i);
    expect(dialog).toHaveTextContent(/bất kỳ dự án nào đang sở hữu nó/i);
    expect(requestsTo(fetchMock, "/assets/asset-7", "DELETE")).toHaveLength(0);

    await user.click(within(dialog).getByRole("button", { name: "Xóa cưỡng bức asset" }));
    expect(await screen.findByText("Đã xóa cưỡng bức asset asset-7.")).toBeVisible();
    // The submit button is disabled again (the ID was cleared), so focus lands on the ID field
    // instead of being lost with the dialog.
    await waitFor(() => expect(screen.getByLabelText("ID asset cần xóa")).toHaveFocus());
    const calls = requestsTo(fetchMock, "/assets/asset-7", "DELETE");
    expect(calls).toHaveLength(1);
    expect(String(calls[0]?.[0])).toContain("force=true");
  });

  it("shows a failed asset delete inside the confirmation, keeps it open and blocks dismissal while pending", async () => {
    const user = userEvent.setup();
    let release: (() => void) | undefined;
    const fetchMock = stubFetch();
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input, init) => {
      if (init?.method === "DELETE" && String(input).includes("/assets/asset-9")) {
        await new Promise<void>((resolve) => (release = resolve));
        return json({ detail: "Asset is in use" }, 409);
      }
      return base(input, init);
    });
    renderWithQueryClient(<SystemPage />);

    await user.type(screen.getByLabelText("ID asset cần xóa"), "asset-9");
    await user.click(screen.getByRole("button", { name: /^Xóa asset$/ }));
    const dialog = screen.getByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Xóa asset" }));

    // Mid-mutation: Escape and Cancel do nothing, so the outcome cannot be missed.
    await waitFor(() => expect(release).toBeDefined());
    await user.keyboard("{Escape}");
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: /cancel|hủy/i })).toBeDisabled();

    release?.();
    // The failure is inside the modal (not behind its overlay) and the dialog stays for a retry.
    const alert = await within(screen.getByRole("alertdialog")).findByRole("alert");
    expect(alert).toHaveTextContent("Asset is in use");
    expect(screen.getAllByRole("alert")).toHaveLength(1);

    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: /cancel|hủy/i }),
    );
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    // Cancelling returns focus to the (enabled) submit button that opened the confirmation.
    await waitFor(() => expect(screen.getByRole("button", { name: /^Xóa asset$/ })).toHaveFocus());
    // After dismissing, the same failure remains visible on the page.
    expect(screen.getByRole("alert")).toHaveTextContent("Asset is in use");
  });

  it("renders the System page in English with singular and plural counts", async () => {
    stubFetch();
    await i18n.changeLanguage("en");
    try {
      renderWithQueryClient(<SystemPage />);
      expect(screen.getByRole("heading", { name: "System & maintenance" })).toBeInTheDocument();
      const summary = await screen.findByRole("region", { name: "Observability summary" });
      expect(summary).toHaveTextContent("5 files on disk · 5 DB assets");
      expect(summary).toHaveTextContent("1 archive");
      expect(summary).not.toHaveTextContent("1 archives");
      expect(screen.getByRole("button", { name: "Delete Orphan Files" })).toBeDisabled();
    } finally {
      await i18n.changeLanguage("vi");
    }
  });

  it("shows a metrics load error instead of hiding the summary", async () => {
    stubFetch((url) =>
      url.includes("/metrics/summary") ? json({ detail: "boom" }, 500) : undefined,
    );
    renderWithQueryClient(<SystemPage />);

    expect(await screen.findByText(/Không thể tải tổng quan chỉ số\./)).toBeVisible();
  });
});
