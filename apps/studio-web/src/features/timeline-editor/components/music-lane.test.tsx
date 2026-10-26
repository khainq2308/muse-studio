import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useAudioDurationStore } from "@/features/timeline-editor/audio-duration-store";
import { musicLaneHeight, type AudioTrackDraft } from "@/features/timeline-editor/audio-tracks";
import { MusicLane } from "@/features/timeline-editor/components/music-lane";

const track = (overrides: Partial<AudioTrackDraft> = {}): AudioTrackDraft => ({
  key: "t1",
  trackType: "music",
  name: "theme.wav",
  assetId: "ast_theme",
  volume: 0.8,
  fadeInSeconds: 0.5,
  fadeOutSeconds: 1,
  muted: false,
  ...overrides,
});

afterEach(() => {
  cleanup();
  useAudioDurationStore.setState({ byAssetId: {} });
});

describe("MusicLane", () => {
  it("spans the whole sequence and marks loop points once the file length is known", () => {
    render(<MusicLane tracks={[track()]} totalSeconds={10} pixelsPerSecond={20} widthPx={200} />);
    const lane = screen.getByTestId("timeline-music-lane");
    expect(lane).toHaveStyle({ width: "200px" });
    expect(screen.queryAllByTestId("timeline-music-loop")).toHaveLength(0);

    act(() => useAudioDurationStore.getState().set("ast_theme", 4));
    const marks = screen.getAllByTestId("timeline-music-loop");
    expect(marks.map((mark) => mark.style.left)).toEqual(["80px", "160px"]);
    expect(screen.getByTestId("timeline-music-track")).toHaveTextContent("lặp ×3");
  });

  it("shows muted and file-less tracks as such, one row per track", () => {
    render(
      <MusicLane
        tracks={[track({ muted: true }), track({ key: "t2", assetId: null, name: "VO" })]}
        totalSeconds={10}
        pixelsPerSecond={20}
        widthPx={200}
      />,
    );
    const [muted, empty] = screen.getAllByTestId("timeline-music-track");
    expect(muted).toHaveAttribute("data-muted", "true");
    expect(muted).toHaveTextContent("tắt tiếng");
    expect(empty).toHaveTextContent("chưa có file âm thanh");
    expect(musicLaneHeight(2)).toBe(68);
  });
});
