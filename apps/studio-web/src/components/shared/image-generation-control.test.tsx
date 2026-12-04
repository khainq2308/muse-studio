import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImageGenerationControl } from "@/components/shared/image-generation-control";
import type { ReferenceImageJob } from "@/entities/reference-image/state";

function job(overrides: Partial<ReferenceImageJob>): ReferenceImageJob {
  return {
    id: "rij_1",
    target_kind: "bible_entry",
    target_id: "bib_1",
    batch_id: null,
    state: "queued",
    connection_id: "conn_gw",
    model_id: "muse-image",
    aspect_ratio: "16:9",
    prompt: "p",
    reference_asset_ids: [],
    external_task_id: null,
    result_asset_id: null,
    error_message: null,
    question: null,
    stale: false,
    created_at: "2026-10-27T00:00:00Z",
    finished_at: null,
    ...overrides,
  };
}

const CONNECTIONS = [
  { id: "conn_a", name: "Gateway A" },
  { id: "conn_b", name: "Gateway B" },
];

function renderControl(props: Partial<Parameters<typeof ImageGenerationControl>[0]> = {}) {
  const onStart = vi.fn();
  const view = render(
    <ImageGenerationControl
      projectId="proj_1"
      buttonLabel="Generate reference image"
      confirmTitle="Generate Conan"
      summary="Draws Conan from the Story Bible."
      connections={CONNECTIONS}
      defaultModel="muse-image"
      isStarting={false}
      job={undefined}
      onStart={onStart}
      {...props}
    />,
  );
  return { onStart, ...view };
}

afterEach(cleanup);

describe("ImageGenerationControl", () => {
  it("confirms the cost and starts with the preferred connection and the typed model", async () => {
    const user = userEvent.setup();
    const { onStart } = renderControl({ preferredConnectionId: "conn_b" });
    await user.click(screen.getByRole("button", { name: "Generate reference image" }));

    const dialog = screen.getByRole("alertdialog", { name: "Generate Conan" });
    expect(dialog).toHaveTextContent("Draws Conan from the Story Bible.");
    expect(dialog).toHaveTextContent(/tốn 1 lượt ảnh/);
    expect(screen.getByLabelText("Kết nối")).toHaveValue("conn_b");
    const model = screen.getByLabelText("Model ảnh");
    await user.clear(model);
    await user.type(model, "muse-image-hd");
    await user.click(screen.getByRole("button", { name: "Tạo ảnh" }));
    expect(onStart).toHaveBeenCalledWith("conn_b", "muse-image-hd");
  });

  it("is unavailable without an image connection or with a blocking reason", () => {
    const { rerender } = renderControl({ connections: [] });
    expect(screen.getByRole("button", { name: "Generate reference image" })).toBeDisabled();
    expect(screen.getByText(/Cần một kết nối muse2api đang bật/)).toBeInTheDocument();

    rerender(
      <ImageGenerationControl
        projectId="proj_1"
        buttonLabel="Generate reference image"
        confirmTitle="t"
        summary="s"
        connections={CONNECTIONS}
        defaultModel="muse-image"
        disabledReason="Chained shots take their first frame from the previous shot."
        isStarting={false}
        job={undefined}
        onStart={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Generate reference image" })).toBeDisabled();
    expect(screen.getByText(/previous shot/)).toBeInTheDocument();
  });

  it("reports the job state and blocks a second start while it runs", () => {
    const { rerender } = renderControl({ job: job({ state: "running" }) });
    expect(screen.getByRole("status")).toHaveTextContent(/Đang tạo ảnh/);
    expect(screen.getByRole("button", { name: "Generate reference image" })).toBeDisabled();

    const props = {
      buttonLabel: "Generate reference image",
      confirmTitle: "t",
      summary: "s",
      connections: CONNECTIONS,
      defaultModel: "muse-image",
      isStarting: false,
      onStart: vi.fn(),
    };
    rerender(
      <ImageGenerationControl
        projectId="proj_1"
        {...props}
        job={job({ state: "succeeded", result_asset_id: "ast_9" })}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Đã tạo ảnh xong.");
    expect(screen.getByRole("button", { name: "Generate reference image" })).toBeEnabled();

    rerender(
      <ImageGenerationControl
        projectId="proj_1"
        {...props}
        job={job({ state: "failed", error_message: "[invalid_request] blocked" })}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("[invalid_request] blocked");

    rerender(
      <ImageGenerationControl
        projectId="proj_1"
        {...props}
        job={job({ state: "running", stale: true })}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(/không còn báo tiến độ/);
  });

  it("says under a failure that the image the target has is kept", () => {
    renderControl({
      job: job({ state: "failed", error_message: "render did not start" }),
      failureNote: "The shot keeps its current first frame.",
    });
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("render did not start");
    expect(alert).toHaveTextContent("The shot keeps its current first frame.");
  });

  it("keeps the confirmation open with the error when the start fails", async () => {
    const user = userEvent.setup();
    const { rerender, onStart } = renderControl();
    await user.click(screen.getByRole("button", { name: "Generate reference image" }));
    await user.click(screen.getByRole("button", { name: "Tạo ảnh" }));
    expect(onStart).toHaveBeenCalledTimes(1);
    rerender(
      <ImageGenerationControl
        projectId="proj_1"
        buttonLabel="Generate reference image"
        confirmTitle="Generate Conan"
        summary="s"
        connections={CONNECTIONS}
        defaultModel="muse-image"
        isStarting={false}
        startError="Could not generate: connection disabled"
        job={undefined}
        onStart={onStart}
      />,
    );
    expect(screen.getByRole("alertdialog")).toHaveTextContent("connection disabled");
  });

  it("turns a question from the image model into choices instead of a bare error", async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    const failed = job({
      state: "failed",
      error_message: "asked",
      question: { kind: "question", text: "Which pose?", options: ["Standing"] },
    });
    renderControl({ job: failed, onRetry });
    await user.click(screen.getByRole("button", { name: "Standing" }));
    expect(onRetry).toHaveBeenLastCalledWith(failed, "Standing");
    await user.type(screen.getByLabelText("Chỉ dẫn cho lần thử lại"), "full body, arms down");
    await user.click(screen.getByRole("button", { name: "Thử lại với chỉ dẫn" }));
    expect(onRetry).toHaveBeenLastCalledWith(failed, "full body, arms down");
    await user.click(screen.getByRole("button", { name: "Thử lại như cũ" }));
    expect(onRetry).toHaveBeenLastCalledWith(failed, null);
  });
});
