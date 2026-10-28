import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AudioTrackDraft } from "@/features/timeline-editor/audio-tracks";
import type { DraftClip } from "@/features/timeline-editor/clip-draft";
import { SequencePlayer } from "@/features/timeline-editor/components/sequence-player";
import { createPlayheadStore, type PlayheadStore } from "@/features/timeline-editor/playhead-store";
import { buildSequenceClock } from "@/features/timeline-editor/sequence-clock";
import type { SubtitleCue } from "@/features/timeline-editor/subtitles";

function draft(index: number, source: number, overrides: Partial<DraftClip> = {}): DraftClip {
  return {
    key: `clip-${index}`,
    savedPosition: index + 1,
    shotId: `shot-${index + 1}`,
    takeId: `take-${index + 1}`,
    assetId: `video-${index + 1}`,
    firstFrameAssetId: `frame-${index + 1}`,
    lastFrameAssetId: null,
    sourceDurationSeconds: source,
    trimStartSeconds: 0,
    trimEndSeconds: 0,
    transitionType: "hard_cut",
    transitionDurationSeconds: 0,
    gapBeforeSeconds: 0,
    gapSetByUser: false,
    volume: 1,
    fadeInSeconds: 0,
    fadeOutSeconds: 0,
    sourceHasAudio: false,
    ...overrides,
  };
}

const downloadPath = (id: string) => `/api/v1/assets/${id}/download`;
/** Live object URLs and the media type of the Blob each was made for. */
let liveUrls: Map<string, string>;
const liveVideoUrls = () =>
  [...liveUrls.values()].filter((type) => type.startsWith("video/")).length;
const liveAudioUrls = () =>
  [...liveUrls.values()].filter((type) => type.startsWith("audio/")).length;

function track(id: string, overrides: Partial<AudioTrackDraft> = {}): AudioTrackDraft {
  return {
    key: `track-${id}`,
    trackType: "music",
    name: id,
    assetId: id,
    volume: 0.8,
    fadeInSeconds: 0,
    fadeOutSeconds: 0,
    muted: false,
    ...overrides,
  };
}

function audioRequests(): string[] {
  return fetchMock.mock.calls
    .map(([input]) => new URL(String(input)).pathname)
    .filter((path) => /\/assets\/audio-\d+\/download$/.test(path));
}
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

function videoRequests(): string[] {
  return fetchMock.mock.calls
    .map(([input]) => new URL(String(input)).pathname)
    .filter((path) => /\/assets\/video-\d+\/download$/.test(path));
}

function mount(
  clips: DraftClip[],
  options: {
    titleSeconds?: number;
    titleText?: string;
    selectedIndex?: number;
    audioTracks?: AudioTrackDraft[];
    subtitleCues?: SubtitleCue[];
  } = {},
) {
  const clock = buildSequenceClock(clips, { titleSeconds: options.titleSeconds, fps: 24 });
  const playhead: PlayheadStore = createPlayheadStore();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <input aria-label="notes" />
      <SequencePlayer
        clock={clock}
        clips={clips}
        playhead={playhead}
        titleText={options.titleText ?? ""}
        posterFor={(clip) => clip.firstFrameAssetId}
        selectedIndex={options.selectedIndex ?? 0}
        audioTracks={options.audioTracks}
        subtitleCues={options.subtitleCues}
      />
    </QueryClientProvider>,
  );
  const heldVideoBlobs = () =>
    queryClient
      .getQueryCache()
      .findAll({ queryKey: ["asset-media"] })
      .filter((query) => String(query.queryKey[2]).startsWith("video-") && query.state.data).length;
  const heldAudioBlobs = () =>
    queryClient
      .getQueryCache()
      .findAll({ queryKey: ["asset-media"] })
      .filter((query) => String(query.queryKey[2]).startsWith("audio-") && query.state.data).length;
  return { clock, playhead, queryClient, heldVideoBlobs, heldAudioBlobs, unmount: view.unmount };
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  for (let tick = 0; tick < 3; tick += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  }
}

/** Plays in small steps: React applies the loaded media only when each `act` scope ends. */
async function play(ms: number) {
  for (let elapsed = 0; elapsed < ms; elapsed += 100) await advance(Math.min(100, ms - elapsed));
}

