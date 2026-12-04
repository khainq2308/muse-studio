import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    params,
    search,
    "aria-label": ariaLabel,
  }: {
    children: unknown;
    params?: { projectId: string; module: string };
    search?: { shot?: string };
    "aria-label"?: string;
  }) => (
    <a
      href={`${params ? `/projects/${params.projectId}/${params.module}` : "/"}${
        search?.shot ? `?shot=${search.shot}` : ""
      }`}
      aria-label={ariaLabel}
    >
      {children as string}
    </a>
  ),
}));

import { ScriptStudioPage } from "@/features/script-studio/pages/script-studio-page";
import type { ScriptStudioView } from "@/features/script-studio/search";
import type { StoryBibleEntry } from "@/features/script-studio/state";
import { useSessionStore } from "@/lib/stores/session-store";

interface RecordedRequest {
  method: string;
  pathname: string;
  search: string;
  body: unknown;
  isFormData: boolean;
}

type Handler = (
  request: RecordedRequest,
) => { status: number; body: unknown; contentType?: string } | undefined;

function buildResponse(status: number, body: unknown, contentType = "application/json"): Response {
  if (body instanceof Uint8Array) {
    return new Response(new Blob([body as Uint8Array<ArrayBuffer>], { type: contentType }), {
      status,
      headers: { "content-type": contentType, "content-length": String(body.byteLength) },
    });
  }
  if (typeof body === "string" && contentType !== "application/json") {
    return new Response(body, { status, headers: { "content-type": contentType } });
  }
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": contentType },
  });
}

function stubApi(handler: Handler) {
  const requests: RecordedRequest[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (input, init) => {
      const url = new URL(String(input));
      const isFormData = init?.body instanceof FormData;
      const request: RecordedRequest = {
        method: init?.method ?? "GET",
        pathname: url.pathname,
        search: url.search,
        body:
          typeof init?.body === "string"
            ? JSON.parse(init.body)
            : isFormData
              ? init.body
              : undefined,
        isFormData,
      };
      requests.push(request);
      const response = handler(request);
      if (!response) {
        if (
          request.method === "GET" &&
          (request.pathname.endsWith("/shots") || request.pathname.endsWith("/script-revisions"))
        ) {
          return buildResponse(200, []);
        }
        return buildResponse(404, { detail: "Not mocked", category: "not_found" });
      }
      return buildResponse(response.status, response.body, response.contentType);
    }),
  );
  return requests;
}

const bibleEntries: StoryBibleEntry[] = [
  {
    id: "bib_char1",
    entry_type: "character",
    code_name: "char_linh",
    display_name: "Detective Linh",
    immutable_traits: "2D anime detective with sharp silver eyes",
    mutable_attributes: { current_outfit: "charcoal trench coat" },
    reference_asset_ids: ["ast_ref1"],
    requires_reference_lock: true,
  },
  {
    id: "bib_char2",
    entry_type: "character",
    code_name: "char_minh",
    display_name: "Inspector Minh",
    immutable_traits: "tall veteran inspector",
    mutable_attributes: {},
    reference_asset_ids: [],
    requires_reference_lock: true,
  },
  {
    id: "bib_style",
    entry_type: "style",
    code_name: "style_noir",
    display_name: "2D Anime Noir",
    immutable_traits: "cel-shaded rain and neon reflections",
    mutable_attributes: {
      color_palette: "teal and amber",
      negative_constraints: ["3d cgi", "deformed hands"],
    },
    reference_asset_ids: [],
    requires_reference_lock: false,
  },
];

/** A project shot as the API returns it; tests override what they exercise. */
function shotFixture(overrides: Record<string, unknown>) {
  return {
    id: "shot-1",
    project_id: "project-1",
    scene_id: "scene-1",
    sequence_index: 1,
    title: "Shot",
    action: "",
    action_start: "",
    action_end: "",
    dialogue: "",
    location_code: "",
    subject_codes: [],
    lint_report: [],
    generation_state: "draft",
    ...overrides,
  };
}

/** Holds the `?view=` URL state the route would provide; `view` starts as the initial URL. */
function Harness({
  initialView,
  onDirtyChange,
}: {
  initialView?: ScriptStudioView;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [view, setView] = useState<ScriptStudioView | undefined>(initialView);
  return (
    <ScriptStudioPage
      projectId="project-1"
      view={view}
      onViewChange={setView}
      onDirtyChange={onDirtyChange}
    />
  );
}

function mount(initialView?: ScriptStudioView, onDirtyChange?: (dirty: boolean) => void) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <Harness initialView={initialView} onDirtyChange={onDirtyChange} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  useSessionStore.getState().setAdminToken("test-token");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useSessionStore.getState().clearAdminToken();
});

