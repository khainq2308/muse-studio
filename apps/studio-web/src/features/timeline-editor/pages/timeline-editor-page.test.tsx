import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TimelineSequence } from "@/features/timeline-editor/api";
import { TimelineEditorPage } from "@/features/timeline-editor/pages/timeline-editor-page";

// Exercises the real hooks, polling policy and API client; only fetch is stubbed.

const NO_TIMELINE = /^(?:Chưa có timeline cho dự án này|No timeline for this project yet)$/;
const ASSEMBLE = /^(?:Ghép timeline|Assemble timeline)$/;
const REASSEMBLE = /^(?:Ghép lại từ các shot|Re-assemble from shots)$/;
const ANY_ASSEMBLE =
  /^(?:Ghép timeline|Assemble timeline|Ghép lại từ các shot|Re-assemble from shots)$/;

const TIMELINE_PATH = "/api/v1/projects/proj-1/timeline";
const ASSEMBLE_PATH = "/api/v1/projects/proj-1/timeline/assemble";
const EXPORTS_PATH = "/api/v1/projects/proj-1/timeline/exports";
const ASSETS_PATH = "/api/v1/projects/proj-1/assets";
const UPLOAD_PATH = "/api/v1/assets/upload";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeTimeline(): TimelineSequence {
  return {
    sequence_id: "seq-1",
    name: "Master Cut v1",
    resolution: "1920x1080",
    fps: 24,
    aspect_ratio: "16:9",
    total_duration_seconds: 5,
    warnings: [
      {
        code: "MISSING_SELECTED_TAKE",
        message: "Shot 2 has no selected take yet.",
        severity: "warning",
        shot_id: "shot-2",
      },
    ],
    manifest: {
      project_id: "proj-1",
      sequence_id: "seq-1",
      resolution: "1920x1080",
      fps: 24,
      aspect_ratio: "16:9",
      total_duration_seconds: 5,
      has_subtitles: false,
      subtitle_format: "srt",
      subtitle_content: "",
      title_card: {},
      video_clips: [
        {
          order_index: 0,
          shot_id: "shot-1",
          take_id: "take-1",
          asset_id: "asset-1",
          start_time_seconds: 0,
          source_duration_seconds: 5,
          trim_start_seconds: 0,
          trim_end_seconds: 0,
          effective_duration_seconds: 5,
          transition_type: "hard_cut",
          transition_duration_seconds: 0,
          fade_in_seconds: 0,
          fade_out_seconds: 0,
          volume: 1,
        },
      ],
      audio_tracks: [],
    },
  } as TimelineSequence;
}

type Clip = TimelineSequence["manifest"]["video_clips"][number];

/** A 13s, three-clip sequence (4s + 5s + 4s), matching the e2e fixture's shape. */
function makeThreeClipTimeline(sequenceId = "seq-1"): TimelineSequence {
  const timeline = makeTimeline();
  const base = timeline.manifest.video_clips[0]!;
  const clip = (index: number, start: number, duration: number): Clip => ({
    ...base,
    order_index: index,
    shot_id: `shot-${index + 1}`,
    take_id: `take-${index + 1}`,
    start_time_seconds: start,
    source_duration_seconds: duration,
    effective_duration_seconds: duration,
  });
  timeline.sequence_id = sequenceId;
  timeline.manifest.sequence_id = sequenceId;
  timeline.total_duration_seconds = 13;
  timeline.manifest.total_duration_seconds = 13;
  timeline.manifest.video_clips = [clip(0, 0, 4), clip(1, 4, 5), clip(2, 9, 4)];
  return timeline;
}

const SHOT_WITH_TAKE = {
  id: "shot-1",
  project_id: "proj-1",
  scene_id: "scene-1",
  sequence_index: 1,
  generation_state: "succeeded",
  duration_seconds: 4,
  selected_take_id: "take-1",
  first_frame_asset_id: null,
  last_frame_asset_id: null,
  location_code: "",
  subject_codes: [],
};

type Handler = (init: RequestInit | undefined) => Response;

/** Routes stubbed fetch calls by "METHOD /path"; unknown routes fail the test loudly. */
function stubApi(routes: Record<string, Handler>) {
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    const key = `${init?.method ?? "GET"} ${url.pathname}`;
    // The take bin and the assemble button read the project's shots, the music editor its audio
    // files. Tests that do not care get one shot with a selected take, so assembling is possible,
    // and no audio files.
    const handler =
      routes[key] ??
      (key === "GET /api/v1/projects/proj-1/shots"
        ? () => json([SHOT_WITH_TAKE])
        : key === "GET /api/v1/projects/proj-1/assets"
          ? () => json([])
          : undefined);
    if (!handler) throw new Error(`Unexpected request: ${key}`);
    return handler(init);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function callsTo(fetchMock: ReturnType<typeof stubApi>, method: string, path: string) {
  return fetchMock.mock.calls.filter(([input, init]) => {
    return (init?.method ?? "GET") === method && new URL(String(input)).pathname === path;
  });
}

function mount() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <TimelineEditorPage projectId="proj-1" />
    </QueryClientProvider>,
  );
  return queryClient;
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  // Let fetch/Response.json promises, query notifications and re-renders settle.
  for (let tick = 0; tick < 3; tick += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  }
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("TimelineEditorPage timeline loading", () => {
  it("renders clips and warnings from GET /timeline", async () => {
    const fetchMock = stubApi({ [`GET ${TIMELINE_PATH}`]: () => json(makeTimeline()) });
    mount();
    await advance(0);

    expect(callsTo(fetchMock, "GET", TIMELINE_PATH)).toHaveLength(1);
    expect(screen.getByText(/Shot: shot-1/i)).toBeInTheDocument();
    expect(screen.getByText(/Shot 2 has no selected take yet/i)).toBeInTheDocument();
    // Export lives in the Deliver stage.
    expect(screen.queryByRole("button", { name: /Export MP4|Xuất MP4/ })).toBeNull();
  });

  it("shows the empty state, not an error, when the timeline returns 404", async () => {
    stubApi({ [`GET ${TIMELINE_PATH}`]: () => json({ detail: "Timeline not found" }, 404) });
    mount();
    await advance(0);

    expect(screen.getByText(NO_TIMELINE)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: ASSEMBLE })).toBeEnabled();
  });

  it("does not offer to assemble while no shot has a selected take", async () => {
    const fetchMock = stubApi({
      [`GET ${TIMELINE_PATH}`]: () => json({ detail: "Timeline not found" }, 404),
      "GET /api/v1/projects/proj-1/shots": () =>
        json([
          { ...SHOT_WITH_TAKE, selected_take_id: null },
          { ...SHOT_WITH_TAKE, id: "shot-2", sequence_index: 2, selected_take_id: null },
        ]),
    });
    mount();
    await advance(0);

    expect(screen.getByTestId("timeline-empty-count")).toHaveTextContent("0/2");
    const button = screen.getByRole("button", { name: ASSEMBLE });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(/Chưa shot nào có take được chọn/);
    fireEvent.click(button);
    expect(callsTo(fetchMock, "POST", ASSEMBLE_PATH)).toHaveLength(0);
  });

  it("shows an auth alert instead of the empty state when the timeline returns 401", async () => {
    stubApi({ [`GET ${TIMELINE_PATH}`]: () => json({ detail: "Unauthorized" }, 401) });
    mount();
    await advance(0);

    expect(screen.getByRole("alert")).toHaveTextContent(
      /Cần có token quản trị để đọc timeline của dự án/i,
    );
    expect(screen.queryByText(NO_TIMELINE)).not.toBeInTheDocument();
  });

  it("shows a load alert instead of the empty state when the timeline returns 500", async () => {
    stubApi({ [`GET ${TIMELINE_PATH}`]: () => json({ detail: "boom" }, 500) });
    mount();
    await advance(0);

    expect(screen.getByRole("alert")).toHaveTextContent(/không thể tải timeline của dự án/i);
    expect(screen.queryByText(NO_TIMELINE)).not.toBeInTheDocument();
  });
});

