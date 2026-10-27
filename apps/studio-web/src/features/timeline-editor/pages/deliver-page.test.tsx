import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EXPORT_STATUS_POLL_INTERVAL_MS,
  type ExportJobStatus,
  type TimelineSequence,
} from "@/features/timeline-editor/api";
import { useExportSessionStore } from "@/features/timeline-editor/export-session-store";
import { DeliverPage } from "@/features/timeline-editor/pages/deliver-page";

// Exercises the real hooks, polling policy and API client; only fetch is stubbed.

const TIMELINE_PATH = "/api/v1/projects/proj-1/timeline";
const EXPORTS_PATH = "/api/v1/projects/proj-1/timeline/exports";
const EXPORT_STATUS_PATH = "/api/v1/projects/proj-1/timeline/exports/exp-1";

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

function makeExportStatus(overrides: Partial<ExportJobStatus> = {}): ExportJobStatus {
  return {
    export_id: "exp-1",
    sequence_id: "seq-1",
    state: "running",
    aspect_ratio: "16:9",
    fps: 24,
    resolution: "1920x1080",
    video_codec: "h264",
    audio_codec: "aac",
    unsupported_features: [],
    output_asset_id: null,
    ...overrides,
  };
}

type Handler = (init: RequestInit | undefined) => Response;