describe("ScriptStudioPage", () => {
  it("lists Story Bible entries, filters by category, shows missing-lock warnings, and previews reference images", async () => {
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    stubApi(({ pathname }) => {
      if (pathname === "/api/v1/projects/project-1/story-bible") {
        return { status: 200, body: bibleEntries };
      }
      if (pathname === "/api/v1/assets/ast_ref1/download") {
        return { status: 200, body: pngBytes, contentType: "image/png" };
      }
      return undefined;
    });
    mount();

    const linhCard = await screen.findByTestId("story-bible-entry-char_linh");
    expect(within(linhCard).getByText("Detective Linh")).toBeInTheDocument();
    expect(linhCard).toHaveTextContent("Nhân vật · 2D anime detective with sharp silver eyes");
    expect(
      await within(linhCard).findByTestId("reference-asset-image-ast_ref1"),
    ).toBeInTheDocument();

    const minhCard = screen.getByTestId("story-bible-entry-char_minh");
    expect(minhCard).toHaveTextContent("Chưa có ảnh tham chiếu bắt buộc");

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Phong cách 1" }));
    expect(screen.getByTestId("story-bible-entry-style_noir")).toBeInTheDocument();
    expect(screen.queryByTestId("story-bible-entry-char_linh")).not.toBeInTheDocument();
  });

  it("explains a missing admin token and renders the empty state when no entries exist", async () => {
    useSessionStore.getState().clearAdminToken();
    stubApi(({ pathname }) =>
      pathname === "/api/v1/projects/project-1/story-bible"
        ? { status: 401, body: { detail: "Unauthorized", category: "auth", retryable: false } }
        : undefined,
    );
    mount();

    expect(
      await screen.findByText("Cần có token quản trị để đọc Story Bible."),
    ).toBeInTheDocument();
    cleanup();

    useSessionStore.getState().setAdminToken("test-token");
    stubApi(() => ({ status: 200, body: [] }));
    mount("script");
    expect(await screen.findByText("Chưa có mục Story Bible nào")).toBeInTheDocument();
  });

  it("uploads a reference image, attaches its ID, and creates a new Story Bible entry", async () => {
    const user = userEvent.setup();
    const pngBytes = new Uint8Array([137, 80, 78, 71]);
    const requests = stubApi(({ method, pathname }) => {
      if (method === "GET" && pathname === "/api/v1/projects/project-1/story-bible") {
        return { status: 200, body: [] };
      }
      if (method === "POST" && pathname === "/api/v1/assets/upload") {
        return {
          status: 201,
          body: {
            id: "ast_uploaded_1",
            project_id: "project-1",
            asset_type: "reference",
            filename: "portrait.png",
            mime_type: "image/png",
            size_bytes: 512,
            sha256: "deadbeef",
            is_locked_reference: true,
            created_at: "2026-01-01T00:00:00Z",
          },
        };
      }
      if (method === "GET" && pathname === "/api/v1/assets/ast_uploaded_1/download") {
        return { status: 200, body: pngBytes, contentType: "image/png" };
      }
      if (method === "POST" && pathname === "/api/v1/projects/project-1/story-bible") {
        return {
          status: 201,
          body: {
            id: "bib_new",
            code_name: "char_hero",
            status: "recompiled_downstream_shots",
          },
        };
      }
      return undefined;
    });
    mount("script");

    await screen.findByText("Chưa có mục Story Bible nào");
    await user.click(screen.getByRole("button", { name: "Thêm thực thể" }));

    const editor = screen.getByTestId("story-bible-editor-new");
    await user.type(within(editor).getByLabelText("Mã định danh (code_name)"), "char_hero");
    await user.type(within(editor).getByLabelText("Tên hiển thị"), "Hero Kai");
    await user.type(
      within(editor).getByLabelText("Mô tả bổ sung & diễn xuất"),
      "short spiky black hair and amber eyes",
    );
    await user.type(within(editor).getByLabelText("Trang phục hiện tại"), "navy jacket");
    await user.click(
      within(editor).getByRole("checkbox", {
        name: "Bắt buộc có ảnh tham chiếu để sinh video",
      }),
    );

    const file = new File([pngBytes], "portrait.png", { type: "image/png" });
    await user.upload(within(editor).getByLabelText("Tải ảnh tham chiếu lên"), file);
    await user.click(within(editor).getByRole("button", { name: "Tải lên & gắn vào" }));

    expect(await within(editor).findByText(/Đã gắn asset tải lên/)).toBeInTheDocument();
    expect(
      within(within(editor).getByTestId("editor-reference-assets")).getByRole("button", {
        name: /ast_uploaded_1/,
      }),
    ).toBeInTheDocument();

    await user.click(within(editor).getByRole("button", { name: "Tạo mục" }));
    expect(await within(editor).findByTestId("story-bible-upsert-result")).toHaveTextContent(
      "Đã lưu char_hero (bib_new). Các shot hạ nguồn của dự án đã được biên dịch lại.",
    );
    expect(within(editor).getByLabelText("Mã định danh (code_name)")).toHaveValue("");
    expect(within(editor).queryByTestId("editor-reference-assets")).not.toBeInTheDocument();

    const upsertCall = requests.find(
      (req) => req.method === "POST" && req.pathname === "/api/v1/projects/project-1/story-bible",
    );
    expect(upsertCall?.body).toEqual({
      entry_type: "character",
      code_name: "char_hero",
      display_name: "Hero Kai",
      immutable_traits: "short spiky black hair and amber eyes",
      mutable_attributes: { current_outfit: "navy jacket" },
      reference_asset_ids: ["ast_uploaded_1"],
      requires_reference_lock: true,
    });
  });

  it("preserves unsaved Story Bible editor changes across background refetches", async () => {
    const user = userEvent.setup();
    stubApi(({ pathname }) => {
      if (pathname === "/api/v1/projects/project-1/story-bible") {
        return {
          status: 200,
          body: bibleEntries.map((item) => ({ ...item, reference_asset_ids: [] })),
        };
      }
      return undefined;
    });
    mount();

    const linhCard = await screen.findByTestId("story-bible-entry-char_linh");
    await user.click(
      within(linhCard).getByRole("button", { name: "Chỉnh sửa Detective Linh (char_linh)" }),
    );

    const editor = screen.getByTestId("story-bible-editor-char_linh");
    const displayNameInput = within(editor).getByLabelText("Tên hiển thị");
    await user.clear(displayNameInput);
    await user.type(displayNameInput, "Detective Linh — Undercover");

    await user.click(screen.getByRole("button", { name: "Làm mới" }));
    expect(within(editor).getByLabelText("Tên hiển thị")).toHaveValue(
      "Detective Linh — Undercover",
    );
  });

  it("handles script import 409 replace_existing confirmation and displays the import summary", async () => {
    const user = userEvent.setup();
    let importCalls = 0;
    const requests = stubApi(({ method, pathname }) => {
      if (pathname === "/api/v1/projects/project-1/story-bible") {
        return { status: 200, body: bibleEntries };
      }
      if (method === "POST" && pathname === "/api/v1/projects/project-1/scripts/import") {
        importCalls += 1;
        if (importCalls === 1) {
          return {
            status: 409,
            body: {
              detail:
                "Re-applying a script would delete every existing shot together with its generated takes. Retry with replace_existing=true to confirm.",
              category: "conflict",
              retryable: false,
            },
          };
        }
        return {
          status: 201,
          body: {
            script_revision_id: "scr_rev02",
            version_number: 2,
            raw_content_preserved: true,
            diff_summary: "Parsed 1 scene and 2 shots.",
            detected_characters: 1,
            detected_locations: 1,
            detected_scenes: 1,
            generated_shots: 2,
            warnings: ["SHOT 2: Duration clamped to 600s."],
          },
        };
      }
      return undefined;
    });
    mount("import");

    const importPanel = await screen.findByTestId("script-import-panel");
    // Without a view in the URL both views stay hidden until the page derives one.
    await waitFor(() => expect(importPanel).toBeVisible());
    await user.click(within(importPanel).getByRole("button", { name: "Chèn kịch bản mẫu" }));
    await user.click(
      within(importPanel).getByRole("checkbox", {
        name: /Tự động áp dụng các mục Story Bible và shot được đề xuất/,
      }),
    );
    // A Story Bible without shots looks like a new episode: keeping the Bible is the default and
    // nothing is overwritten. Replacing the whole pipeline is an explicit choice.
    const keepBible = within(importPanel).getByRole("checkbox", {
      name: /Tập mới của series: giữ Story Bible/,
    });
    expect(keepBible).toBeChecked();
    expect(
      within(importPanel).queryByTestId("existing-pipeline-overwrite-warning"),
    ).not.toBeInTheDocument();
    await user.click(keepBible);
    expect(
      within(importPanel).getByTestId("existing-pipeline-overwrite-warning"),
    ).toBeInTheDocument();
    await user.click(within(importPanel).getByRole("button", { name: "Nhập & áp dụng kịch bản" }));

    expect(
      await within(importPanel).findAllByText(/Retry with replace_existing=true to confirm/),
    ).not.toHaveLength(0);

    await user.click(
      within(importPanel).getByRole("checkbox", {
        name: /Xác nhận thay thế các shot hiện tại và take đã sinh/,
      }),
    );
    await user.click(within(importPanel).getByRole("button", { name: "Nhập & áp dụng kịch bản" }));

    const resultBanner = await within(importPanel).findByTestId("script-import-result");
    expect(resultBanner).toHaveTextContent("Đã nhập revision kịch bản v2 (scr_rev02)");
    expect(within(resultBanner).getByTestId("script-import-warnings")).toHaveTextContent(
      "SHOT 2: Duration clamped to 600s.",
    );

    const postBodies = requests
      .filter((req) => req.method === "POST" && req.pathname.endsWith("/scripts/import"))
      .map((req) => req.body as Record<string, unknown>);
    expect(postBodies).toHaveLength(2);
    expect(postBodies[0]?.replace_existing).toBe(false);
    expect(postBodies[1]?.replace_existing).toBe(true);
    expect(postBodies.map((body) => body.keep_story_bible)).toEqual([false, false]);
    expect(
      within(importPanel).getByRole("checkbox", {
        name: /Xác nhận thay thế các shot hiện tại và take đã sinh/,
      }),
    ).not.toBeChecked();
  });

  it("saves a draft script revision, lists saved revisions, and applies the draft revision to Story Bible & shots", async () => {
    const user = userEvent.setup();
    let draftSaved = false;
    let draftApplied = false;
    const requests = stubApi(({ method, pathname }) => {
      if (pathname === "/api/v1/projects/project-1/story-bible") {
        return { status: 200, body: draftApplied ? bibleEntries : [] };
      }
      if (method === "GET" && pathname === "/api/v1/projects/project-1/script-revisions") {
        if (!draftSaved) return { status: 200, body: [] };
        return {
          status: 200,
          body: [
            {
              id: "scr_draft01",
              project_id: "project-1",
              version_number: 1,
              source_format: "museflow",
              raw_content: "SCENE 1: Neon Alley\nSHOT 1: Detective Linh arrives",
              diff_summary: draftApplied
                ? "Applied revision v1: 1 scene and 2 shots."
                : "Saved draft revision v1: 1 scene and 2 shots ready for review.",
              is_approved: draftApplied,
              detected_characters: 1,
              detected_locations: 1,
              detected_scenes: 1,
              detected_shots: 2,
              warnings: [],
              created_at: "2026-03-01T10:00:00Z",
            },
          ],
        };
      }
      if (method === "POST" && pathname === "/api/v1/projects/project-1/scripts/import") {
        draftSaved = true;
        return {
          status: 201,
          body: {
            script_revision_id: "scr_draft01",
            version_number: 1,
            raw_content_preserved: true,
            diff_summary: "Saved draft revision v1: 1 scene and 2 shots ready for review.",
            detected_characters: 1,
            detected_locations: 1,
            detected_scenes: 1,
            generated_shots: 0,
            warnings: [],
          },
        };
      }
      if (
        method === "POST" &&
        pathname === "/api/v1/projects/project-1/script-revisions/scr_draft01/apply"
      ) {
        draftApplied = true;
        return {
          status: 200,
          body: {
            script_revision_id: "scr_draft01",
            version_number: 1,
            raw_content_preserved: true,
            diff_summary: "Applied revision v1: 1 scene and 2 shots.",
            detected_characters: 1,
            detected_locations: 1,
            detected_scenes: 1,
            generated_shots: 2,
            warnings: [],
          },
        };
      }
      return undefined;
    });
    mount("import");

    const importPanel = await screen.findByTestId("script-import-panel");
    // Without a view in the URL both views stay hidden until the page derives one.
    await waitFor(() => expect(importPanel).toBeVisible());
    await user.click(within(importPanel).getByRole("button", { name: "Chèn kịch bản mẫu" }));
    await user.click(
      within(importPanel).getByRole("button", { name: "Lưu bản thảo revision & phân tích" }),
    );

    const resultBanner = await within(importPanel).findByTestId("script-import-result");
    expect(resultBanner).toHaveTextContent(
      "Saved draft revision v1: 1 scene and 2 shots ready for review.",
    );
    const applyDraftBtn = within(resultBanner).getByTestId("apply-draft-revision-button");
    expect(applyDraftBtn).toBeInTheDocument();

    const revisionsList = await within(importPanel).findByTestId("script-revisions-list");
    expect(revisionsList).toHaveTextContent("Các revision kịch bản đã lưu (1)");
    expect(within(revisionsList).getByTestId("script-revision-scr_draft01")).toHaveTextContent(
      "Bản nháp",
    );

    await user.click(applyDraftBtn);

    await waitFor(() => {
      expect(within(importPanel).getByTestId("script-import-result")).toHaveTextContent(
        "Applied revision v1: 1 scene and 2 shots.",
      );
    });
    expect(
      within(importPanel).queryByTestId("apply-draft-revision-button"),
    ).not.toBeInTheDocument();

    const applyCalls = requests.filter(
      (req) =>
        req.method === "POST" &&
        req.pathname === "/api/v1/projects/project-1/script-revisions/scr_draft01/apply",
    );
    expect(applyCalls).toHaveLength(1);
    expect(applyCalls[0]?.body).toEqual({ replace_existing: false, keep_story_bible: false });
  });

  it("exports the shot list as JSON and surfaces export failures", async () => {
    const user = userEvent.setup();
    const requests = stubApi(({ pathname, search }) => {
      if (pathname === "/api/v1/projects/project-1/story-bible") {
        return { status: 200, body: [] };
      }
      if (pathname === "/api/v1/projects/project-1/shots/export" && search === "?format=json") {
        return { status: 200, body: { project_id: "project-1", shots: [] } };
      }
      if (pathname === "/api/v1/projects/project-1/shots/export" && search === "?format=csv") {
        return {
          status: 500,
          body: { detail: "Export storage unavailable", category: "internal", retryable: true },
        };
      }
      return undefined;
    });
    mount("script");

    await screen.findByText("Chưa có mục Story Bible nào");
    await user.click(screen.getByRole("button", { name: "Xuất danh sách shot" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "Xuất danh sách shot dưới dạng JSON" }),
    );
    await waitFor(() =>
      expect(
        requests.some(
          (req) =>
            req.pathname === "/api/v1/projects/project-1/shots/export" &&
            req.search === "?format=json",
        ),
      ).toBe(true),
    );

    await user.click(screen.getByRole("button", { name: "Xuất danh sách shot" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "Xuất danh sách shot dưới dạng CSV" }),
    );
    expect(await screen.findByTestId("shot-export-error")).toHaveTextContent(
      "Không thể xuất danh sách shot (CSV): Export storage unavailable",
    );
  });

  it("warns about overwriting pipeline data when project has shots but no Story Bible entries", async () => {
    const user = userEvent.setup();
    stubApi(({ pathname }) => {
      if (pathname === "/api/v1/projects/project-1/story-bible") {
        return { status: 200, body: [] };
      }
      if (pathname === "/api/v1/projects/project-1/shots") {
        return {
          status: 200,
          body: [shotFixture({ id: "shot_1", title: "Shot 1", generation_state: "queued" })],
        };
      }
      return undefined;
    });

    mount("import");

    const importPanel = await screen.findByTestId("script-import-panel");
    // Without a view in the URL both views stay hidden until the page derives one.
    await waitFor(() => expect(importPanel).toBeVisible());
    await user.click(within(importPanel).getByRole("button", { name: "Chèn kịch bản mẫu" }));
    await user.click(
      within(importPanel).getByRole("checkbox", {
        name: /Tự động áp dụng các mục Story Bible và shot được đề xuất/,
      }),
    );
    const warning = within(importPanel).getByTestId("existing-pipeline-overwrite-warning");
    expect(warning).toBeInTheDocument();
    expect(warning).toHaveTextContent(/Dự án đã có 1 shot/);
  });

  it("shows unverified pipeline status warning when pipeline query fails and Apply is checked", async () => {
    const user = userEvent.setup();
    stubApi(({ pathname }) => {
      if (pathname === "/api/v1/projects/project-1/story-bible") {
        return { status: 200, body: [] };
      }
      if (pathname === "/api/v1/projects/project-1/shots") {
        return { status: 500, body: { detail: "Database error", category: "internal" } };
      }
      return undefined;
    });

    mount("import");

    const importPanel = await screen.findByTestId("script-import-panel");
    // Without a view in the URL both views stay hidden until the page derives one.
    await waitFor(() => expect(importPanel).toBeVisible());
    await user.click(within(importPanel).getByRole("button", { name: "Chèn kịch bản mẫu" }));
    await user.click(
      within(importPanel).getByRole("checkbox", {
        name: /Tự động áp dụng các mục Story Bible và shot được đề xuất/,
      }),
    );
    const unverifiedWarning = await within(importPanel).findByTestId(
      "pipeline-check-unverified-warning",
    );
    expect(unverifiedWarning).toBeInTheDocument();
    expect(unverifiedWarning).toHaveTextContent(/Không kiểm tra được trạng thái pipeline hiện tại/);
  });

  it("shows checking status and disables submit button while verifying pipeline data", async () => {
    const user = userEvent.setup();
    let resolveShots!: () => void;
    const shotsPromise = new Promise<void>((resolve) => {
      resolveShots = resolve;
    });

    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(async (input) => {
        const url = new URL(String(input));
        if (url.pathname === "/api/v1/projects/project-1/story-bible") {
          return buildResponse(200, []);
        }
        if (url.pathname === "/api/v1/projects/project-1/shots") {
          await shotsPromise;
          return buildResponse(200, []);
        }
        return buildResponse(404, { detail: "Not mocked" });
      }),
    );

    mount("import");

    const importPanel = await screen.findByTestId("script-import-panel");
    // Without a view in the URL both views stay hidden until the page derives one.
    await waitFor(() => expect(importPanel).toBeVisible());
    await user.click(
      within(importPanel).getByRole("checkbox", {
        name: /Tự động áp dụng các mục Story Bible và shot được đề xuất/,
      }),
    );

    expect(within(importPanel).getByTestId("pipeline-checking-status")).toBeInTheDocument();
    const submitBtn = within(importPanel).getByRole("button", {
      name: "Đang kiểm tra pipeline...",
    });
    expect(submitBtn).toBeDisabled();

    resolveShots();
    await waitFor(() => {
      expect(within(importPanel).queryByTestId("pipeline-checking-status")).not.toBeInTheDocument();
    });
    expect(
      within(importPanel).getByRole("button", { name: "Nhập & áp dụng kịch bản" }),
    ).not.toBeDisabled();
  });
  it("renders a parser-created location with empty scene facts without blanks and saves it empty", async () => {
    const posts: unknown[] = [];
    const location = {
      id: "sbe_dock",
      entry_type: "location",
      code_name: "loc_dock",
      display_name: "Harbor dock",
      immutable_traits: "",
      mutable_attributes: { time_of_day: "", lighting_rule: "" },
      reference_asset_ids: [],
      requires_reference_lock: false,
    };
    stubApi(({ method, pathname, body }) => {
      if (pathname === "/api/v1/projects/project-1/story-bible") {
        if (method === "POST") {
          posts.push(body);
          return { status: 200, body: { ...(body as Record<string, unknown>), id: "sbe_dock" } };
        }
        return { status: 200, body: [location] };
      }
      return undefined;
    });
    const user = userEvent.setup();
    mount();

    const panel = await screen.findByTestId("story-bible-panel");
    const card = await within(panel).findByTestId("story-bible-entry-loc_dock");
    expect(card.textContent).not.toMatch(/undefined|null|\{\}|·\s*·|,\s*,|·\s*$/);
    expect(card).not.toHaveTextContent("Thời điểm trong ngày");
    expect(card).not.toHaveTextContent("Quy tắc ánh sáng");

    await user.click(
      within(card).getByRole("button", { name: "Chỉnh sửa Harbor dock (loc_dock)" }),
    );
    const editor = within(panel).getByTestId("story-bible-editor-loc_dock");
    expect(within(editor).getByLabelText(/^Thời điểm trong ngày/)).toHaveValue("");
    expect(within(editor).getByLabelText(/^Quy tắc ánh sáng/)).toHaveValue("");

    await user.click(within(editor).getByRole("button", { name: "Lưu mục" }));
    await screen.findByTestId("story-bible-upsert-result");
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({
      entry_type: "location",
      immutable_traits: "",
      mutable_attributes: {},
    });
  });

  it("opens the editor in place of the grid and returns focus to the card on close", async () => {
    const user = userEvent.setup();
    stubApi(({ pathname }) => {
      if (pathname === "/api/v1/projects/project-1/story-bible") {
        return {
          status: 200,
          body: bibleEntries.map((item) => ({ ...item, reference_asset_ids: [] })),
        };
      }
      return undefined;
    });
    mount();

    const panel = await screen.findByTestId("story-bible-panel");
    const editButton = within(
      await within(panel).findByTestId("story-bible-entry-char_linh"),
    ).getByRole("button", { name: "Chỉnh sửa Detective Linh (char_linh)" });
    await user.click(editButton);
    expect(within(panel).getByTestId("story-bible-editor-char_linh")).toBeVisible();
    expect(within(panel).queryByTestId("story-bible-grid")).not.toBeInTheDocument();

    await user.click(
      within(panel).getByRole("button", { name: "Đóng trình chỉnh sửa Detective Linh" }),
    );
    expect(within(panel).queryByTestId("story-bible-editor-char_linh")).not.toBeInTheDocument();
    await waitFor(() =>
      expect(
        within(screen.getByTestId("story-bible-entry-char_linh")).getByRole("button", {
          name: "Chỉnh sửa Detective Linh (char_linh)",
        }),
      ).toHaveFocus(),
    );

    await user.click(within(panel).getByRole("button", { name: "Bối cảnh 0" }));
    expect(within(panel).getByTestId("story-bible-filter-empty")).toHaveTextContent(
      "Không có mục nào khớp với bộ lọc đã chọn.",
    );
  });

  it("shows unknown counts instead of zero when the pipeline check fails", async () => {
    stubApi(({ pathname }) => {
      if (pathname === "/api/v1/projects/project-1/story-bible") {
        return { status: 500, body: { detail: "Database error", category: "internal" } };
      }
      if (pathname === "/api/v1/projects/project-1/shots") {
        return { status: 500, body: { detail: "Database error", category: "internal" } };
      }
      return undefined;
    });
    const user = userEvent.setup();
    mount();

    // A Story Bible that failed to load opens on the script, with the error beside it.
    const panel = await screen.findByTestId("story-bible-panel");
    expect(await within(panel).findByRole("alert")).toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: /^Tất cả/ })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Nhập kịch bản" }));
    const importPanel = await screen.findByTestId("script-import-panel");
    // Without a view in the URL both views stay hidden until the page derives one.
    await waitFor(() => expect(importPanel).toBeVisible());
    await waitFor(() => {
      expect(within(importPanel).getByTestId("active-shots-count")).toHaveTextContent(
        "— shot đang hoạt động",
      );
    });
  });

  it("labels the scene outline as a local preview without inventing scene headings", async () => {
    const user = userEvent.setup();
    stubApi(({ pathname }) =>
      pathname === "/api/v1/projects/project-1/story-bible" ? { status: 200, body: [] } : undefined,
    );
    mount("import");

    const importPanel = await screen.findByTestId("script-import-panel");
    // Without a view in the URL both views stay hidden until the page derives one.
    await waitFor(() => expect(importPanel).toBeVisible());
    expect(within(importPanel).getByTestId("local-outline-disclaimer")).toHaveTextContent(
      "Dàn ý xem trước cục bộ — không phải kết quả phân tích",
    );
    await user.type(
      within(importPanel).getByLabelText("Nội dung kịch bản"),
      "SHOT 1: Cold open{enter}SCENE 1: Neon Alley{enter}SHOT 2: Arrival",
    );

    const outline = within(importPanel).getByTestId("local-scene-outline");
    const items = within(outline).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("Trước cảnh đầu tiên");
    expect(items[1]).toHaveTextContent("#1");
    expect(items[1]).toHaveTextContent("SCENE 1: Neon Alley");
    expect(within(outline).queryByRole("button")).not.toBeInTheDocument();
    expect(importPanel).not.toHaveTextContent(/Opening Bản dựng/);
    expect(within(importPanel).getByTestId("local-scene-count")).toHaveTextContent(
      "Xem trước cục bộ: 1 cảnh",
    );
  });

  it("retries a failed reference cover without opening the editor", async () => {
    const user = userEvent.setup();
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    let calls = 0;
    stubApi(({ pathname }) => {
      if (pathname === "/api/v1/projects/project-1/story-bible") {
        return { status: 200, body: [bibleEntries[0]] };
      }
      if (pathname === "/api/v1/assets/ast_ref1/download") {
        calls += 1;
        return calls === 1
          ? { status: 500, body: { detail: "Storage down", category: "internal" } }
          : { status: 200, body: pngBytes, contentType: "image/png" };
      }
      return undefined;
    });
    mount();

    const errorBox = await screen.findByTestId("reference-asset-error-ast_ref1");
    expect(errorBox).toHaveTextContent("Không xem trước được");
    await user.click(
      within(errorBox).getByRole("button", {
        name: "Thử lại tải Ảnh tham chiếu của Detective Linh",
      }),
    );
    expect(await screen.findByTestId("reference-asset-image-ast_ref1")).toBeInTheDocument();
    expect(screen.queryByTestId("story-bible-editor-char_linh")).not.toBeInTheDocument();
  });
});

