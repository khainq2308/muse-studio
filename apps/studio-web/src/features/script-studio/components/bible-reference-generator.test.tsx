import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StoryBibleEditor } from "@/features/script-studio/components/story-bible-editor";
import type { StoryBibleEntry } from "@/features/script-studio/state";
import { useSessionStore } from "@/lib/stores/session-store";

const ENTRY: StoryBibleEntry = {
  id: "bib_1",
  entry_type: "character",
  code_name: "char_conan",
  display_name: "Conan Edogawa",
  immutable_traits: "small boy, glasses",
  mutable_attributes: { current_outfit: "blue blazer" },
  reference_asset_ids: ["ast_old"],
  requires_reference_lock: false,
};

const JOB = {
  id: "rij_1",
  target_kind: "bible_entry",
  target_id: "bib_1",
  connection_id: "conn_gw",
  model_id: "muse-image",
  aspect_ratio: "16:9",
  prompt: "Character reference sheet",
  reference_asset_ids: [],
  external_task_id: null,
  result_asset_id: null,
  error_message: null,
  question: null,
  stale: false,
  created_at: "2026-10-27T00:00:00Z",
  finished_at: null,
};

function stubApi() {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const path = new URL(String(input)).pathname;
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ method, path, body });
      if (path === "/api/v1/connections") {
        return Response.json([
          { id: "conn_gw", name: "Gateway", provider_type: "muse2api", enabled: true },
        ]);
      }
      if (path.endsWith("/download")) return new Response("missing", { status: 404 });
      if (method === "POST") return Response.json(JOB, { status: 202 });
      return Response.json({ ...JOB, state: "succeeded", result_asset_id: "ast_new" });
    }),
  );
  return calls;
}

function renderEditor(entry: StoryBibleEntry | null, onSave = vi.fn()) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <StoryBibleEditor
        projectId="proj_1"
        entry={entry}
        isSaving={false}
        fieldErrors={{}}
        formError={null}
        upsertResult={null}
        isUploadingAsset={false}
        uploadError={null}
        uploadedAsset={null}
        onUploadAsset={vi.fn()}
        onSave={onSave}
        onClose={vi.fn()}
      />
    </QueryClientProvider>,
  );
  return onSave;
}

beforeEach(() => {
  useSessionStore.setState({ adminToken: "", sessionVersion: 0 });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Story Bible reference generation", () => {
  it("adds the generated image to the entry so a later save keeps it", async () => {
    const calls = stubApi();
    const user = userEvent.setup();
    const onSave = renderEditor(ENTRY);

    const button = await screen.findByRole("button", { name: "Tạo ảnh tham chiếu" });
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    await user.click(screen.getByRole("button", { name: "Tạo ảnh" }));

    expect(await screen.findByText("Đã tạo ảnh xong.")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(calls).toContainEqual({
      method: "POST",
      path: "/api/v1/projects/proj_1/story-bible/char_conan/reference-images",
      body: { connection_id: "conn_gw", model_id: "muse-image" },
    });
    // The gallery shows images, not ids; each image has a remove button named by its id.
    await waitFor(() =>
      expect(
        within(screen.getByTestId("editor-reference-assets")).getByRole("button", {
          name: /ast_new/,
        }),
      ).toBeInTheDocument(),
    );

    await user.click(screen.getByRole("button", { name: "Lưu mục" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0]![0].reference_asset_ids).toEqual(["ast_old", "ast_new"]);
  });

  it("asks to save a new entry first and hides the action for style entries", async () => {
    stubApi();
    renderEditor(null);
    expect(
      await screen.findByText("Lưu mục này trước khi tạo ảnh tham chiếu."),
    ).toBeInTheDocument();
    cleanup();
    renderEditor({ ...ENTRY, entry_type: "style", code_name: "style_global" });
    expect(screen.queryByRole("button", { name: "Tạo ảnh tham chiếu" })).not.toBeInTheDocument();
  });
});