/** Routes stubbed fetch calls by "METHOD /path"; unknown routes fail the test loudly. */
function stubApi(routes: Record<string, Handler>) {
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    const key = `${init?.method ?? "GET"} ${url.pathname}`;
    // The poster reads the project's shots and export history; tests that do not care get empty lists.
    const handler =
      routes[key] ??
      (key === "GET /api/v1/projects/proj-1/shots" ||
      key === "GET /api/v1/projects/proj-1/timeline/exports"
        ? () => json([])
        : url.pathname.startsWith("/api/v1/assets/") && url.pathname.endsWith("/download")
          ? () =>
              new Response(new Blob(["mock-video-bytes"], { type: "video/mp4" }), { status: 200 })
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
      <DeliverPage projectId="proj-1" />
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

/** Mounts with an existing timeline, launches an export and lets the first status fetch run. */
async function launchExport(
  statusResponses: Array<() => Response>,
  extraRoutes: Record<string, Handler> = {},
) {
  let statusCall = 0;
  const fetchMock = stubApi({
    [`GET ${TIMELINE_PATH}`]: () => json(makeTimeline()),
    [`POST ${EXPORTS_PATH}`]: () =>
      json({
        export_id: "exp-1",
        sequence_id: "seq-1",
        state: "queued",
        aspect_ratio: "16:9",
        fps: 24,
        resolution: "1920x1080",
        unsupported_features: [],
      }),
    [`GET ${EXPORT_STATUS_PATH}`]: () => {
      const respond = statusResponses[Math.min(statusCall, statusResponses.length - 1)]!;
      statusCall += 1;
      return respond();
    },
    ...extraRoutes,
  });
  const queryClient = mount();
  await advance(0);
  fireEvent.click(screen.getByRole("button", { name: /^(?:Export MP4|Xuất MP4)$/ }));
  await advance(0);
  return { fetchMock, queryClient };
}

beforeEach(() => {
  useExportSessionStore.setState({ byProject: {} });
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("DeliverPage reference frame", () => {
  const download = (id: string) => `/api/v1/assets/${id}/download`;
  const png = () =>
    new Response(new Uint8Array(8), { status: 200, headers: { "content-type": "image/png" } });

  async function mountWithFirstClip(frames: { first: string | null; last: string | null }) {
    vi.stubGlobal(
      "URL",
      Object.assign(URL, { createObjectURL: () => "blob:frame", revokeObjectURL: () => {} }),
    );
    const timeline = makeThreeClipTimeline();
    const clip = timeline.manifest.video_clips[0]!;
    clip.first_frame_asset_id = frames.first;
    clip.last_frame_asset_id = frames.last;
    const fetchMock = stubApi({
      [`GET ${TIMELINE_PATH}`]: () => json(timeline),
      [`GET ${download("first-1")}`]: png,
      [`GET ${download("last-1")}`]: png,
    });
    mount();
    await advance(0);
    await advance(0);
    return fetchMock;
  }

  it("shows the first clip's first frame, not its last frame", async () => {
    const fetchMock = await mountWithFirstClip({ first: "first-1", last: "last-1" });

    expect(callsTo(fetchMock, "GET", download("first-1")).length).toBeGreaterThan(0);
    expect(callsTo(fetchMock, "GET", download("last-1"))).toHaveLength(0);
  });

  it("falls back to the last frame when the first frame is missing", async () => {
    const fetchMock = await mountWithFirstClip({ first: null, last: "last-1" });

    expect(callsTo(fetchMock, "GET", download("last-1")).length).toBeGreaterThan(0);
    expect(callsTo(fetchMock, "GET", download("first-1"))).toHaveLength(0);
  });
});

describe("DeliverPage preflight", () => {
  it("lists what the MP4 will contain from the saved clips and the chosen format", async () => {
    const timeline = makeThreeClipTimeline();
    timeline.manifest.video_clips.forEach((clip) => (clip.source_has_audio = false));
    stubApi({ [`GET ${TIMELINE_PATH}`]: () => json(timeline) });
    mount();
    await advance(0);

    const contents = screen.getByTestId("export-contents");
    expect(contents).toHaveTextContent("3 clip theo thứ tự timeline");
    expect(contents).toHaveTextContent("cross dissolve dài hơn clip kề bên sẽ được rút ngắn");
    expect(contents).toHaveTextContent("1920x1080 ở 24 fps");
    expect(contents).toHaveTextContent("một track âm thanh câm");
    fireEvent.click(screen.getByRole("radio", { name: /1280x720/ }));
    expect(contents).toHaveTextContent("1280x720 ở 24 fps");
  });

  it("describes the selected export format in the heading and the saved sequence as secondary", async () => {
    stubApi({ [`GET ${TIMELINE_PATH}`]: () => json(makeThreeClipTimeline()) });
    mount();
    await advance(0);

    const meta = screen.getByTestId("deliver-meta");
    expect(meta).toHaveTextContent("sẽ xuất 1920x1080 · 24 fps");
    // Same as the saved sequence: no secondary fact needed.
    expect(screen.queryByTestId("deliver-sequence-settings")).toBeNull();

    fireEvent.click(screen.getByRole("radio", { name: /1280x720/ }));
    fireEvent.click(screen.getByRole("radio", { name: /30 fps/ }));
    expect(meta).toHaveTextContent("sẽ xuất 1280x720 · 30 fps");
    expect(meta).not.toHaveTextContent("1920x1080 · 24 fps");
    expect(screen.getByTestId("deliver-sequence-settings")).toHaveTextContent(
      "Bản dựng đã lưu: 1920x1080 · 24 fps",
    );
  });

  it("shows the rendered file's resolution and fps once the export succeeded", async () => {
    await launchExport(
      [
        () =>
          json(
            makeExportStatus({
              state: "succeeded",
              output_asset_id: "asset-rendered-mp4",
              resolution: "1280x720",
              fps: 30,
            }),
          ),
      ],
      {},
    );
    const meta = screen.getByTestId("deliver-meta");
    expect(meta).toHaveTextContent("đã xuất 1280x720 · 30 fps");
    expect(meta).not.toHaveTextContent("sẽ xuất");
  });

  it("offers no export and points to the Edit stage when the sequence has no clips", async () => {
    const empty = makeTimeline();
    empty.manifest.video_clips = [];
    stubApi({ [`GET ${TIMELINE_PATH}`]: () => json(empty) });
    mount();
    await advance(0);

    expect(screen.queryByTestId("export-contents")).toBeNull();
    expect(screen.queryByRole("button", { name: /^(?:Export MP4|Xuất MP4)$/ })).toBeNull();
    expect(
      screen.getByText(/Timeline chưa có clip nào|The timeline has no clips yet/),
    ).toBeInTheDocument();
  });

  it("explains that the title card is included in the MP4", async () => {
    const timeline = makeThreeClipTimeline();
    timeline.manifest.title_card = { text: "Episode 1", duration_seconds: 3 };
    timeline.total_duration_seconds = 16;
    stubApi({ [`GET ${TIMELINE_PATH}`]: () => json(timeline) });
    mount();
    await advance(0);

    expect(screen.getByTestId("export-duration-note")).toHaveTextContent(
      "MP4 dài khoảng 16s (đã gồm thẻ tiêu đề 3s ở đầu video)",
    );
  });

  it("lists features the exporter will skip before the export is launched", async () => {
    const timeline = makeTimeline();
    timeline.manifest.has_subtitles = true;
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
    const fetchMock = stubApi({ [`GET ${TIMELINE_PATH}`]: () => json(timeline) });
    mount();
    await advance(0);

    // Mirrors the backend: only an unmuted track without a file is reported.
    const skipped = screen.getByTestId("export-skipped-features");
    expect(skipped.querySelectorAll("li")).toHaveLength(1);
    expect(skipped).toHaveTextContent(/chưa có file âm thanh/);
    expect(skipped).not.toHaveTextContent(/phụ đề|thẻ tiêu đề|âm thanh của clip/);
    expect(callsTo(fetchMock, "POST", EXPORTS_PATH)).toHaveLength(0);
  });

  it("has no skipped list and mentions the mixed audio when a music track has a file", async () => {
    const timeline = makeThreeClipTimeline();
    timeline.manifest.video_clips.forEach((clip, index) => (clip.source_has_audio = index === 0));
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
    stubApi({ [`GET ${TIMELINE_PATH}`]: () => json(timeline) });
    mount();
    await advance(0);

    expect(screen.queryByTestId("export-skipped-features")).toBeNull();
    expect(screen.getByTestId("export-contents-audio")).toHaveTextContent(
      "âm thanh đã trộn: 1 track nhạc + tiếng của clip (clip có âm thanh nguồn)",
    );
  });
});

describe("DeliverPage export", () => {
  it("keeps the resolution consistent with the selected aspect ratio", async () => {
    const fetchMock = stubApi({
      [`GET ${TIMELINE_PATH}`]: () => json(makeTimeline()),
      [`POST ${EXPORTS_PATH}`]: () => json({ detail: "not under test" }, 500),
    });
    mount();
    await advance(0);

    fireEvent.click(screen.getByRole("radio", { name: "9:16" }));
    const resolutions = within(
      screen.getByRole("radiogroup", { name: "Độ phân giải" }),
    ).getAllByRole("radio");
    expect(resolutions.map((radio) => (radio as HTMLInputElement).value)).toEqual([
      "1080x1920",
      "720x1280",
    ]);
    expect(screen.getByRole("radio", { name: /1080x1920/ })).toBeChecked();

    fireEvent.click(screen.getByRole("radio", { name: /720x1280/ }));
    fireEvent.click(screen.getByRole("button", { name: /^(?:Export MP4|Xuất MP4)$/ }));
    await advance(0);

    const [call] = callsTo(fetchMock, "POST", EXPORTS_PATH);
    expect(JSON.parse(String(call![1]!.body))).toMatchObject({
      resolution: "720x1280",
      aspect_ratio: "9:16",
    });
  });

  it("posts the export request for the loaded sequence", async () => {
    const { fetchMock, queryClient } = await launchExport([
      () => json(makeExportStatus({ state: "succeeded" })),
    ]);

    const [call] = callsTo(fetchMock, "POST", EXPORTS_PATH);
    expect(JSON.parse(String(call![1]!.body))).toEqual({
      sequence_id: "seq-1",
      resolution: "1920x1080",
      aspect_ratio: "16:9",
      fps: 24,
    });
    queryClient.clear();
  });

  it("shows an auth message when launching the export returns 401", async () => {
    stubApi({
      [`GET ${TIMELINE_PATH}`]: () => json(makeTimeline()),
      [`POST ${EXPORTS_PATH}`]: () => json({ detail: "Unauthorized" }, 401),
    });
    mount();
    await advance(0);

    fireEvent.click(screen.getByRole("button", { name: /^(?:Export MP4|Xuất MP4)$/ }));
    await advance(0);

    expect(screen.getByRole("alert")).toHaveTextContent(
      /Cần có token quản trị để khởi chạy export/i,
    );
  });

  it.each(["succeeded", "failed", "canceled"] as const)(
    "stops polling export status once the job is %s",
    async (terminalState) => {
      const { fetchMock, queryClient } = await launchExport([
        () => json(makeExportStatus({ state: "running" })),
        () => json(makeExportStatus({ state: terminalState })),
      ]);
      expect(callsTo(fetchMock, "GET", EXPORT_STATUS_PATH)).toHaveLength(1);

      await advance(EXPORT_STATUS_POLL_INTERVAL_MS + 100);
      expect(callsTo(fetchMock, "GET", EXPORT_STATUS_PATH)).toHaveLength(2);
      expect(screen.getByTestId("export-job-status")).toHaveAttribute("data-state", terminalState);

      await advance(EXPORT_STATUS_POLL_INTERVAL_MS * 5);
      expect(callsTo(fetchMock, "GET", EXPORT_STATUS_PATH)).toHaveLength(2);
      queryClient.clear();
    },
  );

  it("stops polling and shows an alert when a status refetch fails after a running state", async () => {
    const { fetchMock, queryClient } = await launchExport([
      () => json(makeExportStatus({ state: "running" })),
      () => json({ detail: "boom" }, 500),
    ]);

    await advance(EXPORT_STATUS_POLL_INTERVAL_MS + 100);
    expect(callsTo(fetchMock, "GET", EXPORT_STATUS_PATH)).toHaveLength(2);
    expect(screen.getByRole("alert")).toHaveTextContent(/Không thể tải trạng thái export/i);
    expect(screen.getByRole("alert")).toHaveTextContent(/có thể đã cũ/);

    await advance(EXPORT_STATUS_POLL_INTERVAL_MS * 5);
    expect(callsTo(fetchMock, "GET", EXPORT_STATUS_PATH)).toHaveLength(2);
    queryClient.clear();
  });

  it("shows an alert instead of hiding the panel when the first status fetch fails", async () => {
    const { fetchMock, queryClient } = await launchExport([() => json({ detail: "boom" }, 500)]);

    expect(screen.getByRole("alert")).toHaveTextContent(/Không thể tải trạng thái export/i);
    expect(screen.getByRole("button", { name: "Kiểm tra lại trạng thái" })).toBeEnabled();

    await advance(EXPORT_STATUS_POLL_INTERVAL_MS * 5);
    expect(callsTo(fetchMock, "GET", EXPORT_STATUS_PATH)).toHaveLength(1);
    queryClient.clear();
  });

  it.each([
    ["running with no asset", makeExportStatus({ state: "running", output_asset_id: null })],
    ["succeeded with no asset", makeExportStatus({ state: "succeeded", output_asset_id: null })],
    ["failed with an asset id", makeExportStatus({ state: "failed", output_asset_id: "asset-9" })],
  ])("hides the download button when the export is %s", async (_label, status) => {
    const { queryClient } = await launchExport([() => json(status)]);

    expect(screen.getByTestId("export-job-status")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Tải MP4 đã kiểm tra/i })).toBeNull();
    queryClient.clear();
  });

  it("shows the download button only for a succeeded export with an asset and reports download errors", async () => {
    const { fetchMock, queryClient } = await launchExport([
      () => json(makeExportStatus({ state: "succeeded", output_asset_id: "asset-9" })),
    ]);
    const downloadPath = "/api/v1/assets/asset-9/download";
    fetchMock.mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      if ((init?.method ?? "GET") === "GET" && url.pathname === downloadPath) {
        return json({ detail: "Asset file missing" }, 404);
      }
      throw new Error(`Unexpected request: ${url.pathname}`);
    });

    fireEvent.click(screen.getByRole("button", { name: /Tải MP4 đã kiểm tra \(asset-9\)/i }));
    await advance(0);

    expect(callsTo(fetchMock, "GET", downloadPath).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole("alert")).toHaveTextContent(
      /Không thể tải MP4 đã xuất: .*Asset file missing/i,
    );
    queryClient.clear();
  });
});