describe("TimelineEditorPage clip poster frame", () => {
  const download = (id: string) => `/api/v1/assets/${id}/download`;
  const png = () =>
    new Response(new Uint8Array(8), { status: 200, headers: { "content-type": "image/png" } });

  it("shows each clip's FIRST frame and falls back to the last frame only when it is missing", async () => {
    vi.stubGlobal(
      "URL",
      Object.assign(URL, { createObjectURL: () => "blob:frame", revokeObjectURL: () => {} }),
    );
    const timeline = makeThreeClipTimeline();
    const [one, two, three] = timeline.manifest.video_clips;
    one!.first_frame_asset_id = "first-1";
    one!.last_frame_asset_id = "last-1";
    // An older stored sequence: no first frame persisted yet.
    two!.first_frame_asset_id = null;
    two!.last_frame_asset_id = "last-2";
    three!.first_frame_asset_id = "first-3";
    three!.last_frame_asset_id = null;
    const fetchMock = stubApi({
      [`GET ${TIMELINE_PATH}`]: () => json(timeline),
      [`GET ${download("first-1")}`]: png,
      [`GET ${download("last-1")}`]: png,
      [`GET ${download("first-3")}`]: png,
      [`GET ${download("last-2")}`]: png,
    });
    mount();
    await advance(0);
    await advance(0);

    expect(callsTo(fetchMock, "GET", download("first-1")).length).toBeGreaterThan(0);
    expect(callsTo(fetchMock, "GET", download("last-1"))).toHaveLength(0);
    expect(callsTo(fetchMock, "GET", download("last-2")).length).toBeGreaterThan(0);
    expect(callsTo(fetchMock, "GET", download("first-3")).length).toBeGreaterThan(0);
  });
});

