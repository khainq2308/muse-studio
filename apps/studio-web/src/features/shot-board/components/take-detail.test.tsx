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