describe("DeliverPage export session", () => {
  it("keeps the chosen format and the launched export when the stage is left and reopened", async () => {
    const { queryClient } = await launchExport([
      () => json(makeExportStatus({ state: "succeeded", output_asset_id: "asset-9" })),
    ]);
    fireEvent.click(screen.getByRole("radio", { name: "30 fps" }));
    cleanup();

    mount();
    await advance(0);
    expect(screen.getByRole("radio", { name: "30 fps" })).toBeChecked();
    expect(screen.getByTestId("export-job-status")).toHaveAttribute("data-state", "succeeded");
    queryClient.clear();
  });
});

describe("DeliverPage defaults and versions", () => {
  it("starts from the sequence's own aspect ratio and frame rate", async () => {
    const timeline = makeTimeline();
    timeline.aspect_ratio = "9:16";
    timeline.fps = 30;
    stubApi({ [`GET ${TIMELINE_PATH}`]: () => json(timeline) });
    mount();
    await advance(0);

    expect(screen.getByRole("radio", { name: "9:16" })).toBeChecked();
    expect(screen.getByRole("radio", { name: /1080x1920/ })).toBeChecked();
    expect(screen.getByRole("radio", { name: "30 fps" })).toBeChecked();
  });

  it("marks an export of an earlier sequence version as outdated", async () => {
    let current = makeTimeline();
    stubApi({
      [`GET ${TIMELINE_PATH}`]: () => json(current),
      [`POST ${EXPORTS_PATH}`]: () =>
        json({
          export_id: "exp-1",
          sequence_id: "seq-1",
          state: "queued",
          aspect_ratio: "16:9",
          fps: 24,
          resolution: "1920x1080",
          unsupported_features: [],
        }),
      [`GET ${EXPORT_STATUS_PATH}`]: () =>
        json(makeExportStatus({ state: "succeeded", output_asset_id: "asset-9" })),
    });
    const queryClient = mount();
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: /^(?:Export MP4|Xuất MP4)$/ }));
    await advance(0);
    expect(screen.queryByTestId("export-outdated")).toBeNull();

    // Clip edits saved in the Edit stage create a new sequence version.
    current = { ...makeTimeline(), sequence_id: "seq-2" };
    await act(async () => {
      await queryClient.invalidateQueries();
    });
    await advance(0);
    expect(screen.getByTestId("export-outdated")).toHaveTextContent(
      /phiên bản bản dựng trước|earlier version of the bản dựng/,
    );
    queryClient.clear();
  });

  it("renders project export history and allows downloading a previous verified export", async () => {
    stubApi({
      [`GET ${TIMELINE_PATH}`]: () => json(makeTimeline()),
      [`GET ${EXPORTS_PATH}`]: () =>
        json([
          makeExportStatus({
            export_id: "exp-prev-1",
            sequence_id: "seq-0",
            state: "succeeded",
            output_asset_id: "asset-prev-1",
          }),
          makeExportStatus({
            export_id: "exp-prev-2",
            sequence_id: "seq-1",
            state: "failed",
            message: "FFmpeg encoder failed",
          }),
        ]),
    });
    const queryClient = mount();
    await advance(0);

    const history = screen.getByTestId("export-history");
    const items = within(history).getAllByTestId("export-history-item");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("exp-prev-1");
    expect(items[0]).toHaveTextContent(/Bản dựng trước|Earlier bản dựng/);
    expect(items[1]).toHaveTextContent("exp-prev-2");
    expect(items[1]).toHaveTextContent("FFmpeg encoder failed");
    expect(within(items[0]!).getByRole("button", { name: /asset-prev-1/ })).toBeInTheDocument();
    queryClient.clear();
  });

  it("previews the rendered MP4 video directly when export succeeds for the current sequence", async () => {
    const { queryClient } = await launchExport([
      () =>
        json(
          makeExportStatus({
            state: "succeeded",
            output_asset_id: "asset-rendered-mp4",
            sequence_id: "seq-1",
          }),
        ),
    ]);

    expect(
      screen.getByText(/^(?:Xem trước MP4 đã xuất|Rendered MP4 preview)$/, {
        selector: "figcaption",
      }),
    ).toBeInTheDocument();

    queryClient.clear();
  });
});

