import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountUsage } from "@/app/shell/account-usage";
import { makeConnection } from "@/features/shot-board/test-fixtures";
import { useGenerationSettingsStore } from "@/features/shot-board/generation-settings-store";
import { useSessionStore } from "@/lib/stores/session-store";

function quota(overrides: Record<string, unknown> = {}) {
  return {
    account_id: "acc_a",
    label: "pthanh",
    enabled: true,
    status: "active",
    plan: "Pro",
    weekly_used_pct: 86.4,
    resets_at: "Mon 9:00",
    extra_left: null,
    found: true,
    checked_at: 1765000000,
    error: null,
    ...overrides,
  };
}

function stubApi(
  quotaResponse: () => Response,
  connections = [makeConnection({ id: "conn_gw", provider_type: "muse2api", enabled: true })],
) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      calls.push(url.pathname + url.search);
      if (url.pathname === "/api/v1/connections") {
        return Response.json(connections);
      }
      return quotaResponse();
    }),
  );
  return calls;
}

function renderUsage(enabled = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AccountUsage projectId="p1" enabled={enabled} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  useSessionStore.setState({ adminToken: "", sessionVersion: 0 });
  useGenerationSettingsStore.setState({ byProject: {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AccountUsage", () => {
  it("shows each account's weekly usage, when it resets, and reads again on demand", async () => {
    const calls = stubApi(() => Response.json([quota()]));
    const user = userEvent.setup();
    renderUsage();

    const row = await screen.findByTestId("account-usage-acc_a");
    expect(row).toHaveTextContent("pthanh · Pro");
    expect(row).toHaveTextContent("đã dùng 86%");
    expect(row).toHaveTextContent("đặt lại Mon 9:00");
    expect(screen.getByRole("meter", { name: "Lượt tuần đã dùng của pthanh" })).toHaveAttribute(
      "aria-valuenow",
      "86",
    );

    await user.click(screen.getByRole("button", { name: "Đọc lại" }));
    await waitFor(() => expect(calls).toContain("/api/v1/connections/conn_gw/quota?refresh=true"));
  });

  it("says why an account could not be read instead of showing a number", async () => {
    stubApi(() =>
      Response.json([
        quota({
          found: false,
          weekly_used_pct: null,
          plan: null,
          error: "HTTP 502: cookies are no longer valid",
        }),
      ]),
    );
    renderUsage();

    const row = await screen.findByTestId("account-usage-acc_a");
    expect(row).toHaveTextContent("Lần đọc mới lỗi: HTTP 502: cookies are no longer valid");
    expect(screen.queryByRole("meter")).not.toBeInTheDocument();
  });

  it("shows the server's reason when the gateway refuses the connection's key", async () => {
    stubApi(() =>
      Response.json(
        { detail: "Gateway từ chối khoá của connection ở /admin", category: "gateway_admin_auth" },
        { status: 502 },
      ),
    );
    renderUsage();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Gateway từ chối khoá của connection ở /admin",
    );
  });

  it("does not ask the gateway while the drawer is closed", async () => {
    const calls = stubApi(() => Response.json([quota()]));
    renderUsage(false);
    await waitFor(() => expect(calls).toContain("/api/v1/connections"));
    expect(calls.some((path) => path.includes("/quota"))).toBe(false);
  });

  it("keeps the accounts shown when reading again fails", async () => {
    let call = 0;
    stubApi(() => {
      call += 1;
      return call === 1
        ? Response.json([quota()])
        : Response.json(
            { detail: "Gateway timed out", category: "gateway_unavailable" },
            { status: 502 },
          );
    });
    const user = userEvent.setup();
    renderUsage();

    expect(await screen.findByTestId("account-usage-acc_a")).toHaveTextContent("đã dùng 86%");
    await user.click(screen.getByRole("button", { name: "Đọc lại" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Gateway timed out");
    expect(screen.getByTestId("account-usage-acc_a")).toHaveTextContent("đã dùng 86%");
  });

  it("reads the gateway the project generates with and names it among several", async () => {
    const calls = stubApi(
      () => Response.json([quota()]),
      [
        makeConnection({
          id: "conn_a",
          name: "Gateway A",
          provider_type: "muse2api",
          enabled: true,
        }),
        makeConnection({
          id: "conn_b",
          name: "Gateway B",
          provider_type: "muse2api",
          enabled: true,
        }),
      ],
    );
    useGenerationSettingsStore.setState({
      byProject: { p1: { connectionId: "conn_b", modelId: "", taskType: "video" } },
    });
    renderUsage();

    expect(
      await screen.findByRole("heading", { name: "Lượt muse.ai · Gateway B" }),
    ).toBeInTheDocument();
    await waitFor(() => expect(calls).toContain("/api/v1/connections/conn_b/quota"));
    expect(calls.some((path) => path.startsWith("/api/v1/connections/conn_a/quota"))).toBe(false);
  });
});
