import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ImageJobList } from "@/features/queue-monitor/components/image-job-list";
import type { ReferenceImageJob } from "@/entities/reference-image/state";
import type { ProjectShot } from "@/entities/shot/api";
import type { StoryBibleEntity } from "@/entities/story-bible/api";

function job(id: string, overrides: Partial<ReferenceImageJob>): ReferenceImageJob {
  return {
    id,
    target_kind: "shot_first_frame",
    target_id: "shot-1",
    batch_id: null,
    state: "queued",
    connection_id: "conn",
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

afterEach(() => cleanup());

describe("ImageJobList", () => {
  it("names jobs by shot or Story Bible entry and lists running ones first", () => {
    const shots = new Map([
      ["shot-1", { id: "shot-1", sequence_index: 4, title: "Kenji chào khách" } as ProjectShot],
    ]);
    const entries = new Map([
      ["bib-1", { id: "bib-1", display_name: "Conan Edogawa" } as StoryBibleEntity],
    ]);
    render(
      <ImageJobList
        jobs={[
          job("done", { target_kind: "bible_entry", target_id: "bib-1", state: "succeeded" }),
          job("asked", {
            target_id: "shot-2",
            state: "failed",
            question: { kind: "question", text: "Wider?", options: [] },
          }),
          job("run", { state: "running" }),
        ]}
        shots={shots}
        entries={entries}
      />,
    );
    const rows = within(screen.getByTestId("image-job-list")).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("Shot 4 · Kenji chào khách");
    expect(rows[0]).toHaveTextContent("Khung đầu · đang vẽ");
    expect(rows[1]).toHaveTextContent("Conan Edogawa");
    expect(rows[1]).toHaveTextContent("Ảnh tham chiếu · xong");
    expect(rows[2]).toHaveTextContent("model hỏi lại");
  });

  it("shows only the newest finished job of each target", () => {
    render(
      <ImageJobList
        jobs={[
          job("newest", { state: "failed", error_message: "declined again" }),
          job("older", { state: "failed", error_message: "declined" }),
        ]}
        shots={new Map()}
        entries={new Map()}
      />,
    );
    expect(within(screen.getByTestId("image-job-list")).getAllByRole("listitem")).toHaveLength(1);
  });

  it("says a failed first frame kept the shot's current one, without calling the shot broken", () => {
    const shots = new Map([
      [
        "shot-1",
        {
          id: "shot-1",
          sequence_index: 6,
          title: "Chào đón",
          first_frame_asset_id: "ast-drawn",
        } as ProjectShot,
      ],
      ["shot-2", { id: "shot-2", sequence_index: 11, title: "Khay trà" } as ProjectShot],
    ]);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ImageJobList
          jobs={[
            job("replaced", { state: "failed", error_message: "render did not start" }),
            job("still-missing", {
              target_id: "shot-2",
              state: "failed",
              error_message: "reference 3 was not added",
            }),
          ]}
          shots={shots}
          entries={new Map()}
        />
      </QueryClientProvider>,
    );
    const [replaced, missing] = within(screen.getByTestId("image-job-list")).getAllByRole(
      "listitem",
    );
    expect(replaced).toHaveTextContent("Khung đầu · lỗi · giữ khung đầu hiện có");
    const kept = within(replaced!).getByText("lỗi · giữ khung đầu hiện có");
    expect(kept).toHaveClass("text-warning");
    expect(kept).not.toHaveClass("text-destructive");
    expect(kept).toHaveAttribute("title", "render did not start");
    expect(missing).toHaveTextContent("Khung đầu · lỗi");
    expect(within(missing!).getByText("lỗi")).toHaveClass("text-destructive");
  });
});
