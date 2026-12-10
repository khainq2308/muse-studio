import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TakeDetail } from "@/features/shot-board/components/take-strip";
import type { ShotTake } from "@/features/shot-board/takes";

afterEach(cleanup);

const TAKE = {
  id: "take-1",
  take_number: 1,
  is_selected: true,
  continuity_flagged: false,
  created_at: "2026-10-27T00:00:00Z",
} as unknown as ShotTake;

function fakeVideo() {
  const video = document.createElement("video");
  let paused = true;
  Object.defineProperty(video, "paused", { get: () => paused });
  Object.defineProperty(video, "duration", { value: 5 });
  video.play = vi.fn(async () => {
    paused = false;
    video.dispatchEvent(new Event("play"));
  });
  video.pause = vi.fn(() => {
    paused = true;
    video.dispatchEvent(new Event("pause"));
  });
  return video;
}

function renderDetail(props: Partial<Parameters<typeof TakeDetail>[0]> = {}) {
  const onTogglePreview = vi.fn();
  render(
    <TakeDetail
      take={TAKE}
      previewOpen={false}
      busy={false}
      actionsEnabled
      onTogglePreview={onTogglePreview}
      onSelect={vi.fn()}
      onFlag={vi.fn()}
      onClearFlag={vi.fn()}
      durationSeconds={5}
      fps={24}
      {...props}
    />,
  );
  return onTogglePreview;
}

describe("TakeDetail transport", () => {
  it("opens the preview from its one play button", () => {
    const onTogglePreview = renderDetail();
    fireEvent.click(screen.getByRole("button", { name: "Xem trước Take 1" }));
    expect(onTogglePreview).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("slider")).toBeNull();
  });

  it("drives the playing video: pause/play, seek and stop back to the still", async () => {
    const video = fakeVideo();
    const onTogglePreview = renderDetail({ previewOpen: true, video });
    await act(async () => {
      await video.play();
    });
    fireEvent.click(screen.getByRole("button", { name: "Tạm dừng Take 1" }));
    expect(video.pause).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Phát Take 1" })).toBeInTheDocument();

    fireEvent.change(screen.getByRole("slider", { name: "Tua Take 1" }), {
      target: { value: "2.5" },
    });
    expect(video.currentTime).toBe(2.5);

    fireEvent.click(screen.getByRole("button", { name: "Ẩn Take 1" }));
    expect(onTogglePreview).toHaveBeenCalledTimes(1);
  });
});

describe("TakeDetail seam", () => {
  it("names whether the take starts from its first frame, with the score in the tooltip", () => {
    renderDetail({ take: { ...TAKE, seam_similarity: 0.62, seam_verdict: "match" } });
    const badge = screen.getByTestId("take-seam-badge");
    expect(badge).toHaveTextContent("Khớp khung đầu");
    expect(badge.parentElement).toHaveAttribute("title", expect.stringContaining("0.62"));
    cleanup();

    renderDetail({ take: { ...TAKE, seam_similarity: 0.12, seam_verdict: "drift" } });
    expect(screen.getByTestId("take-seam-badge")).toHaveTextContent("Không bắt đầu từ khung đầu");
    expect(screen.getByTestId("take-seam-badge")).toHaveClass("text-destructive");
  });

  it("shows no badge for an unmeasured take and offers the free check in the info popover", () => {
    const onCheckSeam = vi.fn();
    renderDetail({
      take: { ...TAKE, seam_similarity: null, seam_verdict: null },
      onCheckSeam,
      seamError: "Take này không được sinh từ khung đầu.",
    });
    expect(screen.queryByTestId("take-seam-badge")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Thông tin Take 1" }));
    const info = screen.getByTestId("take-seam-info");
    expect(info).toHaveTextContent("Chưa đo.");
    expect(info).toHaveTextContent("không tốn lượt");
    fireEvent.click(screen.getByRole("button", { name: /Kiểm tra mối nối/ }));
    expect(onCheckSeam).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert")).toHaveTextContent("không được sinh từ khung đầu");
  });
});

describe("TakeDetail clip check", () => {
  it("shows the worst sample and its issues, and starts a new check", () => {
    const onCheckClip = vi.fn();
    renderDetail({
      take: {
        ...TAKE,
        clip_check: {
          state: "done",
          method: "reference",
          verdict: "review",
          issues: ["4.5s: Hana khác ảnh tham chiếu (looks like a man)"],
          worst_time: 4.5,
          samples: [],
        },
      },
      onCheckClip,
    });
    expect(screen.getByTestId("take-clip-badge")).toHaveTextContent("Cần xem nhân vật");
    fireEvent.click(screen.getByRole("button", { name: "Thông tin Take 1" }));
    const info = screen.getByTestId("take-clip-info");
    expect(info).toHaveTextContent("Tệ nhất ở 4.5s");
    expect(screen.getByTestId("take-clip-issues")).toHaveTextContent("Hana khác ảnh tham chiếu");
    fireEvent.click(screen.getByRole("button", { name: /Kiểm tra lại/ }));
    expect(onCheckClip).toHaveBeenCalledTimes(1);
  });

  it("waits while a check runs and explains why it cannot start", () => {
    renderDetail({
      take: { ...TAKE, clip_check: { state: "running", issues: [], samples: [] } },
      onCheckClip: vi.fn(),
    });
    fireEvent.click(screen.getByRole("button", { name: "Thông tin Take 1" }));
    expect(screen.getByTestId("take-clip-info")).toHaveTextContent("Đang kiểm tra…");
    expect(screen.getByRole("button", { name: /Kiểm tra lại/ })).toBeDisabled();
    cleanup();

    renderDetail({
      onCheckClip: vi.fn(),
      clipDisabledReason: "Chọn connection muse2api để kiểm tra.",
    });
    fireEvent.click(screen.getByRole("button", { name: "Thông tin Take 1" }));
    expect(screen.getByTestId("take-clip-info")).toHaveTextContent("Chưa kiểm tra.");
    expect(screen.getByRole("button", { name: /Kiểm tra nhân vật/ })).toBeDisabled();
  });
});