describe("ScriptStudioPage views", () => {
  const blockedShot = shotFixture({
    id: "shot-1",
    generation_state: "blocked_reference",
    subject_codes: ["char_minh"],
    lint_report: [
      {
        code: "BLOCKED_REFERENCE",
        severity: "blocker",
        message: "Thiếu ref asset 'MISSING_REQUIRED_CHAR_REF'.",
        field: "subject_ids",
      },
    ],
  });

  it("starts an empty project at the import desk and a populated one on its script", async () => {
    stubApi(() => ({ status: 200, body: [] }));
    mount();
    const importPanel = await screen.findByTestId("script-import-panel");
    await waitFor(() => expect(importPanel).toBeVisible());
    expect(screen.queryByRole("button", { name: "Quay lại kịch bản" })).not.toBeInTheDocument();
    expect(screen.getByTestId("script-studio-panel-script")).not.toBeVisible();
    cleanup();

    stubApi(({ pathname }) =>
      pathname === "/api/v1/projects/project-1/story-bible"
        ? { status: 200, body: bibleEntries }
        : undefined,
    );
    mount();
    const doc = await screen.findByTestId("script-document");
    await waitFor(() => expect(doc).toBeVisible());
    expect(screen.getByTestId("story-bible-panel")).toBeVisible();
    expect(screen.getByTestId("script-import-panel")).not.toBeVisible();
  });

  it("opens the import desk from the script and returns to it", async () => {
    const user = userEvent.setup();
    stubApi(({ pathname }) =>
      pathname === "/api/v1/projects/project-1/story-bible"
        ? { status: 200, body: bibleEntries }
        : pathname === "/api/v1/projects/project-1/shots"
          ? { status: 200, body: [blockedShot] }
          : undefined,
    );
    mount();

    await user.click(await screen.findByRole("button", { name: "Nhập lại kịch bản" }));
    expect(screen.getByTestId("script-import-panel")).toBeVisible();
    expect(screen.getByTestId("script-document")).not.toBeVisible();
    await user.click(screen.getByRole("button", { name: "Quay lại kịch bản" }));
    expect(screen.getByTestId("script-document")).toBeVisible();
  });

  it("reads the applied script back as scenes with highlighted Story Bible names", async () => {
    const user = userEvent.setup();
    const location = {
      id: "bib_loc",
      entry_type: "location",
      code_name: "loc_dock",
      display_name: "Harbor Dock",
      immutable_traits: "wet planks",
      mutable_attributes: {},
      reference_asset_ids: [],
      requires_reference_lock: false,
    };
    stubApi(({ pathname }) => {
      if (pathname === "/api/v1/projects/project-1/story-bible") {
        return { status: 200, body: [...bibleEntries, location] };
      }
      if (pathname === "/api/v1/projects/project-1/shots") {
        return {
          status: 200,
          body: [
            shotFixture({
              id: "shot-b",
              scene_id: "scene-2",
              sequence_index: 3,
              title: "Escape",
              action: "Inspector Minh runs.",
            }),
            shotFixture({
              id: "shot-a",
              sequence_index: 1,
              title: "Arrival",
              action: "Wide. detective linh steps onto the Harbor Dock at dawn.",
              dialogue: "We're late.",
              location_code: "loc_dock",
              subject_codes: ["char_linh"],
            }),
          ],
        };
      }
      if (pathname === "/api/v1/projects/project-1/script-revisions") {
        return {
          status: 200,
          body: [1, 2].map((version) => ({
            id: `rev-${version}`,
            project_id: "project-1",
            version_number: version,
            is_approved: version === 1,
            source_format: "museflow",
            raw_content: "SCENE 1",
            diff_summary: `Summary v${version}`,
            detected_scenes: 2,
            detected_shots: 2,
            detected_characters: 2,
            detected_locations: 1,
            created_at: "2026-01-01T00:00:00Z",
          })),
        };
      }
      return undefined;
    });
    mount();

    const doc = await screen.findByTestId("script-document");
    const firstScene = await within(doc).findByTestId("script-scene-1");
    expect(within(firstScene).getByRole("heading")).toHaveTextContent("Cảnh 1 · Harbor Dock");
    const beat = within(firstScene).getByTestId("script-beat-shot-a");
    // Names of the entries the shot uses are highlighted, whatever their case in the text.
    expect(within(beat).getByText("detective linh")).toHaveClass("text-selection");
    expect(within(beat).getByText("Harbor Dock")).toHaveClass("text-selection");
    expect(beat).toHaveTextContent("“We're late.”");
    expect(
      within(beat).getByRole("link", { name: "Mở shot 1 · Arrival ở stage Shot" }),
    ).toHaveAttribute("href", "/projects/project-1/shot-board?shot=shot-a");
    // Inspector Minh is not a subject of shot 3, so his name stays plain text there.
    const second = within(doc).getByTestId("script-scene-2");
    expect(within(second).queryByText("Inspector Minh")).toBeNull();

    expect(screen.getByTestId("script-revision-status")).toHaveTextContent("Kịch bản đã áp dụng");
    expect(doc).toHaveTextContent("Bản nháp v2 chờ áp dụng");
    expect(doc).toHaveTextContent("2 cảnh · 2 shot");
    await user.click(within(doc).getByRole("button", { name: "2 revision" }));
    const history = await screen.findByTestId("script-revision-history");
    expect(within(history).getAllByRole("listitem")[0]).toHaveTextContent("v2Bản nháp");
    expect(history).toHaveTextContent("Summary v1");

    // Usage badges count the shots that reference each entry.
    expect(screen.getByTestId("story-bible-entry-loc_dock")).toHaveTextContent("1 shot");
    expect(screen.getByTestId("story-bible-entry-style_noir")).toHaveTextContent("mọi shot");
  });

  it("lists characters missing a reference with their blocked shots, and opens the editor", async () => {
    const user = userEvent.setup();
    stubApi(({ pathname }) =>
      pathname === "/api/v1/projects/project-1/story-bible"
        ? { status: 200, body: bibleEntries }
        : pathname === "/api/v1/projects/project-1/shots"
          ? { status: 200, body: [blockedShot] }
          : undefined,
    );
    mount();

    const attention = await screen.findByTestId("story-bible-attention");
    expect(within(attention).getByRole("heading")).toHaveTextContent(
      "Cần bổ sung ảnh tham chiếu (1)",
    );
    expect(attention).toHaveTextContent("Inspector Minh");
    expect(attention).toHaveTextContent("Chặn 1 shot");
    expect(attention).not.toHaveTextContent("Detective Linh");

    await user.click(
      within(attention).getByRole("button", { name: "Thêm ảnh tham chiếu cho Inspector Minh" }),
    );
    expect(await screen.findByTestId("story-bible-editor-char_minh")).toBeVisible();

    const next = screen.getByTestId("script-studio-next-step");
    expect(next).toHaveTextContent(
      "1 shot bị chặn đang cần các ảnh tham chiếu ở trên; có thể còn các nguyên nhân chặn khác.",
    );
    expect(within(next).getByRole("link", { name: /Chuyển tới stage Shot/ })).toHaveAttribute(
      "href",
      "/projects/project-1/shot-board",
    );
  });

  it("offers the Story Bible as the next step after an applied import", async () => {
    const user = userEvent.setup();
    stubApi(({ method, pathname }) => {
      if (method === "POST" && pathname === "/api/v1/projects/project-1/scripts/import") {
        return {
          status: 201,
          body: {
            script_revision_id: "scr_rev01",
            version_number: 1,
            raw_content_preserved: true,
            diff_summary: "Parsed 1 scene and 2 shots.",
            detected_characters: 1,
            detected_locations: 1,
            detected_scenes: 1,
            generated_shots: 2,
            warnings: [],
          },
        };
      }
      return { status: 200, body: [] };
    });
    mount();

    const importPanel = await screen.findByTestId("script-import-panel");
    // Without a view in the URL both views stay hidden until the page derives one.
    await waitFor(() => expect(importPanel).toBeVisible());
    await user.click(within(importPanel).getByRole("button", { name: "Chèn kịch bản mẫu" }));
    await user.click(
      within(importPanel).getByRole("checkbox", {
        name: /Tự động áp dụng các mục Story Bible và shot được đề xuất/,
      }),
    );
    await user.click(within(importPanel).getByRole("button", { name: "Nhập & áp dụng kịch bản" }));
    const result = await screen.findByTestId("script-import-result");
    await user.click(within(result).getByRole("button", { name: "Xem lại Story Bible" }));

    expect(screen.getByTestId("story-bible-panel")).toBeVisible();
    expect(screen.getByTestId("script-import-panel")).not.toBeVisible();
  });

  it("keeps the derived view after an import adds Story Bible entries, so the result stays", async () => {
    const user = userEvent.setup();
    let imported = false;
    stubApi(({ method, pathname }) => {
      if (method === "POST" && pathname === "/api/v1/projects/project-1/scripts/import") {
        imported = true;
        return {
          status: 201,
          body: {
            script_revision_id: "scr_rev01",
            version_number: 1,
            raw_content_preserved: true,
            diff_summary: "Parsed 1 scene and 2 shots.",
            detected_characters: 2,
            detected_locations: 0,
            detected_scenes: 1,
            generated_shots: 2,
            warnings: [],
          },
        };
      }
      if (pathname === "/api/v1/projects/project-1/story-bible") {
        return { status: 200, body: imported ? bibleEntries : [] };
      }
      return { status: 200, body: [] };
    });
    mount();

    const importPanel = await screen.findByTestId("script-import-panel");
    // Without a view in the URL both views stay hidden until the page derives one.
    await waitFor(() => expect(importPanel).toBeVisible());
    await user.click(within(importPanel).getByRole("button", { name: "Chèn kịch bản mẫu" }));
    await user.click(
      within(importPanel).getByRole("checkbox", {
        name: /Tự động áp dụng các mục Story Bible và shot được đề xuất/,
      }),
    );
    await user.click(within(importPanel).getByRole("button", { name: "Nhập & áp dụng kịch bản" }));
    await screen.findByTestId("script-import-result");
    // The refetched Story Bible now has entries; the view must not switch on its own.
    expect(await screen.findByTestId("story-bible-entry-char_linh")).not.toBeVisible();
    expect(screen.getByTestId("script-import-panel")).toBeVisible();
    expect(screen.getByTestId("script-import-result")).toBeVisible();
  });

  it("keeps a typed script and an unsaved Story Bible edit when switching views", async () => {
    const user = userEvent.setup();
    stubApi(({ pathname }) =>
      pathname === "/api/v1/projects/project-1/story-bible"
        ? { status: 200, body: bibleEntries }
        : undefined,
    );
    mount("import");

    const importPanel = await screen.findByTestId("script-import-panel");
    // Without a view in the URL both views stay hidden until the page derives one.
    await waitFor(() => expect(importPanel).toBeVisible());
    const textarea = within(importPanel).getByRole("textbox", { name: /kịch bản|script/i });
    await user.type(textarea, "SCENE 1: Dock at night");

    await user.click(screen.getByRole("button", { name: "Quay lại kịch bản" }));
    await user.click(
      await screen.findByRole("button", { name: "Chỉnh sửa Detective Linh (char_linh)" }),
    );
    const editor = await screen.findByTestId("story-bible-editor-char_linh");
    const traits = within(editor).getByLabelText("Mô tả bổ sung & diễn xuất");
    await user.clear(traits);
    await user.type(traits, "unsaved trait edit");

    await user.click(screen.getByRole("button", { name: "Nhập kịch bản" }));
    expect(within(importPanel).getByRole("textbox", { name: /kịch bản|script/i })).toHaveValue(
      "SCENE 1: Dock at night",
    );
    await user.click(screen.getByRole("button", { name: "Quay lại kịch bản" }));
    expect(
      within(screen.getByTestId("story-bible-editor-char_linh")).getByLabelText(
        "Mô tả bổ sung & diễn xuất",
      ),
    ).toHaveValue("unsaved trait edit");
  });

  it("says blocked shots are explained on the Shot Board when no Story Bible fix applies", async () => {
    stubApi(({ pathname }) =>
      pathname === "/api/v1/projects/project-1/story-bible"
        ? { status: 200, body: [bibleEntries[0]] }
        : pathname === "/api/v1/projects/project-1/shots"
          ? {
              status: 200,
              body: [
                shotFixture({
                  id: "shot-1",
                  generation_state: "blocked_reference",
                  subject_codes: ["char_linh"],
                  lint_report: [
                    {
                      code: "CAMERA_MOTION_CONFLICT",
                      severity: "blocker",
                      message: "Conflicting camera motion.",
                      field: "camera_motion",
                    },
                  ],
                }),
              ],
            }
          : undefined,
    );
    mount();

    const next = await screen.findByTestId("script-studio-next-step");
    expect(next).toHaveTextContent(
      "1 shot đang bị chặn; xem chi tiết nguyên nhân trên stage Shot.",
    );
    expect(screen.queryByTestId("story-bible-attention")).toBeNull();
  });

  it("keeps a pasted script when the admin token changes", async () => {
    stubApi(({ pathname }) =>
      pathname === "/api/v1/projects/project-1/story-bible" ? { status: 200, body: [] } : undefined,
    );
    const user = userEvent.setup();
    mount("script");
    const script = await screen.findByLabelText("Nội dung kịch bản");
    await user.click(script);
    await user.paste("INT. OFFICE - NIGHT\nLinh studies the case file.");
    expect(script).toHaveValue("INT. OFFICE - NIGHT\nLinh studies the case file.");

    act(() => useSessionStore.getState().setAdminToken("another-token"));
    // The form is the same element with the same text: only mutation results are reset.
    expect(screen.getByLabelText("Nội dung kịch bản")).toBe(script);
    expect(script).toHaveValue("INT. OFFICE - NIGHT\nLinh studies the case file.");
  });

  it("asks for confirmation before closing StoryBibleEditor with unsaved edits, and keeps edits if cancelled", async () => {
    stubApi(({ pathname }) =>
      pathname === "/api/v1/projects/project-1/story-bible"
        ? { status: 200, body: [bibleEntries[0]] }
        : undefined,
    );
    const user = userEvent.setup();
    const onDirtyChange = vi.fn();
    mount("script", onDirtyChange);

    const panel = await screen.findByTestId("story-bible-panel");
    const editButton = within(
      await within(panel).findByTestId("story-bible-entry-char_linh"),
    ).getByRole("button", { name: "Chỉnh sửa Detective Linh (char_linh)" });
    await user.click(editButton);

    const editor = within(panel).getByTestId("story-bible-editor-char_linh");
    expect(editor).toBeVisible();

    const nameInput = within(editor).getByLabelText(/^Tên hiển thị/);
    await user.type(nameInput, " Modified");
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    // Clicking Cancel while dirty triggers the confirmation dialog
    const cancelButton = within(editor).getByRole("button", { name: "Hủy" });
    await user.click(cancelButton);

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Bỏ thay đổi chưa lưu?");
    expect(within(panel).getByTestId("story-bible-editor-char_linh")).toBeInTheDocument();

    // Clicking "Tiếp tục chỉnh sửa" keeps the editor open with modified value
    const keepButton = within(dialog).getByRole("button", { name: "Tiếp tục chỉnh sửa" });
    await user.click(keepButton);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(nameInput).toHaveValue("Detective Linh Modified");

    // Clicking Cancel and then "Bỏ thay đổi" closes the editor
    await user.click(cancelButton);
    const dialogAgain = await screen.findByRole("alertdialog");
    const discardButton = within(dialogAgain).getByRole("button", { name: "Bỏ thay đổi" });
    await user.click(discardButton);

    expect(within(panel).queryByTestId("story-bible-editor-char_linh")).not.toBeInTheDocument();
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });

  it("reports dirty state when typing script in ScriptImportPanel and cleans it on successful import", async () => {
    stubApi(({ method, pathname }) => {
      if (method === "POST" && pathname === "/api/v1/projects/project-1/scripts/import") {
        return {
          status: 201,
          body: {
            script_revision_id: "scr_rev02",
            version_number: 2,
            raw_content_preserved: true,
            diff_summary: "Parsed 1 scene and 2 shots.",
            detected_characters: 1,
            detected_locations: 1,
            detected_scenes: 1,
            generated_shots: 2,
            warnings: [],
          },
        };
      }
      return undefined;
    });
    const user = userEvent.setup();
    const onDirtyChange = vi.fn();
    mount("import", onDirtyChange);

    const textarea = await screen.findByPlaceholderText("Dán kịch bản vào đây...");
    await user.type(textarea, "SCENE 1: Neon Alley - Night");
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));

    const submitButton = screen.getByRole("button", {
      name: "Lưu bản thảo revision & phân tích",
    });
    await user.click(submitButton);

    await screen.findByText(/Đã nhập revision kịch bản/);
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));

    // F-001 regression: editing again while import result is still displayed must trigger dirty
    await user.type(textarea, "\nSHOT 3: Additional edited line");
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));
  });

  it("resets dirty state on successful StoryBibleEntry update and closes cleanly without discard dialog", async () => {
    stubApi(({ method, pathname, body }) => {
      if (pathname === "/api/v1/projects/project-1/story-bible") {
        if (method === "GET") {
          return { status: 200, body: [bibleEntries[0]] };
        }
        if (method === "POST") {
          return {
            status: 200,
            body: {
              ...(body as Record<string, unknown>),
              id: "sbe_updated_1",
            },
          };
        }
      }
      return undefined;
    });
    const user = userEvent.setup();
    const onDirtyChange = vi.fn();
    mount("script", onDirtyChange);

    const panel = await screen.findByTestId("story-bible-panel");
    const editButton = within(
      await within(panel).findByTestId("story-bible-entry-char_linh"),
    ).getByRole("button", { name: "Chỉnh sửa Detective Linh (char_linh)" });
    await user.click(editButton);

    const editor = within(panel).getByTestId("story-bible-editor-char_linh");
    const nameInput = within(editor).getByLabelText(/^Tên hiển thị/);
    await user.type(nameInput, " Modified");
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true));

    // Save changes
    const saveButton = within(editor).getByRole("button", { name: "Lưu mục" });
    await user.click(saveButton);

    // Form baseline is reset in an effect after the success result renders.
    await screen.findByTestId("story-bible-upsert-result");
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));

    // Clicking Cancel or Close now should close immediately without a discard confirmation dialog
    const cancelButton = within(editor).getByRole("button", { name: "Hủy" });
    await user.click(cancelButton);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(within(panel).queryByTestId("story-bible-editor-char_linh")).not.toBeInTheDocument();
  });

  it("tracks manualAssetId in StoryBibleEditor as dirty state", async () => {
    stubApi(({ pathname }) =>
      pathname === "/api/v1/projects/project-1/story-bible"
        ? { status: 200, body: [bibleEntries[0]] }
        : undefined,
    );
    const user = userEvent.setup();
    const onDirtyChange = vi.fn();
    mount("script", onDirtyChange);

    const panel = await screen.findByTestId("story-bible-panel");
    const editButton = within(
      await within(panel).findByTestId("story-bible-entry-char_linh"),
    ).getByRole("button", { name: "Chỉnh sửa Detective Linh (char_linh)" });
    await user.click(editButton);

    const editor = within(panel).getByTestId("story-bible-editor-char_linh");
    const assetIdInput = within(editor).getByPlaceholderText("ast_...");
    await user.type(assetIdInput, "ast_custom_ref");
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);

    // Cancel now asks for confirmation because manualAssetId is dirty
    const cancelButton = within(editor).getByRole("button", { name: "Hủy" });
    await user.click(cancelButton);

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Bỏ thay đổi chưa lưu?");
    const keepButton = within(dialog).getByRole("button", { name: "Tiếp tục chỉnh sửa" });
    await user.click(keepButton);

    // Clearing manualAssetId returns dirty state to false
    await user.clear(assetIdInput);
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });
});