describe("DeliverPage rendered video and download", () => {
  const RENDERED_PATH = "/api/v1/assets/asset-rendered/download";

  function stubBlobUrls() {
    vi.stubGlobal(
      "URL",
      Object.assign(URL, { createObjectURL: () => "blob:deliver", revokeObjectURL: () => {} }),
    );
    return vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
  }

  const succeeded = () =>
    json(makeExportStatus({ state: "succeeded", output_asset_id: "asset-rendered" }));

  it("does not fetch the rendered MP4 just because the export succeeded", async () => {
    const { fetchMock, queryClient } = await launchExport([succeeded]);
    await advance(1000);

    expect(callsTo(fetchMock, "GET", RENDERED_PATH)).toHaveLength(0);
    expect(
      screen.getByRole("button", { name: /Tải video xem trước|Load video preview/ }),
    ).toBeEnabled();
    expect(screen.getByRole("button", { name: /Tải MP4 đã kiểm tra/ })).toBeEnabled();
    queryClient.clear();
  });

  it("loads the video only after the button and then reuses it for the download", async () => {
    const click = stubBlobUrls();
    const { fetchMock, queryClient } = await launchExport([succeeded]);
    fetchMock.mockImplementation(async (input) =>
      new URL(String(input)).pathname === RENDERED_PATH
        ? new Response(new Uint8Array(16), {
            status: 200,
            headers: { "content-type": "video/mp4" },
          })
        : json([]),
    );

    fireEvent.click(screen.getByRole("button", { name: /Tải video xem trước|Load video preview/ }));
    await advance(0);
    expect(callsTo(fetchMock, "GET", RENDERED_PATH)).toHaveLength(1);
    expect(screen.getByTestId("take-media-video")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Tải MP4 đã kiểm tra/ }));
    await advance(0);

    expect(click).toHaveBeenCalledTimes(1);
    expect(callsTo(fetchMock, "GET", RENDERED_PATH)).toHaveLength(1);
    queryClient.clear();
  });

  it("shows determinate progress while downloading and can cancel it", async () => {
    stubBlobUrls();
    const { fetchMock, queryClient } = await launchExport([succeeded]);
    let signal: AbortSignal | null | undefined;
    fetchMock.mockImplementation(async (_input, init) => {
      signal = init?.signal;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(1024 * 1024));
        },
      });
      init?.signal?.addEventListener("abort", () => undefined);
      return new Response(body, {
        status: 200,
        headers: { "content-type": "video/mp4", "content-length": String(4 * 1024 * 1024) },
      });
    });

    fireEvent.click(screen.getByRole("button", { name: /Tải MP4 đã kiểm tra/ }));
    await advance(0);

    expect(screen.getByTestId("export-download-progress")).toHaveTextContent(/1\s*\/\s*4 MB/);
    fireEvent.click(screen.getByRole("button", { name: /Huỷ tải xuống|Cancel download/ }));
    await advance(0);

    expect(signal?.aborted).toBe(true);
    expect(screen.queryByTestId("export-download-progress")).toBeNull();
    expect(screen.getByText(/Đã hủy tải xuống|Download canceled/)).toBeInTheDocument();
    queryClient.clear();
  });
});

