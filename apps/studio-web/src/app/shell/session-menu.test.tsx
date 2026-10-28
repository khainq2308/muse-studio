import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionMenu } from "@/app/shell/session-menu";
import { useSessionStore } from "@/lib/stores/session-store";

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function renderMenu(health: () => Promise<Response>) {
  const fetchMock = vi.fn<typeof fetch>().mockImplementation(health);
  vi.stubGlobal("fetch", fetchMock);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <SessionMenu />
    </QueryClientProvider>,
  );
  return fetchMock;
}

const tokenField = () => screen.queryByLabelText(/^(?:Studio admin token|Token quản trị Studio)$/);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useSessionStore.getState().clearAdminToken();
});

describe("SessionMenu admin token requirement", () => {
  it("hides the token form and every token prompt when the backend needs no token", async () => {
    const fetchMock = renderMenu(async () =>
      jsonResponse({
        status: "ok",
        service: "muse-orchestrator",
        milestone: "M7",
        admin_token_required: false,
      }),
    );
    const trigger = screen.getByTestId("session-menu");
    await waitFor(() => expect(trigger).not.toHaveAccessibleName(/Connect|Kết nối/));
    expect(trigger).not.toHaveTextContent(/Connect|Kết nối/);
    expect(trigger.getAttribute("aria-label")).not.toMatch(/token/i);

    await userEvent.click(trigger);
    const dialog = await screen.findByRole("dialog");
    expect(tokenField()).not.toBeInTheDocument();
    expect(dialog).not.toHaveTextContent(/token/i);
    // API health stays visible in the menu.
    expect(dialog).toHaveTextContent(/API/);
    // The signal comes from the shared health query; no extra endpoint is polled.
    expect(fetchMock.mock.calls.every(([url]) => String(url).endsWith("/healthz"))).toBe(true);
  });

  it("keeps the token form and the missing-token prompt when a token is required", async () => {
    renderMenu(async () =>
      jsonResponse({
        status: "ok",
        service: "muse-orchestrator",
        milestone: "M7",
        admin_token_required: true,
      }),
    );
    const trigger = screen.getByTestId("session-menu");
    await waitFor(() => expect(trigger).toHaveAccessibleName(/API (?:Online|Trực tuyến)/));
    expect(trigger).toHaveAccessibleName(/^(?:Connect|Kết nối) · /);

    await userEvent.click(trigger);
    await screen.findByRole("dialog");
    expect(tokenField()).toBeInTheDocument();
  });

  it("falls back to asking for a token when the health check fails", async () => {
    renderMenu(async () => jsonResponse({ detail: "boom" }, 500));
    const trigger = screen.getByTestId("session-menu");
    await waitFor(() => expect(trigger).toHaveAccessibleName(/API (?:Offline|Ngoại tuyến)/));
    expect(trigger).toHaveAccessibleName(/^(?:Connect|Kết nối) · /);

    await userEvent.click(trigger);
    await screen.findByRole("dialog");
    expect(tokenField()).toBeInTheDocument();
  });

  it("asks for a token while the health check is still loading", async () => {
    renderMenu(() => new Promise<Response>(() => {}));
    const trigger = screen.getByTestId("session-menu");
    expect(trigger).toHaveAccessibleName(/^(?:Connect|Kết nối) · /);

    await userEvent.click(trigger);
    await screen.findByRole("dialog");
    expect(tokenField()).toBeInTheDocument();
  });
});