describe("Character DNA in the Story Bible", () => {
  const conan: StoryBibleEntry = {
    id: "bib_conan",
    entry_type: "character",
    code_name: "char_conan",
    display_name: "Conan Edogawa",
    immutable_traits: "face: round child face; eyes: large blue eyes; acting: calm, observant",
    mutable_attributes: {
      current_outfit: "blue blazer, red bow tie",
      dna: { face: "round child face", eyes: "large blue eyes" },
    },
    reference_asset_ids: [],
    requires_reference_lock: false,
  };

  it("shows the DNA on the card, edits it field by field and saves the compiled identity", async () => {
    const user = userEvent.setup();
    const requests = stubApi(({ method, pathname }) => {
      if (method === "GET" && pathname === "/api/v1/projects/project-1/story-bible") {
        return { status: 200, body: [conan] };
      }
      if (method === "POST" && pathname === "/api/v1/projects/project-1/story-bible") {
        return {
          status: 201,
          body: { id: "bib_conan", code_name: "char_conan", status: "recompiled_downstream_shots" },
        };
      }
      return undefined;
    });
    mount("script");

    const card = await screen.findByTestId("story-bible-entry-char_conan");
    expect(within(card).getByTestId("story-bible-dna-char_conan")).toHaveTextContent(
      "DNA cơ bản 2/7",
    );
    // The card shows the free description, not the compiled "face: …; eyes: …" text.
    expect(card).toHaveTextContent("acting: calm, observant");
    expect(card).not.toHaveTextContent("face: round child face");

    await user.click(
      within(card).getByRole("button", { name: "Chỉnh sửa Conan Edogawa (char_conan)" }),
    );
    const editor = screen.getByTestId("story-bible-editor-char_conan");
    const panel = within(editor).getByTestId("character-dna-panel");
    expect(within(panel).getByTestId("character-dna-completeness")).toHaveTextContent("2/7");
    expect(within(panel).getByLabelText("Mắt")).toHaveValue("large blue eyes");
    expect(within(editor).getByLabelText("Mô tả bổ sung & diễn xuất")).toHaveValue(
      "acting: calm, observant",
    );

    await user.type(
      within(panel).getByLabelText("Phụ kiện nhận diện"),
      "large round black-rimmed glasses",
    );
    expect(within(panel).getByTestId("character-dna-completeness")).toHaveTextContent("3/7");
    expect(within(panel).getByTestId("character-dna-preview")).toHaveTextContent(
      "face: round child face; eyes: large blue eyes; " +
        "signature detail: large round black-rimmed glasses; acting: calm, observant",
    );

    await user.click(within(editor).getByRole("button", { name: "Lưu mục" }));
    await within(editor).findByTestId("story-bible-upsert-result");
    const upsert = requests.find(
      (req) => req.method === "POST" && req.pathname === "/api/v1/projects/project-1/story-bible",
    );
    expect(upsert?.body).toMatchObject({
      immutable_traits:
        "face: round child face; eyes: large blue eyes; " +
        "signature detail: large round black-rimmed glasses; acting: calm, observant",
      mutable_attributes: {
        current_outfit: "blue blazer, red bow tie",
        dna: {
          face: "round child face",
          eyes: "large blue eyes",
          signature_detail: "large round black-rimmed glasses",
        },
      },
    });
  });
});