describe("DeliverPage cancel export", () => {
  const CANCEL_PATH = `${EXPORT_STATUS_PATH}/cancel`;
  const canceled = (overrides: Partial<ExportJobStatus> = {}) =>
    makeExportStatus({ state: "canceled", message: "Export was canceled.", ...overrides });

  async function openCancelDialog() {
    fireEvent.click(screen.getByRole("button", { name: "Hủy export" }));
    await advance(0);
  }

  it("asks first, posts the cancel, flips to canceled at once and stops polling", async () => {
    const { fetchMock, queryClient } = await launchExport(
      [() => json(makeExportStatus({ state: "running" })), () => json(canceled())],
      { [`POST ${CANCEL_PATH}`]: () => json(canceled()) },
    );
    expect(screen.getByTestId("export-job-status")).toHaveAttribute("data-state", "running");

    await openCancelDialog();
    expect(callsTo(fetchMock, "POST", CANCEL_PATH)).toHaveLength(0);
    expect(screen.getByRole("alertdialog")).toHaveTextContent(/Hủy lần xuất này/);

    fireEvent.click(screen.getByRole("button", { name: "Có, hủy export" }));
    await advance(0);

    expect(callsTo(fetchMock, "POST", CANCEL_PATH)).toHaveLength(1);
    const status = screen.getByTestId("export-job-status");
    expect(status).toHaveAttribute("data-state", "canceled");
    expect(screen.getByTestId("export-canceled-note")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Hủy export" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Tải MP4 đã kiểm tra/i })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    // The launch button is usable again.
    expect(screen.getByRole("button", { name: "Xuất MP4" })).toBeEnabled();

    const statusCalls = callsTo(fetchMock, "GET", EXPORT_STATUS_PATH).length;
    await advance(EXPORT_STATUS_POLL_INTERVAL_MS * 10);
    expect(callsTo(fetchMock, "GET", EXPORT_STATUS_PATH)).toHaveLength(statusCalls);
    queryClient.clear();
  });

  it("does nothing when the confirmation is dismissed", async () => {
    const { fetchMock, queryClient } = await launchExport(
      [() => json(makeExportStatus({ state: "running" }))],
      { [`POST ${CANCEL_PATH}`]: () => json(canceled()) },
    );
    await openCancelDialog();
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Hủy" }));
    await advance(0);

    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(callsTo(fetchMock, "POST", CANCEL_PATH)).toHaveLength(0);
    expect(screen.getByTestId("export-job-status")).toHaveAttribute("data-state", "running");
    queryClient.clear();
  });

  it("disables the button while the request is pending so it cannot be double-submitted", async () => {
    let release: (() => void) | undefined;
    let serverCanceled = false;
    const { fetchMock, queryClient } = await launchExport(
      [() => json(makeExportStatus({ state: "running" }))],
      {},
    );
    fetchMock.mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      const key = `${init?.method ?? "GET"} ${url.pathname}`;
      if (key === `POST ${CANCEL_PATH}`) {
        await new Promise<void>((resolve) => (release = resolve));
        serverCanceled = true;
        return json(canceled());
      }
      if (key === `GET ${EXPORT_STATUS_PATH}`) {
        return json(serverCanceled ? canceled() : makeExportStatus({ state: "running" }));
      }
      return json([]);
    });
    await openCancelDialog();
    fireEvent.click(screen.getByRole("button", { name: "Có, hủy export" }));
    await advance(0);

    const pending = screen.getByRole("button", { name: "Đang hủy…" });
    expect(pending).toBeDisabled();
    fireEvent.click(pending);
    await act(async () => release?.());
    await advance(0);
    expect(callsTo(fetchMock, "POST", CANCEL_PATH)).toHaveLength(1);
    expect(screen.getByTestId("export-job-status")).toHaveAttribute("data-state", "canceled");
    queryClient.clear();
  });

  it("treats a second cancel of an already canceled export as success (idempotent 200)", async () => {
    const { fetchMock, queryClient } = await launchExport(
      [() => json(makeExportStatus({ state: "running" }))],
      { [`POST ${CANCEL_PATH}`]: () => json(canceled()) },
    );
    await openCancelDialog();
    fireEvent.click(screen.getByRole("button", { name: "Có, hủy export" }));
    await advance(0);
    expect(callsTo(fetchMock, "POST", CANCEL_PATH)).toHaveLength(1);

    let secondCancelSent = false;
    // A stale tab still showing "running" cancels again; the server answers 200 canceled.
    fetchMock.mockImplementation(async (input, init) => {
      const key = `${init?.method ?? "GET"} ${new URL(String(input)).pathname}`;
      if (key === `GET ${EXPORT_STATUS_PATH}`) {
        return json(secondCancelSent ? canceled() : makeExportStatus({ state: "running" }));
      }
      if (key === `POST ${CANCEL_PATH}`) {
        secondCancelSent = true;
        return json(canceled());
      }
      return json([]);
    });
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["timeline-export"] });
    });
    await advance(0);
    expect(screen.getByTestId("export-job-status")).toHaveAttribute("data-state", "running");

    await openCancelDialog();
    fireEvent.click(screen.getByRole("button", { name: "Có, hủy export" }));
    await advance(0);
    expect(screen.getByTestId("export-job-status")).toHaveAttribute("data-state", "canceled");
    expect(screen.queryByRole("alert")).toBeNull();
    queryClient.clear();
  });

  it("refetches and shows the real final state with a neutral notice on 409", async () => {
    let finished = false;
    const { fetchMock, queryClient } = await launchExport(
      [
        () =>
          json(
            finished
              ? makeExportStatus({ state: "succeeded", output_asset_id: "asset-9" })
              : makeExportStatus({ state: "running" }),
          ),
      ],
      {
        [`POST ${CANCEL_PATH}`]: () => {
          finished = true;
          return json(
            { detail: "Export already succeeded.", category: "export_already_finished" },
            409,
          );
        },
      },
    );
    await openCancelDialog();
    fireEvent.click(screen.getByRole("button", { name: "Có, hủy export" }));
    await advance(0);

    expect(callsTo(fetchMock, "POST", CANCEL_PATH)).toHaveLength(1);
    expect(screen.getByTestId("export-job-status")).toHaveAttribute("data-state", "succeeded");
    expect(screen.getByTestId("export-cancel-too-late")).toHaveTextContent(/đã hoàn tất/);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: /Tải MP4 đã kiểm tra \(asset-9\)/ })).toBeEnabled();
    queryClient.clear();
  });

  it("shows other errors inline and allows retrying the cancel", async () => {
    let attempt = 0;
    const { fetchMock, queryClient } = await launchExport(
      [() => json(attempt >= 2 ? canceled() : makeExportStatus({ state: "running" }))],
      {
        [`POST ${CANCEL_PATH}`]: () => {
          attempt += 1;
          return attempt === 1 ? json({ detail: "boom" }, 500) : json(canceled());
        },
      },
    );
    await openCancelDialog();
    fireEvent.click(screen.getByRole("button", { name: "Có, hủy export" }));
    await advance(0);

    expect(screen.getByRole("alert")).toHaveTextContent(/hủy export/i);
    expect(screen.getByTestId("export-job-status")).toHaveAttribute("data-state", "running");
    expect(screen.queryByTestId("export-cancel-too-late")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Thử hủy lại" }));
    await advance(0);
    expect(callsTo(fetchMock, "POST", CANCEL_PATH)).toHaveLength(2);
    expect(screen.getByTestId("export-job-status")).toHaveAttribute("data-state", "canceled");
    expect(screen.queryByRole("alert")).toBeNull();
    queryClient.clear();
  });

  it("renders a canceled history row with a badge and no download", async () => {
    stubApi({
      [`GET ${TIMELINE_PATH}`]: () => json(makeTimeline()),
      [`GET ${EXPORTS_PATH}`]: () =>
        json([canceled({ export_id: "exp-old", output_asset_id: null })]),
    });
    const queryClient = mount();
    await advance(0);

    const item = within(screen.getByTestId("export-history")).getByTestId("export-history-item");
    expect(item).toHaveAttribute("data-state", "canceled");
    expect(item).toHaveTextContent("Đã hủy");
    expect(within(item).queryByRole("button")).toBeNull();
    queryClient.clear();
  });

  it("does not offer cancel for a finished export", async () => {
    const { queryClient } = await launchExport([
      () => json(makeExportStatus({ state: "succeeded", output_asset_id: "asset-9" })),
    ]);
    expect(screen.queryByRole("button", { name: "Hủy export" })).toBeNull();
    queryClient.clear();
  });
});

