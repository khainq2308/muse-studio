import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PropsPage from "@/features/props/pages/props-page";
import { useSessionStore } from "@/lib/stores/session-store";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, params }: { children: ReactNode; params: Record<string, string> }) => (
    <a href={`/projects/${params.projectId}/${params.module}`}>{children}</a>
  ),
}));

function entry(code: string, entryType: string, refs: string[] = []) {
  return {
    id: code,
    code_name: code,
    display_name: code.replace("prop_", "").toUpperCase(),
    entry_type: entryType,
    immutable_traits: "",
    mutable_attributes: {},
    reference_asset_ids: refs,
    requires_reference_lock: false,
  };
}

/** The shot fields the props stage reads. */
function shot(id: string, propCodes: string[]) {
  return {
    id,
    subject_codes: [],
    location_code: "",
    prop_codes: propCodes,
    selected_take_id: null,
  };
}

function stubApi(bible: unknown[], shots: unknown[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input) => {
      const path = new URL(String(input)).pathname;
      if (path.endsWith("/story-bible")) return Response.json(bible);
      if (path.endsWith("/shots")) return Response.json(shots);
      if (path === "/api/v1/connections") return Response.json([]);
      return Response.json({ items: [] });
    }),
  );
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <PropsPage projectId="proj_1" />
    </QueryClientProvider>,
  );
}

beforeEach(() => useSessionStore.setState({ adminToken: "", sessionVersion: 0 }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("PropsPage", () => {
  it("lists the props with their images, shot counts and what is still missing", async () => {
    stubApi(
      [
        entry("prop_phone", "prop", ["asset_1"]),
        entry("prop_rope", "prop"),
        entry("RAN", "character"),
      ],
      [shot("s1", ["prop_rope", "prop_knife"]), shot("s2", ["prop_rope"])],
    );
    renderPage();

    const rope = await screen.findByTestId("prop-card-prop_rope");
    expect(rope).toHaveTextContent("Cần ảnh tham chiếu");
    expect(rope).toHaveTextContent("2 shot");
    expect(within(rope).getByRole("button", { name: "Tạo ảnh tham chiếu" })).toBeInTheDocument();
    const phone = screen.getByTestId("prop-card-prop_phone");
    expect(phone).toHaveTextContent("1 ảnh tham chiếu");
    expect(within(phone).getByRole("button", { name: "Tạo thêm ảnh" })).toBeInTheDocument();
    // Characters are not props; a prop the shots name without an entry is listed apart.
    expect(screen.queryByTestId("prop-card-RAN")).not.toBeInTheDocument();
    expect(screen.getByTestId("props-missing-entries")).toHaveTextContent("prop_knife");
    expect(screen.getByText("1/2 đạo cụ có ảnh tham chiếu")).toBeInTheDocument();
  });

  it("shows an empty state without props", async () => {
    stubApi([entry("RAN", "character")], []);
    renderPage();
    expect(await screen.findByText("Chưa có đạo cụ")).toBeInTheDocument();
  });
});