describe("TimelineEditorPage honest sequence view", () => {
  it("says the export audio is silent only when no track and no clip source has sound", async () => {
    const timeline = makeTimeline();
    timeline.manifest.video_clips[0]!.source_has_audio = false;
    stubApi({ [`GET ${TIMELINE_PATH}`]: () => json(timeline) });
    mount();
    await advance(0);

    const audio = screen.getByTestId("timeline-audio-summary");
    expect(audio).toHaveTextContent(/một track âm thanh câm/);
    expect(screen.queryByText(/không render vào MP4|không trộn vào MP4/)).toBeNull();
    expect(screen.getByTestId("timeline-music-lane")).toHaveTextContent("Chưa có track nhạc");
  });

  it("renders no subtitle lane or fake cue when the timeline has no subtitles", async () => {
    stubApi({ [`GET ${TIMELINE_PATH}`]: () => json(makeTimeline()) });
    mount();
    await advance(0);

    expect(screen.queryByTestId("timeline-subtitle-lane")).toBeNull();
    expect(screen.queryByText(/Cue #/)).toBeNull();
    expect(screen.queryByText(/Opening Sequence/)).toBeNull();
  });

  it("renders one honest subtitle lane when subtitles are saved", async () => {
    const timeline = makeThreeClipTimeline();
    timeline.manifest.has_subtitles = true;
    stubApi({ [`GET ${TIMELINE_PATH}`]: () => json(timeline) });
    mount();
    await advance(0);

    const lanes = screen.getAllByTestId("timeline-subtitle-lane");
    expect(lanes).toHaveLength(1);
    expect(lanes[0]).toHaveTextContent("Phụ đề SRT đã lưu · được nhúng vào MP4");
    expect(screen.queryByText(/Cue #/)).toBeNull();
  });

  it("draws each saved cue at its real time, shifted by the title card like the export", async () => {
    const timeline = makeThreeClipTimeline();
    timeline.manifest.has_subtitles = true;
    timeline.manifest.subtitle_format = "srt";
    timeline.manifest.subtitle_content =
      "1\n00:00:01,000 --> 00:00:03,000\nHello harbor\n\n2\n00:00:05,000 --> 00:00:06,500\nBoat leaves\nslowly";
    timeline.manifest.title_card = { text: "Intro", duration_seconds: 2 };
    stubApi({ [`GET ${TIMELINE_PATH}`]: () => json(timeline) });
    mount();
    await advance(0);

    const lane = screen.getByTestId("timeline-subtitle-lane");
    const cues = within(lane).getAllByTestId("timeline-subtitle-cue");
    expect(cues.map((cue) => cue.getAttribute("data-start"))).toEqual(["3", "7"]);
    expect(cues.map((cue) => cue.getAttribute("data-end"))).toEqual(["5", "8.5"]);
    expect(cues[1]).toHaveAccessibleName(/Boat leaves slowly/);
    expect(lane).not.toHaveTextContent(/metadata/i);

    const readout = screen.getByTestId("timeline-subtitle-readout");
    fireEvent.mouseEnter(cues[0]!);
    expect(readout).toHaveTextContent("Hello harbor");
    fireEvent.mouseLeave(cues[0]!);
    act(() => cues[1]!.focus());
    expect(readout).toHaveTextContent("Boat leaves");
    expect(readout).toHaveTextContent("00:00:07");
  });

  it("says how many subtitle blocks could not be read", async () => {
    const timeline = makeThreeClipTimeline();
    timeline.manifest.has_subtitles = true;
    timeline.manifest.subtitle_format = "vtt";
    timeline.manifest.subtitle_content =
      "WEBVTT\n\n00:01.000 --> 00:02.000\nOk\n\nbroken --> line\nNope\n\n00:20.000 --> 00:21.000\nAfter the end";
    stubApi({ [`GET ${TIMELINE_PATH}`]: () => json(timeline) });
    mount();
    await advance(0);

    expect(screen.getAllByTestId("timeline-subtitle-cue")).toHaveLength(1);
    const notes = screen.getByTestId("timeline-subtitle-notes");
    expect(notes).toHaveTextContent("1 khối phụ đề không đọc được");
    expect(notes).toHaveTextContent("1 phụ đề bắt đầu sau khi bản dựng kết thúc");
  });

  it("no longer calls subtitles metadata only", async () => {
    stubApi({ [`GET ${TIMELINE_PATH}`]: () => json(makeThreeClipTimeline()) });
    mount();
    await advance(0);

    const empty = screen.getByTestId("timeline-no-subtitles-lane");
    expect(empty).not.toHaveTextContent(/metadata|burn-in/i);
    expect(empty).toHaveTextContent("Chưa có phụ đề");
  });

  it("derives ruler ticks from the sequence duration", async () => {
    stubApi({ [`GET ${TIMELINE_PATH}`]: () => json(makeThreeClipTimeline()) });
    mount();
    await advance(0);

    const labels = screen.getAllByTestId("timeline-ruler-tick").map((tick) => tick.textContent);
    expect(labels).toEqual([
      "00:00:00",
      "00:00:02",
      "00:00:04",
      "00:00:06",
      "00:00:08",
      "00:00:10",
      "00:00:12",
    ]);
    expect(labels).not.toContain("00:00:25");
    expect(screen.getByText(/Tổng 00:00:13 \(3 clip\)/)).toBeInTheDocument();
  });

  it("shows no fabricated format, color space or monitor data before a timeline exists", async () => {
    stubApi({ [`GET ${TIMELINE_PATH}`]: () => json({ detail: "Timeline not found" }, 404) });
    mount();
    await advance(0);

    expect(screen.queryByText(/Rec\. ?709/i)).toBeNull();
    expect(screen.queryByText(/1920x1080 · 24\s?fps/)).toBeNull();
    expect(screen.queryByText(/^Full$/)).toBeNull();
    expect(screen.queryByRole("button", { name: /zoom/i })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Clip" }));
    expect(screen.getByRole("tabpanel", { name: "Clip" })).toHaveTextContent(
      /Ghép timeline để xem các clip/,
    );
    expect(screen.getByRole("heading", { level: 1, name: /^(?:Dựng|Edit)$/ })).toBeInTheDocument();
    expect(screen.queryByText(/not available yet/i)).toBeNull();
    expect(screen.queryByRole("region", { name: "Chỉnh sửa clip" })).toBeNull();
  });

  it("selects a clip through an accessible toggle button", async () => {
    stubApi({ [`GET ${TIMELINE_PATH}`]: () => json(makeThreeClipTimeline()) });
    mount();
    await advance(0);

    const first = screen.getByRole("button", { name: /Shot: shot-1/ });
    const second = screen.getByRole("button", { name: /Shot: shot-2/ });
    expect(first).toHaveAttribute("type", "button");
    expect(first).toHaveAttribute("aria-pressed", "true");
    expect(second).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(second);

    expect(first).toHaveAttribute("aria-pressed", "false");
    expect(second).toHaveAttribute("aria-pressed", "true");
    const details = screen.getByRole("tabpanel", { name: "Clip" });
    expect(details).toHaveTextContent("take-2");
    expect(details).toHaveTextContent("00:00:04:00");
  });

  it("resets the clip selection when a different sequence is loaded", async () => {
    let current = makeThreeClipTimeline("seq-1");
    stubApi({ [`GET ${TIMELINE_PATH}`]: () => json(current) });
    const queryClient = mount();
    await advance(0);

    fireEvent.click(screen.getByRole("button", { name: /Shot: shot-3/ }));
    expect(screen.getByRole("tabpanel", { name: "Clip" })).toHaveTextContent("take-3");

    current = makeThreeClipTimeline("seq-2");
    await act(async () => {
      await queryClient.invalidateQueries();
    });
    await advance(0);

    expect(screen.getByRole("button", { name: /Shot: shot-1/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("tabpanel", { name: "Clip" })).toHaveTextContent("take-1");
  });
});

describe("TimelineEditorPage inspector", () => {
  it("opens on the Clip tab with a timeline and on the Sequence tab without one", async () => {
    stubApi({ [`GET ${TIMELINE_PATH}`]: () => json(makeThreeClipTimeline()) });
    mount();
    await advance(0);

    expect(screen.getByRole("tab", { name: "Clip" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel", { name: "Clip" })).toBeVisible();
    fireEvent.click(screen.getByRole("tab", { name: "Bản dựng" }));
    expect(screen.getByRole("tabpanel", { name: "Bản dựng" })).toBeVisible();
    expect(screen.getByRole("button", { name: REASSEMBLE })).toBeEnabled();
    cleanup();

    stubApi({ [`GET ${TIMELINE_PATH}`]: () => json({ detail: "Timeline not found" }, 404) });
    mount();
    await advance(0);
    expect(screen.getByRole("tab", { name: "Bản dựng" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("button", { name: ASSEMBLE })).toBeInTheDocument();
  });

  it("keeps typed subtitle cues when switching inspector tabs", async () => {
    stubApi({ [`GET ${TIMELINE_PATH}`]: () => json(makeThreeClipTimeline()) });
    mount();
    await advance(0);

    fireEvent.click(screen.getByRole("tab", { name: "Bản dựng" }));
    fireEvent.change(screen.getByLabelText(/Phụ đề \(nội dung/i), { target: { value: "1\nHi" } });
    fireEvent.click(screen.getByRole("tab", { name: "Clip" }));
    fireEvent.click(screen.getByRole("tab", { name: "Bản dựng" }));
    expect(screen.getByLabelText(/Phụ đề \(nội dung/i)).toHaveValue("1\nHi");
  });
});

describe("TimelineEditorPage assemble", () => {
  it("clamps the cross-dissolve duration to the 3s schema maximum in the request body", async () => {
    const fetchMock = stubApi({
      [`GET ${TIMELINE_PATH}`]: () => json({ detail: "Timeline not found" }, 404),
      [`POST ${ASSEMBLE_PATH}`]: () => json({ detail: "not under test" }, 500),
    });
    mount();
    await advance(0);

    fireEvent.change(screen.getByLabelText("Chuyển cảnh mặc định"), {
      target: { value: "cross_dissolve" },
    });
    const durationInput = screen.getByLabelText("Thời lượng chuyển cảnh (s)");
    expect(durationInput).toHaveAttribute("max", "3");
    expect(durationInput).toHaveAttribute("min", "0");
    fireEvent.change(durationInput, { target: { value: "7" } });
    fireEvent.click(screen.getByRole("button", { name: ANY_ASSEMBLE }));
    await advance(0);

    const [call] = callsTo(fetchMock, "POST", ASSEMBLE_PATH);
    expect(call).toBeDefined();
    const body = JSON.parse(String(call![1]!.body)) as Record<string, unknown>;
    expect(body.default_transition).toBe("cross_dissolve");
    expect(body.transition_duration_seconds).toBe(3);
  });

  it("raises a cross-dissolve duration below the minimum and sends 0 for hard cuts", async () => {
    const fetchMock = stubApi({
      [`GET ${TIMELINE_PATH}`]: () => json({ detail: "Timeline not found" }, 404),
      [`POST ${ASSEMBLE_PATH}`]: () => json({ detail: "not under test" }, 500),
    });
    mount();
    await advance(0);
    const assemble = () => fireEvent.click(screen.getByRole("button", { name: ANY_ASSEMBLE }));

    assemble();
    await advance(0);
    fireEvent.change(screen.getByLabelText("Chuyển cảnh mặc định"), {
      target: { value: "cross_dissolve" },
    });
    fireEvent.change(screen.getByLabelText("Thời lượng chuyển cảnh (s)"), {
      target: { value: "-1" },
    });
    assemble();
    await advance(0);

    const bodies = callsTo(fetchMock, "POST", ASSEMBLE_PATH).map(
      ([, init]) => JSON.parse(String(init!.body)) as Record<string, unknown>,
    );
    expect(bodies.map((body) => body.transition_duration_seconds)).toEqual([0, 0.2]);
  });

  it("surfaces the server validation detail when assemble fails", async () => {
    stubApi({
      [`GET ${TIMELINE_PATH}`]: () => json({ detail: "Timeline not found" }, 404),
      [`POST ${ASSEMBLE_PATH}`]: () => json({ detail: "Project has no shots" }, 422),
    });
    mount();
    await advance(0);

    fireEvent.click(screen.getByRole("button", { name: ANY_ASSEMBLE }));
    await advance(0);

    expect(screen.getByRole("alert")).toHaveTextContent(
      /Không thể ghép timeline: .*Project has no shots/i,
    );
  });
});

describe("TimelineEditorPage audio and subtitle limits", () => {
  it("starts without music tracks and edits subtitles in a multi-line field", async () => {
    const fetchMock = stubApi({
      [`GET ${TIMELINE_PATH}`]: () => json({ detail: "Timeline not found" }, 404),
      [`POST ${ASSEMBLE_PATH}`]: () => json({ detail: "not under test" }, 500),
    });
    mount();
    await advance(0);

    const subtitles = screen.getByLabelText(/Phụ đề \(nội dung/i);
    expect(subtitles.tagName).toBe("TEXTAREA");
    fireEvent.change(subtitles, { target: { value: "1\n00:00:00,000 --> 00:00:02,000\nHi" } });
    fireEvent.click(screen.getByRole("button", { name: ANY_ASSEMBLE }));
    await advance(0);

    const [call] = callsTo(fetchMock, "POST", ASSEMBLE_PATH);
    const body = JSON.parse(String(call![1]!.body)) as Record<string, unknown>;
    expect(body.audio_tracks).toEqual([]);
    expect(body.subtitle_content).toBe("1\n00:00:00,000 --> 00:00:02,000\nHi");
    // The music section replaced the old "metadata only" BGM reservation.
    expect(screen.queryByText(/chỉ metadata/i)).toBeNull();
    expect(screen.getByRole("button", { name: "Thêm track nhạc" })).toBeEnabled();
  });
});

function assembleOut(timeline: TimelineSequence) {
  return {
    ...timeline,
    clip_count: timeline.manifest.video_clips.length,
    audio_track_count: timeline.manifest.audio_tracks.length,
    has_subtitles: timeline.manifest.has_subtitles,
  };
}

type AssembleBody = {
  name: string;
  aspect_ratio: string | null;
  fps: number | null;
  subtitle_content: string;
  subtitle_format: string;
  title_card: Record<string, unknown>;
  audio_tracks: unknown[];
  custom_clips: Array<{
    shot_id: string;
    order_index: number;
    start_time_seconds: number | null;
    source_duration_seconds: number;
    trim_start_seconds: number;
    trim_end_seconds: number;
    transition_type: string;
    transition_duration_seconds: number;
    volume: number;
    fade_in_seconds: number;
    fade_out_seconds: number;
  }>;
};

function assembleBodies(fetchMock: ReturnType<typeof stubApi>): AssembleBody[] {
  return callsTo(fetchMock, "POST", ASSEMBLE_PATH).map(
    ([, init]) => JSON.parse(String(init!.body)) as AssembleBody,
  );
}

/** Mounts with the three-clip timeline; assemble returns `assembleResponse` (default: 201). */
async function mountEditor(
  options: {
    timeline?: TimelineSequence;
    assembleResponse?: () => Response;
    assets?: unknown[];
    upload?: Handler;
  } = {},
) {
  let current = options.timeline ?? makeThreeClipTimeline();
  const fetchMock = stubApi({
    [`GET ${ASSETS_PATH}`]: () => json(options.assets ?? []),
    [`POST ${UPLOAD_PATH}`]: options.upload ?? (() => json({ detail: "not under test" }, 500)),
    [`GET ${TIMELINE_PATH}`]: () => json(current),
    [`POST ${ASSEMBLE_PATH}`]:
      options.assembleResponse ??
      (() => {
        current = makeThreeClipTimeline("seq-2");
        return json(assembleOut(current), 201);
      }),
    [`POST ${EXPORTS_PATH}`]: () => json({ detail: "not under test" }, 500),
  });
  const queryClient = mount();
  await advance(0);
  return { fetchMock, queryClient };
}

function setNumber(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

const saveButton = () => screen.getByRole("button", { name: "Lưu thay đổi" });

describe("TimelineEditorPage clip editing", () => {
  it("saves trims as custom_clips with renumbered order and carried-over settings", async () => {
    const timeline = makeThreeClipTimeline();
    timeline.manifest.title_card = { text: "Opening", duration_seconds: 2 };
    timeline.manifest.audio_tracks = [
      {
        name: "Main Score Track",
        track_type: "music",
        volume: 0.8,
        fade_in_seconds: 0.5,
        fade_out_seconds: 1,
        muted: false,
        asset_id: null,
      },
    ];
    const { fetchMock } = await mountEditor({ timeline });
    expect(screen.getByTestId("clip-edit-status")).toHaveTextContent("Khớp bản đã lưu");
    expect(saveButton()).toBeDisabled();

    setNumber("Trim đầu (s)", "0.5");
    setNumber("Trim cuối (s)", "1");
    expect(screen.getByTestId("clip-effective-duration")).toHaveTextContent("2,5 s trên 4 s nguồn");
    expect(screen.getByTestId("clip-edit-status")).toHaveTextContent("Thay đổi chưa lưu");
    // 11 s of clips after the saved 2 s title card, which opens the sequence.
    expect(screen.getByText(/Nháp · tổng 00:00:13/)).toBeInTheDocument();

    fireEvent.click(saveButton());
    await advance(0);

    const [body] = assembleBodies(fetchMock);
    expect(body).toBeDefined();
    expect(body!.name).toBe("Master Cut v1");
    expect(body!.aspect_ratio).toBe("16:9");
    expect(body!.fps).toBe(24);
    expect(body!.title_card).toEqual({ text: "Opening", duration_seconds: 2 });
    expect(body!.audio_tracks).toEqual([
      {
        track_type: "music",
        name: "Main Score Track",
        asset_id: null,
        volume: 0.8,
        fade_in_seconds: 0.5,
        fade_out_seconds: 1,
        muted: false,
      },
    ]);
    expect(body!.subtitle_content).toBe("");
    expect(body!.custom_clips.map((c) => c.order_index)).toEqual([1, 2, 3]);
    expect(body!.custom_clips[0]).toMatchObject({
      shot_id: "shot-1",
      start_time_seconds: null,
      source_duration_seconds: 4,
      trim_start_seconds: 0.5,
      trim_end_seconds: 1,
      transition_type: "hard_cut",
      transition_duration_seconds: 0,
      volume: 1,
      fade_in_seconds: 0,
      fade_out_seconds: 0,
    });
    expect(body!.custom_clips.map((c) => c.start_time_seconds)).toEqual([null, null, null]);

    // The saved sequence replaces the draft.
    expect(screen.getByTestId("clip-edit-status")).toHaveTextContent("Khớp bản đã lưu");
  });

  it("saves with Cmd/Ctrl+S only when there are valid unsaved edits", async () => {
    const { fetchMock } = await mountEditor();

    // Clean draft: the shortcut is a no-op and the browser default is left alone.
    expect(fireEvent.keyDown(window, { key: "s", ctrlKey: true })).toBe(true);
    await advance(0);
    expect(assembleBodies(fetchMock)).toHaveLength(0);

    setNumber("Trim đầu (s)", "0.5");
    expect(fireEvent.keyDown(window, { key: "s", ctrlKey: true })).toBe(false);
    await advance(0);
    expect(assembleBodies(fetchMock)).toHaveLength(1);
  });

  it("reorders with the inspector buttons and sends moved clips with sequential placement", async () => {
    const timeline = makeThreeClipTimeline();
    // Clip 3 starts after a 2 s gap in the saved sequence.
    timeline.manifest.video_clips[2]!.start_time_seconds = 11;
    const { fetchMock } = await mountEditor({ timeline });

    fireEvent.click(screen.getByRole("button", { name: /Shot: shot-3/ }));
    expect(screen.getByLabelText("Khoảng trống trước clip (s)")).toHaveValue(2);
    expect(screen.getByRole("button", { name: "Chuyển sang phải" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Chuyển sang trái" }));
    fireEvent.click(screen.getByRole("button", { name: "Chuyển sang trái" }));
    expect(screen.getByRole("button", { name: "Chuyển sang trái" })).toBeDisabled();
    expect(screen.getByRole("tabpanel", { name: "Clip" })).toHaveTextContent(
      "#1 / 3 (đã lưu ở #3)",
    );

    const trackOrder = screen
      .getAllByRole("button", { name: /Shot: shot-/ })
      .map((button) => /shot-\d/.exec(button.textContent ?? "")?.[0]);
    expect(trackOrder).toEqual(["shot-3", "shot-1", "shot-2"]);

    fireEvent.click(saveButton());
    await advance(0);

    const [body] = assembleBodies(fetchMock);
    expect(body!.custom_clips.map((c) => [c.shot_id, c.order_index, c.start_time_seconds])).toEqual(
      [
        ["shot-3", 1, null],
        ["shot-1", 2, null],
        ["shot-2", 3, null],
      ],
    );
  });

  it("blocks saving while trims exceed the source duration", async () => {
    const { fetchMock } = await mountEditor();

    setNumber("Trim đầu (s)", "3");
    setNumber("Trim cuối (s)", "1");

    expect(screen.getByText(/chừa lại ít nhất 0.1 s của nguồn 4 s/)).toBeInTheDocument();
    expect(screen.getByText(/1 clip cần sửa trước khi lưu/)).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
    fireEvent.click(saveButton());
    await advance(0);
    expect(assembleBodies(fetchMock)).toHaveLength(0);
  });

  it("forces the first clip to a hard cut and validates later dissolves", async () => {
    const { fetchMock } = await mountEditor();

    expect(screen.getByLabelText("Chuyển cảnh vào")).toBeDisabled();
    expect(screen.getByLabelText("Chuyển cảnh vào")).toHaveValue("hard_cut");
    expect(screen.getByText(/Clip đầu tiên luôn mở bằng cắt thẳng/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Shot: shot-2/ }));
    fireEvent.change(screen.getByLabelText("Chuyển cảnh vào"), {
      target: { value: "cross_dissolve" },
    });
    setNumber("Hoà tan (s)", "4.5");
    expect(screen.getByText(/ngắn hơn clip này và clip trước/)).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();

    setNumber("Hoà tan (s)", "1");
    // Move the dissolving clip to the front: it must be sent as a hard cut.
    fireEvent.click(screen.getByRole("button", { name: "Chuyển sang trái" }));
    fireEvent.click(saveButton());
    await advance(0);

    const [body] = assembleBodies(fetchMock);
    expect(body!.custom_clips[0]).toMatchObject({
      shot_id: "shot-2",
      transition_type: "hard_cut",
      transition_duration_seconds: 0,
    });
  });

  it("sends an explicit start time for a clip with a gap", async () => {
    const { fetchMock } = await mountEditor();

    fireEvent.click(screen.getByRole("button", { name: /Shot: shot-2/ }));
    setNumber("Khoảng trống trước clip (s)", "1.5");
    expect(screen.getByRole("tabpanel", { name: "Clip" })).toHaveTextContent("00:00:05:12");
    fireEvent.click(saveButton());
    await advance(0);

    const [body] = assembleBodies(fetchMock);
    expect(body!.custom_clips.map((c) => c.start_time_seconds)).toEqual([null, 5.5, null]);
  });

  it("requires confirmation before saving would drop saved subtitles", async () => {
    const timeline = makeThreeClipTimeline();
    timeline.manifest.has_subtitles = true;
    const { fetchMock } = await mountEditor({ timeline });

    setNumber("Trim đầu (s)", "1");
    fireEvent.click(saveButton());
    await advance(0);

    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent(/phụ đề đã lưu sẽ bị xoá trừ khi bạn hủy/);
    fireEvent.click(within(dialog).getByRole("button", { name: /cancel|hủy/i }));
    await advance(0);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(assembleBodies(fetchMock)).toHaveLength(0);

    fireEvent.click(saveButton());
    fireEvent.click(screen.getByRole("button", { name: "Lưu không kèm phụ đề" }));
    await advance(0);
    const bodies = assembleBodies(fetchMock);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]!.subtitle_content).toBe("");
  });

  it("keeps re-entered subtitles without asking for confirmation", async () => {
    const timeline = makeThreeClipTimeline();
    timeline.manifest.has_subtitles = true;
    const { fetchMock } = await mountEditor({ timeline });

    fireEvent.change(screen.getByLabelText(/Phụ đề \(nội dung/i), {
      target: { value: "1\n00:00:00,000 --> 00:00:02,000\nHi" },
    });
    setNumber("Trim đầu (s)", "1");
    fireEvent.click(saveButton());
    await advance(0);

    expect(screen.queryByRole("alertdialog")).toBeNull();
    const [body] = assembleBodies(fetchMock);
    expect(body!.subtitle_content).toBe("1\n00:00:00,000 --> 00:00:02,000\nHi");
    expect(body!.subtitle_format).toBe("srt");
  });

  it("carries over server-returned subtitle_content automatically without prompting", async () => {
    const timeline = makeThreeClipTimeline();
    timeline.manifest.has_subtitles = true;
    timeline.manifest.subtitle_format = "vtt";
    timeline.manifest.subtitle_content = "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nSaved line";
    const { fetchMock } = await mountEditor({ timeline });

    setNumber("Trim đầu (s)", "1");
    fireEvent.click(saveButton());
    await advance(0);

    expect(screen.queryByRole("alertdialog")).toBeNull();
    const [body] = assembleBodies(fetchMock);
    expect(body!.subtitle_content).toBe("WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nSaved line");
    expect(body!.subtitle_format).toBe("vtt");
  });

  it("removes a clip after confirmation and discard restores every saved clip", async () => {
    const { fetchMock } = await mountEditor();

    fireEvent.click(screen.getByRole("button", { name: /Shot: shot-2/ }));
    fireEvent.click(screen.getByRole("button", { name: "Gỡ khỏi bản dựng" }));
    fireEvent.click(screen.getByRole("button", { name: /cancel|hủy/i }));
    expect(screen.getAllByTestId("timeline-clip")).toHaveLength(3);

    fireEvent.click(screen.getByRole("button", { name: "Gỡ khỏi bản dựng" }));
    fireEvent.click(screen.getByRole("button", { name: "Gỡ clip" }));
    expect(screen.getAllByTestId("timeline-clip")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: /Shot: shot-2/ })).toBeNull();
    setNumber("Trim cuối (s)", "1");
    expect(screen.getByTestId("clip-edit-status")).toHaveTextContent("Thay đổi chưa lưu");

    fireEvent.click(screen.getByRole("button", { name: "Bỏ thay đổi" }));
    expect(screen.getAllByTestId("timeline-clip")).toHaveLength(3);
    expect(screen.getByTestId("clip-edit-status")).toHaveTextContent("Khớp bản đã lưu");
    expect(screen.getByLabelText("Trim cuối (s)")).toHaveValue(0);
    expect(assembleBodies(fetchMock)).toHaveLength(0);
  });

  it("shows a 422 and points to the clip the server rejected", async () => {
    await mountEditor({
      assembleResponse: () =>
        json({ detail: "custom_clips[1]: take_id không thuộc shot_id đã chọn." }, 422),
    });

    setNumber("Trim đầu (s)", "1");
    fireEvent.click(saveButton());
    await advance(0);

    const alert = screen
      .getAllByRole("alert")
      .find((node) => /không thể lưu thay đổi clip/i.test(node.textContent ?? ""));
    expect(alert).toHaveTextContent(/custom_clips\[1\]: take_id không thuộc shot_id/);
    fireEvent.click(screen.getByRole("button", { name: "Chọn clip #2" }));
    expect(screen.getByRole("tabpanel", { name: "Clip" })).toHaveTextContent(
      "Máy chủ từ chối clip này: take_id không thuộc shot_id đã chọn.",
    );
    expect(screen.getByTestId("clip-edit-status")).toHaveTextContent("Thay đổi chưa lưu");
  });

  it("disables re-assembly and reports unsaved edits to the route while dirty", async () => {
    const onDirtyChange = vi.fn();
    stubApi({ [`GET ${TIMELINE_PATH}`]: () => json(makeThreeClipTimeline()) });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <TimelineEditorPage projectId="proj-1" onDirtyChange={onDirtyChange} />
      </QueryClientProvider>,
    );
    await advance(0);
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);

    setNumber("Trim đầu (s)", "1");
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole("tab", { name: "Bản dựng" }));
    expect(screen.getByRole("button", { name: REASSEMBLE })).toBeDisabled();
    expect(
      screen.getByText(/Lưu hoặc bỏ thay đổi clip trước khi ghép lại|Save or discard clip edits/),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Bỏ thay đổi" }));
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    expect(screen.getByRole("button", { name: REASSEMBLE })).toBeEnabled();
  });

  it("reports unused subtitle text as unsaved work without locking re-assembly", async () => {
    const onDirtyChange = vi.fn();
    stubApi({ [`GET ${TIMELINE_PATH}`]: () => json(makeThreeClipTimeline()) });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <TimelineEditorPage projectId="proj-1" onDirtyChange={onDirtyChange} />
      </QueryClientProvider>,
    );
    await advance(0);
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);

    fireEvent.click(screen.getByRole("tab", { name: "Bản dựng" }));
    const cues = screen.getByRole("textbox", { name: /Phụ đề \(nội dung/ });
    fireEvent.change(cues, { target: { value: "1\n00:00:00,000 --> 00:00:02,000\nHello" } });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    // The clips are untouched: assembling (which uses the subtitles) stays available.
    expect(screen.getByRole("button", { name: REASSEMBLE })).toBeEnabled();
    expect(screen.getByTestId("clip-edit-status")).toHaveTextContent("Khớp bản đã lưu");

    fireEvent.change(cues, { target: { value: "" } });
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });

  it("exposes a keyboard-operable drag handle for every clip", async () => {
    await mountEditor();
    const handles = screen.getAllByRole("button", { name: /^Sắp xếp lại clip \d/ });
    expect(handles).toHaveLength(3);
    expect(handles[0]).toHaveAttribute("aria-roledescription", "sortable");
    expect(handles[0]).toHaveAttribute("tabindex", "0");
  });
});

describe("TimelineEditorPage title card", () => {
  const withTitle = (card: Record<string, unknown>) => {
    const timeline = makeThreeClipTimeline();
    timeline.manifest.title_card = card as TimelineSequence["manifest"]["title_card"];
    timeline.total_duration_seconds = 15;
    timeline.manifest.total_duration_seconds = 15;
    return timeline;
  };

  it("keeps the saved title card when re-assembling from shots", async () => {
    const { fetchMock } = await mountEditor({
      timeline: withTitle({ text: "Opening", duration_seconds: 2 }),
    });

    fireEvent.click(screen.getByRole("tab", { name: "Bản dựng" }));
    expect(screen.getByLabelText("Chữ thẻ tiêu đề")).toHaveValue("Opening");
    expect(screen.getByLabelText("Thời lượng thẻ tiêu đề (s)")).toHaveValue(2);
    fireEvent.click(screen.getByRole("button", { name: REASSEMBLE }));
    await advance(0);

    const [body] = assembleBodies(fetchMock);
    expect(body!.title_card).toEqual({ text: "Opening", duration_seconds: 2 });
  });

  it("sends an edited title card, replacing a saved `title` key, and tracks it as unsaved work", async () => {
    const onDirtyChange = vi.fn();
    let current = withTitle({ title: "Old", duration_seconds: 2, style: "plain" });
    const fetchMock = stubApi({
      [`GET ${TIMELINE_PATH}`]: () => json(current),
      [`POST ${ASSEMBLE_PATH}`]: (init) => {
        const sent = JSON.parse(String(init!.body)) as AssembleBody;
        current = withTitle(sent.title_card);
        current.sequence_id = "seq-2";
        return json(assembleOut(current), 201);
      },
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <TimelineEditorPage projectId="proj-1" onDirtyChange={onDirtyChange} />
      </QueryClientProvider>,
    );
    await advance(0);
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);

    fireEvent.click(screen.getByRole("tab", { name: "Bản dựng" }));
    expect(screen.getByLabelText("Chữ thẻ tiêu đề")).toHaveValue("Old");
    fireEvent.change(screen.getByLabelText("Chữ thẻ tiêu đề"), { target: { value: "Episode 1" } });
    fireEvent.change(screen.getByLabelText("Thời lượng thẻ tiêu đề (s)"), {
      target: { value: "3.5" },
    });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    // The draft sequence now starts with the 3.5 s card: 13 s of clips + 3.5 s.
    expect(screen.getByText(/Nháp · tổng 00:00:16 \(3 clip\)/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: REASSEMBLE }));
    await advance(0);

    expect(assembleBodies(fetchMock)[0]!.title_card).toEqual({
      text: "Episode 1",
      duration_seconds: 3.5,
      style: "plain",
    });
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
  });

  it("validates the title card like the backend and blocks assembling until it is fixed", async () => {
    const { fetchMock } = await mountEditor();
    fireEvent.click(screen.getByRole("tab", { name: "Bản dựng" }));
    const duration = screen.getByLabelText("Thời lượng thẻ tiêu đề (s)");
    expect(duration).toHaveAttribute("min", "0");
    expect(duration).toHaveAttribute("max", "60");

    fireEvent.change(duration, { target: { value: "3" } });
    expect(screen.getByText(/Nhập chữ cho thẻ tiêu đề/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: REASSEMBLE })).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Chữ thẻ tiêu đề"), { target: { value: "Hello" } });
    fireEvent.change(duration, { target: { value: "61" } });
    expect(screen.getByText(/từ 0 đến 60 s/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: REASSEMBLE })).toBeDisabled();

    fireEvent.change(duration, { target: { value: "0" } });
    expect(screen.getByRole("button", { name: REASSEMBLE })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: REASSEMBLE }));
    await advance(0);
    // Text with a zero duration is kept but inactive, like the backend treats it.
    expect(assembleBodies(fetchMock)[0]!.title_card).toEqual({
      text: "Hello",
      duration_seconds: 0,
    });
  });

  it("carries an edited title card with saved clip edits", async () => {
    const { fetchMock } = await mountEditor({
      timeline: withTitle({ text: "Opening", duration_seconds: 2 }),
    });
    fireEvent.click(screen.getByRole("tab", { name: "Bản dựng" }));
    fireEvent.change(screen.getByLabelText("Chữ thẻ tiêu đề"), { target: { value: "Cold open" } });
    fireEvent.click(screen.getByRole("tab", { name: "Clip" }));
    setNumber("Trim đầu (s)", "1");
    fireEvent.click(saveButton());
    await advance(0);

    expect(assembleBodies(fetchMock)[0]!.title_card).toEqual({
      text: "Cold open",
      duration_seconds: 2,
    });
  });
});

describe("TimelineEditorPage playhead", () => {
  it("moves the shared playhead when a clip is picked or the ruler is scrubbed, without loading video", async () => {
    const { fetchMock } = await mountEditor();
    const timecode = () => screen.getByTestId("player-timecode").textContent;
    expect(timecode()).toBe("00:00:00:00 / 00:00:13:00");

    fireEvent.click(screen.getByRole("button", { name: /Shot: shot-2/ }));
    expect(timecode()).toBe("00:00:04:00 / 00:00:13:00");
    const scrubber = screen.getByRole("slider", { name: "Đầu phát" });
    expect(scrubber).toHaveAttribute("aria-valuetext", "00:00:04:00");

    fireEvent.keyDown(scrubber, { key: "ArrowRight" });
    expect(timecode()).toBe("00:00:04:01 / 00:00:13:00");
    fireEvent.keyDown(scrubber, { key: "End" });
    expect(timecode()).toBe("00:00:12:23 / 00:00:13:00");
    fireEvent.keyDown(scrubber, { key: "Home" });
    expect(timecode()).toBe("00:00:00:00 / 00:00:13:00");
    // Pointer seeking (jsdom has no PointerEvent) is covered by e2e/timeline-player.spec.ts.

    await advance(0);
    const videoDownloads = fetchMock.mock.calls.filter(([input]) =>
      /\/assets\/asset-\d+\/download$/.test(new URL(String(input)).pathname),
    );
    expect(videoDownloads).toHaveLength(0);
  });
});

function audioAsset(id: string, filename: string) {
  return {
    id,
    project_id: "proj-1",
    asset_type: "audio",
    filename,
    mime_type: "audio/wav",
    size_bytes: 2 * 1024 * 1024,
    sha256: "0".repeat(64),
    is_locked_reference: false,
    created_at: "2026-10-26T00:00:00Z",
  };
}

const sequenceTab = () => screen.getByRole("tab", { name: "Bản dựng" });

describe("TimelineEditorPage music and clip audio", () => {
  it("picks a project audio file for a new music track and saves it without re-assembling (⌘S)", async () => {
    const { fetchMock } = await mountEditor({ assets: [audioAsset("ast_theme", "theme.wav")] });
    fireEvent.click(sequenceTab());

    fireEvent.click(screen.getByRole("button", { name: "Thêm track nhạc" }));
    // A new track without a file is silent in the export, exactly what the backend reports.
    expect(screen.getByTestId("music-track-without-asset")).toHaveTextContent(
      "audio_track_without_asset",
    );
    expect(screen.getByTestId("clip-edit-status")).toHaveTextContent("Thay đổi chưa lưu");

    fireEvent.change(screen.getByLabelText("File âm thanh"), { target: { value: "ast_theme" } });
    expect(screen.queryByTestId("music-track-without-asset")).toBeNull();
    const track = within(screen.getByTestId("music-track"));
    fireEvent.change(track.getByLabelText("Âm lượng"), { target: { value: "1.5" } });
    fireEvent.change(track.getByLabelText("Fade in (s)"), { target: { value: "2" } });

    const lane = screen.getByTestId("timeline-music-track");
    expect(lane).toHaveTextContent("theme.wav");
    expect(lane).toHaveAttribute("data-muted", "false");

    expect(fireEvent.keyDown(window, { key: "s", metaKey: true })).toBe(false);
    await advance(0);
    const [body] = assembleBodies(fetchMock);
    expect(body!.audio_tracks).toEqual([
      {
        track_type: "music",
        name: "theme.wav",
        asset_id: "ast_theme",
        volume: 1.5,
        fade_in_seconds: 2,
        fade_out_seconds: 1,
        muted: false,
      },
    ]);
    // Saved through the clip-edit path: the current clips travel as custom_clips.
    expect(body!.custom_clips).toHaveLength(3);
  });

  it("shows a muted track as muted in the lane and discards music changes with the clip draft", async () => {
    const timeline = makeThreeClipTimeline();
    timeline.manifest.audio_tracks = [
      {
        name: "Theme",
        track_type: "music",
        volume: 0.8,
        fade_in_seconds: 0.5,
        fade_out_seconds: 1,
        muted: false,
        asset_id: "ast_theme",
      },
    ];
    await mountEditor({ timeline, assets: [audioAsset("ast_theme", "theme.wav")] });
    fireEvent.click(sequenceTab());

    fireEvent.click(screen.getByRole("button", { name: "Tắt tiếng track" }));
    expect(screen.getByTestId("timeline-music-track")).toHaveAttribute("data-muted", "true");
    expect(screen.getByTestId("timeline-music-track")).toHaveTextContent("tắt tiếng");
    expect(screen.getByTestId("clip-edit-status")).toHaveTextContent("Thay đổi chưa lưu");

    fireEvent.click(screen.getByRole("button", { name: "Bỏ thay đổi" }));
    expect(screen.getByTestId("timeline-music-track")).toHaveAttribute("data-muted", "false");
    expect(screen.getByTestId("clip-edit-status")).toHaveTextContent("Khớp bản đã lưu");
  });

  it("uploads an audio file with the server's MIME type and attaches it to the track", async () => {
    const uploads: FormData[] = [];
    const { fetchMock } = await mountEditor({
      upload: (init) => {
        uploads.push(init!.body as FormData);
        return json(audioAsset("ast_up", "score.m4a"), 201);
      },
    });
    fireEvent.click(sequenceTab());
    fireEvent.click(screen.getByRole("button", { name: "Thêm track nhạc" }));
    // Upload limits sit behind the music ⓘ; the licence note stays visible.
    // (Fake timers: the popover opens synchronously, so no findBy here.)
    const hint = screen.getByRole("button", { name: "Giải thích: nhạc nền" });
    fireEvent.click(hint);
    expect(screen.getByText(/tối đa 150 MB/)).toBeInTheDocument();
    fireEvent.click(hint);
    expect(screen.getByText(/bản quyền/)).toBeInTheDocument();

    const input = screen.getByTestId("music-upload-input") as HTMLInputElement;
    const tooBig = new File([new Uint8Array(4)], "huge.wav", { type: "audio/wav" });
    Object.defineProperty(tooBig, "size", { value: 151 * 1024 * 1024 });
    fireEvent.change(input, { target: { files: [tooBig] } });
    expect(screen.getByRole("alert")).toHaveTextContent("File lớn hơn 150 MB.");
    expect(callsTo(fetchMock, "POST", UPLOAD_PATH)).toHaveLength(0);

    const m4a = new File([new Uint8Array(16)], "score.m4a", { type: "audio/x-m4a" });
    fireEvent.change(input, { target: { files: [m4a] } });
    await advance(0);

    expect(uploads).toHaveLength(1);
    expect(uploads[0]!.get("asset_type")).toBe("audio");
    expect((uploads[0]!.get("file") as File).type).toBe("audio/mp4");
    expect(screen.getByTestId("timeline-music-track")).toHaveTextContent("score.m4a");
    expect(screen.queryByTestId("music-track-without-asset")).toBeNull();
  });

  it("edits clip volume and fades, bounded by the trimmed clip, and sends them on save", async () => {
    const timeline = makeThreeClipTimeline();
    timeline.manifest.video_clips.forEach((clip) => (clip.source_has_audio = true));
    const { fetchMock } = await mountEditor({ timeline });

    expect(screen.queryByTestId("clip-no-source-audio")).toBeNull();
    fireEvent.change(screen.getByLabelText("Âm lượng"), { target: { value: "0.5" } });
    setNumber("Fade out (s)", "9");
    expect(screen.getByText(/Tối đa 4 s/)).toBeInTheDocument();
    fireEvent.click(saveButton());
    await advance(0);

    const [body] = assembleBodies(fetchMock);
    // A 9 s fade on a 4 s clip is shortened to the clip, as the exporter would.
    expect(body!.custom_clips[0]).toMatchObject({ volume: 0.5, fade_out_seconds: 4 });
  });

  it("says the source has no audio and disables the clip audio controls; unknown shows nothing", async () => {
    const timeline = makeThreeClipTimeline();
    timeline.manifest.video_clips[0]!.source_has_audio = false;
    await mountEditor({ timeline });

    expect(screen.getByTestId("clip-no-source-audio")).toHaveTextContent("Nguồn không có âm thanh");
    expect(screen.getByLabelText("Âm lượng")).toBeDisabled();
    expect(screen.getByLabelText("Fade in (s)")).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: /Shot: shot-2/ }));
    expect(screen.queryByTestId("clip-no-source-audio")).toBeNull();
    expect(screen.getByLabelText("Âm lượng")).toBeEnabled();
  });

  it("shows 'Starts at' on the ruler's time, title card included", async () => {
    const timeline = makeThreeClipTimeline();
    timeline.manifest.title_card = { text: "Opening", duration_seconds: 2 };
    await mountEditor({ timeline });

    expect(screen.getByTestId("clip-starts-at")).toHaveTextContent("00:00:02:00");
    fireEvent.click(screen.getByRole("button", { name: /Shot: shot-2/ }));
    expect(screen.getByTestId("clip-starts-at")).toHaveTextContent("00:00:06:00");
  });
});