describe("DeliverPage export polling window", () => {
  const running = () => json(makeExportStatus({ state: "running" }));

  it("backs off from 2s to 5s and stops at 30 minutes with a Refresh that restarts the window", async () => {
    const { fetchMock, queryClient } = await launchExport([running]);
    const count = () => callsTo(fetchMock, "GET", EXPORT_STATUS_PATH).length;

    await advance(10_000);
    const fast = count();
    expect(fast).toBeGreaterThanOrEqual(4);
    expect(fast).toBeLessThanOrEqual(7);

    await advance(60_000);
    const before = count();
    await advance(20_000);
    const slow = count() - before;
    expect(slow).toBeGreaterThanOrEqual(3);
    expect(slow).toBeLessThanOrEqual(5);

    await advance(31 * 60_000);
    expect(screen.getByTestId("export-polling-stopped")).toBeInTheDocument();
    const stopped = count();
    await advance(5 * 60_000);
    expect(count()).toBe(stopped);

    fireEvent.click(screen.getByRole("button", { name: /^(?:Làm mới|Refresh)$/ }));
    await advance(0);
    expect(count()).toBe(stopped + 1);
    expect(screen.queryByTestId("export-polling-stopped")).toBeNull();
    await advance(2_100);
    expect(count()).toBeGreaterThanOrEqual(stopped + 2);
    queryClient.clear();
  });
});