const timecode = () => screen.getByTestId("player-timecode").textContent;
const playButton = () => screen.getByTestId("player-play");

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "Date",
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "performance",
    ],
  });
  liveUrls = new Map();
  let next = 0;
  vi.stubGlobal(
    "URL",
    Object.assign(URL, {
      createObjectURL: (blob: Blob) => {
        next += 1;
        const url = `blob:media-${next}`;
        liveUrls.set(url, blob.type);
        return url;
      },
      revokeObjectURL: (url: string) => {
        liveUrls.delete(url);
      },
    }),
  );
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  fetchMock = vi.fn<typeof fetch>(async (input) => {
    const path = new URL(String(input)).pathname;
    if (/\/assets\/video-\d+\/download$/.test(path)) {
      return new Response(new Uint8Array(8), {
        status: 200,
        headers: { "content-type": "video/mp4" },
      });
    }
    if (/\/assets\/audio-\d+\/download$/.test(path)) {
      return new Response(new Uint8Array(8), {
        status: 200,
        headers: { "content-type": "audio/wav" },
      });
    }
    if (/\/assets\/frame-\d+\/download$/.test(path)) {
      return new Response(new Uint8Array(8), {
        status: 200,
        headers: { "content-type": "image/png" },
      });
    }
    throw new Error(`Unexpected request: ${path}`);
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("SequencePlayer memory rule", () => {
  it("requests no video until Play is pressed", async () => {
    // The next clip starts more than 2 s ahead, so it is not prefetched yet.
    mount([draft(0, 4), draft(1, 4)]);
    await advance(1000);

    expect(videoRequests()).toEqual([]);
    expect(screen.queryAllByTestId("sequence-player-video")).toHaveLength(0);
    // The poster (first frame) is a still, which may load.
    expect(fetchMock.mock.calls.map(([input]) => new URL(String(input)).pathname)).toContain(
      downloadPath("frame-1"),
    );

    fireEvent.click(playButton());
    await advance(0);
    expect(videoRequests()).toEqual([downloadPath("video-1")]);
  });

  it("holds at most two clip videos while playing through and releases them all on Show frame", async () => {
    const clips = [
      draft(0, 3),
      draft(1, 3),
      draft(2, 3, { transitionType: "cross_dissolve", transitionDurationSeconds: 1 }),
      draft(3, 3, { gapBeforeSeconds: 2 }),
      draft(4, 3),
    ];
    const { clock, heldVideoBlobs } = mount(clips);
    fireEvent.click(playButton());

    let maxHeld = 0;
    for (let elapsed = 0; elapsed < (clock.totalSeconds + 1) * 1000; elapsed += 100) {
      await advance(100);
      const held = heldVideoBlobs();
      maxHeld = Math.max(maxHeld, held);
      expect(held).toBeLessThanOrEqual(2);
      expect(liveVideoUrls()).toBeLessThanOrEqual(2);
    }
    expect(maxHeld).toBe(2);
    // Every clip was played once, in order, each fetched only when it was needed.
    expect(videoRequests()).toEqual(clips.map((clip) => downloadPath(clip.assetId!)));
    expect(timecode()).toBe("00:00:16:00 / 00:00:16:00");

    fireEvent.click(screen.getByRole("button", { name: "Hiện frame" }));
    await advance(0);
    expect(heldVideoBlobs()).toBe(0);
    expect(liveVideoUrls()).toBe(0);
  });
});

describe("SequencePlayer transport", () => {
  it("toggles with Space, but not while typing or composing with an IME", async () => {
    mount([draft(0, 4)]);
    fireEvent.keyDown(document.body, { key: " ", code: "Space" });
    await advance(0);
    expect(playButton()).toHaveTextContent("Tạm dừng");

    fireEvent.keyDown(document.body, { key: " ", code: "Space" });
    await advance(0);
    expect(playButton()).toHaveTextContent("Phát");

    fireEvent.keyDown(screen.getByLabelText("notes"), { key: " ", code: "Space" });
    fireEvent.keyDown(document.body, { key: " ", code: "Space", isComposing: true });
    fireEvent.keyDown(document.body, { key: " ", code: "Space", keyCode: 229 });
    await advance(0);
    expect(playButton()).toHaveTextContent("Phát");
  });

  it("advances the frame-accurate timecode while playing and steps one frame with the arrows", async () => {
    mount([draft(0, 4)]);
    expect(timecode()).toBe("00:00:00:00 / 00:00:04:00");

    fireEvent.click(playButton());
    await play(1100);
    fireEvent.click(playButton());
    await advance(0);
    // About a second of playback (the first frames wait for the clip to load).
    expect(timecode()).toMatch(/^00:00:(00:2\d|01:0\d) \/ 00:00:04:00$/);

    fireEvent.keyDown(document.body, { key: "ArrowLeft" });
    fireEvent.keyDown(document.body, { key: "ArrowLeft" });
    const afterBack = timecode();
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(afterBack).not.toBe(timecode());
    fireEvent.click(screen.getByRole("button", { name: "Lùi một khung hình" }));
    expect(timecode()).toBe(afterBack);
  });

  it("stops at the end of the timeline and replays from the start", async () => {
    mount([draft(0, 1)]);
    fireEvent.click(playButton());
    await play(2000);
    expect(playButton()).toHaveTextContent("Phát");
    expect(timecode()).toBe("00:00:01:00 / 00:00:01:00");

    fireEvent.click(playButton());
    await advance(0);
    expect(timecode()).toMatch(/^00:00:00:0\d/);
  });
});

describe("SequencePlayer subtitles", () => {
  // Cues already on the sequence timeline (shifted by the title card, like the export).
  const cues: SubtitleCue[] = [
    { start: 1.5, end: 2.5, text: "First line\nsecond line" },
    { start: 3, end: 4, text: "Later" },
  ];

  it("overlays the cue on screen at the playhead, as the MP4 would show it", () => {
    const { playhead } = mount([draft(0, 4)], { titleSeconds: 1.5, subtitleCues: cues });
    expect(screen.queryByTestId("sequence-player-subtitle")).toBeNull();

    act(() => playhead.set(1.6));
    expect(screen.getByTestId("sequence-player-subtitle")).toHaveTextContent(
      "First line second line",
    );

    act(() => playhead.set(2.75));
    expect(screen.queryByTestId("sequence-player-subtitle")).toBeNull();

    act(() => playhead.set(3.5));
    expect(screen.getByTestId("sequence-player-subtitle")).toHaveTextContent("Later");
  });

  it("shows nothing without cues", () => {
    const { playhead } = mount([draft(0, 4)]);
    act(() => playhead.set(1));
    expect(screen.queryByTestId("sequence-player-subtitle")).toBeNull();
  });
});

describe("SequencePlayer picture", () => {
  it("shows the title card text on black before the first clip", async () => {
    mount([draft(0, 2)], { titleSeconds: 1.5, titleText: "Episode 1" });
    expect(screen.getByTestId("sequence-player-stage")).toHaveAttribute("data-kind", "title");
    expect(screen.getByTestId("sequence-player-title")).toHaveTextContent("Episode 1");
    expect(screen.getByText("Xem trước gần đúng — bản xuất là chuẩn")).toBeInTheDocument();
  });

  function videoOpacities() {
    return screen
      .getAllByTestId("sequence-player-video")
      .map((video) => [video.getAttribute("data-clip-index"), Number(video.style.opacity)]);
  }
  const dissolve = () => [
    draft(0, 2),
    draft(1, 2, { transitionType: "cross_dissolve", transitionDurationSeconds: 1 }),
  ];

  it("crossfades the two videos by opacity during a dissolve", async () => {
    const { playhead } = mount(dissolve());
    fireEvent.click(playButton());
    fireEvent.click(playButton());
    act(() => playhead.set(1.5));
    await advance(0);
    expect(videoOpacities()).toEqual([
      ["0", 1],
      ["1", 0.5],
    ]);
  });

  it("cuts instead of crossfading when reduced motion is preferred", async () => {
    vi.stubGlobal(
      "matchMedia",
      (query: string) =>
        ({
          matches: query.includes("reduce"),
          addEventListener: () => {},
          removeEventListener: () => {},
        }) as unknown as MediaQueryList,
    );
    const { playhead } = mount(dissolve());
    fireEvent.click(playButton());
    fireEvent.click(playButton());
    act(() => playhead.set(1.25));
    await advance(0);
    expect(videoOpacities()).toEqual([
      ["0", 1],
      ["1", 0],
    ]);
    act(() => playhead.set(1.75));
    await advance(0);
    expect(videoOpacities()).toEqual([
      ["0", 1],
      ["1", 1],
    ]);
  });

  it("plays one clip limited to its trimmed range", async () => {
    const clips = [draft(0, 3), draft(1, 6, { trimStartSeconds: 1, trimEndSeconds: 3 })];
    mount(clips, { selectedIndex: 1 });
    fireEvent.click(screen.getByRole("button", { name: "Phát clip đã trim" }));
    await advance(0);
    expect(timecode()).toBe("00:00:03:00 / 00:00:05:00");
    expect(screen.getByText("Đang phát clip #2 (đã trim)")).toBeInTheDocument();

    await play(3000);
    // Stopped at the clip's end (3 s + 2 s), having fetched only that clip.
    expect(timecode()).toBe("00:00:05:00 / 00:00:05:00");
    expect(playButton()).toHaveTextContent("Phát");
    expect(videoRequests()).toEqual([downloadPath("video-2")]);
  });
});

describe("SequencePlayer audio", () => {
  it("loads music only on Play, keeps it within the blob budget and releases it on Show frame", async () => {
    const clips = [
      draft(0, 3),
      draft(1, 3),
      draft(2, 3, { transitionType: "cross_dissolve", transitionDurationSeconds: 1 }),
    ];
    const { clock, heldVideoBlobs, heldAudioBlobs } = mount(clips, {
      audioTracks: [
        track("audio-1"),
        track("audio-2", { muted: true }),
        track("x", { assetId: null }),
      ],
    });
    await advance(500);
    expect(audioRequests()).toEqual([]);
    expect(screen.queryAllByTestId("sequence-player-audio")).toHaveLength(0);

    fireEvent.click(playButton());
    for (let elapsed = 0; elapsed < (clock.totalSeconds + 1) * 1000; elapsed += 100) {
      await advance(100);
      // Budget: two clip videos plus one file per unmuted track with a file.
      expect(heldVideoBlobs()).toBeLessThanOrEqual(2);
      expect(heldAudioBlobs()).toBeLessThanOrEqual(1);
      expect(liveVideoUrls() + liveAudioUrls()).toBeLessThanOrEqual(3);
    }
    // The muted track and the track without a file are never fetched; the music only once.
    expect(audioRequests()).toEqual([downloadPath("audio-1")]);
    expect(screen.getAllByTestId("sequence-player-audio")).toHaveLength(1);
    expect(liveAudioUrls()).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: "Hiện frame" }));
    await advance(0);
    expect(heldAudioBlobs()).toBe(0);
    expect(liveAudioUrls()).toBe(0);
    expect(screen.queryAllByTestId("sequence-player-audio")).toHaveLength(0);
  });

  it("revokes the music Blob when the player unmounts while playing", async () => {
    const { heldAudioBlobs, unmount } = mount([draft(0, 4)], { audioTracks: [track("audio-1")] });
    fireEvent.click(playButton());
    await play(1000);
    expect(screen.getByTestId("sequence-player-audio")).toBeInTheDocument();
    expect(liveAudioUrls()).toBe(1);
    unmount();
    await advance(0);
    expect(liveAudioUrls()).toBe(0);
    expect(heldAudioBlobs()).toBe(0);
  });

  it("follows the player: plays with it, pauses with it and applies volume and fades", async () => {
    const playSpy = vi.mocked(HTMLMediaElement.prototype.play);
    mount([draft(0, 4)], { audioTracks: [track("audio-1", { volume: 0.5, fadeInSeconds: 2 })] });
    fireEvent.click(playButton());
    await play(1100);
    const audio = screen.getByTestId("sequence-player-audio") as HTMLAudioElement;
    expect(playSpy.mock.contexts).toContain(audio);
    // About 1 s into a 2 s fade-in at volume 0.5.
    expect(audio.volume).toBeGreaterThan(0.1);
    expect(audio.volume).toBeLessThan(0.4);

    const pauseSpy = vi.mocked(HTMLMediaElement.prototype.pause);
    pauseSpy.mockClear();
    Object.defineProperty(audio, "paused", { configurable: true, value: false });
    fireEvent.click(playButton());
    await advance(0);
    expect(pauseSpy.mock.contexts).toContain(audio);
  });

  it("un-mutes clip video only when the source is known to have audio, at the clip volume", async () => {
    const { playhead } = mount([
      draft(0, 2, { sourceHasAudio: true, volume: 0.5 }),
      draft(1, 2, { sourceHasAudio: null }),
    ]);
    fireEvent.click(playButton());
    fireEvent.click(playButton());
    act(() => playhead.set(0.5));
    await advance(0);
    const [first] = screen.getAllByTestId("sequence-player-video") as HTMLVideoElement[];
    expect(first!.getAttribute("data-clip-index")).toBe("0");
    expect(first!.muted).toBe(false);
    expect(first!.volume).toBeCloseTo(0.5);

    act(() => playhead.set(2.5));
    await advance(0);
    const second = (screen.getAllByTestId("sequence-player-video") as HTMLVideoElement[]).find(
      (video) => video.getAttribute("data-clip-index") === "1",
    );
    expect(second!.muted).toBe(true);
  });
});