describe("DeliverPage format notices", () => {
  it("defaults to the timeline's aspect ratio and warns about letterboxing for another one", async () => {
    stubApi({ [`GET ${TIMELINE_PATH}`]: () => json(makeTimeline()) });
    mount();
    await advance(0);

    expect(screen.getByRole("radio", { name: "16:9" })).toBeChecked();
    expect(screen.queryByTestId("export-letterbox-notice")).toBeNull();

    fireEvent.click(screen.getByRole("radio", { name: "9:16" }));
    const notice = screen.getByTestId("export-letterbox-notice");
    expect(notice).toHaveTextContent(
      "Tỉ lệ 9:16 khác tỉ lệ của timeline (16:9): khung sẽ được thêm viền đen (letterbox) để vừa tỉ lệ.",
    );

    fireEvent.click(screen.getByRole("radio", { name: "16:9" }));
    expect(screen.queryByTestId("export-letterbox-notice")).toBeNull();
  });

  it("offers and defaults to the timeline's own frame rate when it is not a preset", async () => {
    const timeline = makeTimeline();
    timeline.fps = 60;
    const fetchMock = stubApi({
      [`GET ${TIMELINE_PATH}`]: () => json(timeline),
      [`POST ${EXPORTS_PATH}`]: () => json({ detail: "not under test" }, 500),
    });
    mount();
    await advance(0);

    const radios = within(screen.getByRole("radiogroup", { name: "Khung hình / giây" }))
      .getAllByRole("radio")
      .map((radio) => radio.getAttribute("value"));
    expect(radios).toEqual(["24", "25", "30", "60"]);
    expect(screen.getByRole("radio", { name: "60 fps" })).toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: /^(?:Export MP4|Xuất MP4)$/ }));
    await advance(0);
    const [call] = callsTo(fetchMock, "POST", EXPORTS_PATH);
    expect(JSON.parse(String(call![1]!.body))).toMatchObject({ fps: 60 });
  });
});

describe("DeliverPage cancel from history", () => {
  const RUNNING_ID = "exp-run";
  const cancelPath = `${EXPORTS_PATH}/${RUNNING_ID}/cancel`;

  it("cancels a running export listed in the history (for example after a reload)", async () => {
    let state: ExportJobStatus["state"] = "running";
    const fetchMock = stubApi({
      [`GET ${TIMELINE_PATH}`]: () => json(makeTimeline()),
      [`GET ${EXPORTS_PATH}`]: () => json([makeExportStatus({ export_id: RUNNING_ID, state })]),
      [`POST ${cancelPath}`]: () => {
        state = "canceled";
        return json(makeExportStatus({ export_id: RUNNING_ID, state: "canceled" }));
      },
    });
    const queryClient = mount();
    await advance(0);

    const item = within(screen.getByTestId("export-history")).getByTestId("export-history-item");
    expect(item).toHaveAttribute("data-state", "running");
    fireEvent.click(within(item).getByRole("button", { name: `Hủy export ${RUNNING_ID}` }));
    await advance(0);
    expect(callsTo(fetchMock, "POST", cancelPath)).toHaveLength(0);
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Có, hủy export" }),
    );
    await advance(0);

    expect(callsTo(fetchMock, "POST", cancelPath)).toHaveLength(1);
    const row = within(screen.getByTestId("export-history")).getByTestId("export-history-item");
    expect(row).toHaveAttribute("data-state", "canceled");
    expect(within(row).queryByRole("button", { name: /Hủy export/ })).toBeNull();
    queryClient.clear();
  });

  it("shows the real final state with a neutral notice when the history export already finished", async () => {
    let state: ExportJobStatus["state"] = "running";
    stubApi({
      [`GET ${TIMELINE_PATH}`]: () => json(makeTimeline()),
      [`GET ${EXPORTS_PATH}`]: () =>
        json([
          makeExportStatus({
            export_id: RUNNING_ID,
            state,
            output_asset_id: state === "succeeded" ? "asset-9" : null,
          }),
        ]),
      [`POST ${cancelPath}`]: () => {
        state = "succeeded";
        return json(
          { detail: "Export already succeeded.", category: "export_already_finished" },
          409,
        );
      },
    });
    const queryClient = mount();
    await advance(0);

    fireEvent.click(screen.getByRole("button", { name: `Hủy export ${RUNNING_ID}` }));
    fireEvent.click(screen.getByRole("button", { name: "Có, hủy export" }));
    await advance(0);

    const row = within(screen.getByTestId("export-history")).getByTestId("export-history-item");
    expect(row).toHaveAttribute("data-state", "succeeded");
    expect(within(row).getByTestId("export-cancel-too-late")).toHaveTextContent(/đã hoàn tất/);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(within(row).getByRole("button", { name: /asset-9/ })).toBeEnabled();
    queryClient.clear();
  });
});
