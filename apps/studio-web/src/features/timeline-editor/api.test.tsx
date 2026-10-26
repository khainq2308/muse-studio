import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  EXPORT_POLL_WINDOW_MS,
  useCancelExport,
  useProjectTimelineExports,
  type ExportJobStatus,
} from "@/features/timeline-editor/api";
import { ApiError } from "@/lib/api/client";
import { queryKeys } from "@/lib/api/queryKeys";
import { useSessionStore } from "@/lib/stores/session-store";

const CANCEL_PATH = "/api/v1/projects/proj-1/timeline/exports/exp-1/cancel";

function job(state: ExportJobStatus["state"]): ExportJobStatus {
  return {
    export_id: "exp-1",
    sequence_id: "seq-1",
    state,
    aspect_ratio: "16:9",
    fps: 24,
    resolution: "1920x1080",
    video_codec: "h264",
    audio_codec: "aac",
    unsupported_features: [],
    output_asset_id: null,
  };
}

function setup(respond: () => Response) {
  const fetchMock = vi.fn<typeof fetch>(async () => respond());
  vi.stubGlobal("fetch", fetchMock);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const version = useSessionStore.getState().sessionVersion;
  const statusKey = queryKeys.timelineExport(version, "proj-1", "exp-1");
  const listKey = queryKeys.timelineExports(version, "proj-1");
  queryClient.setQueryData(statusKey, job("running"));
  queryClient.setQueryData(listKey, [job("running")]);
  const { result } = renderHook(() => useCancelExport("proj-1"), { wrapper });
  return { fetchMock, queryClient, statusKey, listKey, result };
}

afterEach(() => vi.unstubAllGlobals());

describe("useCancelExport", () => {
  it("POSTs to the cancel path and writes the returned job into the status and history caches", async () => {
    const { fetchMock, queryClient, statusKey, listKey, result } = setup(
      () =>
        new Response(JSON.stringify({ ...job("canceled"), message: "Export was canceled." }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );

    act(() => result.current.mutate("exp-1"));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));

    const [input, init] = fetchMock.mock.calls[0]!;
    expect(new URL(String(input)).pathname).toBe(CANCEL_PATH);
    expect(init?.method).toBe("POST");
    expect(queryClient.getQueryData<ExportJobStatus>(statusKey)?.state).toBe("canceled");
    expect(queryClient.getQueryData<ExportJobStatus[]>(listKey)?.[0]?.state).toBe("canceled");
    expect(queryClient.getQueryState(statusKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(listKey)?.isInvalidated).toBe(true);
  });

  it("keeps the cached state, surfaces the 409 category and still invalidates for a refetch", async () => {
    const { queryClient, statusKey, listKey, result } = setup(
      () =>
        new Response(
          JSON.stringify({
            detail: "Export already succeeded.",
            category: "export_already_finished",
          }),
          { status: 409, headers: { "content-type": "application/json" } },
        ),
    );

    act(() => result.current.mutate("exp-1"));
    await waitFor(() => expect(result.current.isError).toBe(true));

    expect(result.current.error).toBeInstanceOf(ApiError);
    expect((result.current.error as ApiError).status).toBe(409);
    expect((result.current.error as ApiError).category).toBe("export_already_finished");
    expect(queryClient.getQueryData<ExportJobStatus>(statusKey)?.state).toBe("running");
    expect(queryClient.getQueryState(statusKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(listKey)?.isInvalidated).toBe(true);
  });
});

describe("useProjectTimelineExports polling window", () => {
  afterEach(() => vi.useRealTimers());

  const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  function mountList() {
    vi.useFakeTimers();
    let jobs: ExportJobStatus[] = [];
    const fetchMock = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify(jobs), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(() => useProjectTimelineExports("proj-1"), { wrapper });
    const version = useSessionStore.getState().sessionVersion;
    return {
      fetchMock,
      result,
      setJobs: (next: ExportJobStatus[]) => (jobs = next),
      refetchList: () =>
        act(() =>
          queryClient.invalidateQueries({
            queryKey: queryKeys.timelineExports(version, "proj-1"),
          }),
        ),
    };
  }

  it("starts a fresh window when an export launches after the page sat idle past the window", async () => {
    const { fetchMock, result, setJobs, refetchList } = mountList();
    await advance(0);
    expect(result.current.isSuccess).toBe(true);

    // Idle in Deliver for longer than the polling window with nothing in flight.
    await advance(EXPORT_POLL_WINDOW_MS + 60_000);

    // The operator launches an export: the refreshed list now has a running job.
    setJobs([job("running")]);
    await refetchList();
    await advance(0);
    expect(result.current.pollingStopped).toBe(false);

    const callsBefore = fetchMock.mock.calls.length;
    await advance(2_500);
    expect(fetchMock.mock.calls.length).toBeGreaterThan(callsBefore);
    expect(result.current.pollingStopped).toBe(false);

    // The job finishes: polling ends without a stale "stopped" notice.
    setJobs([job("succeeded")]);
    await advance(2_500);
    expect(result.current.data?.[0]?.state).toBe("succeeded");
    expect(result.current.pollingStopped).toBe(false);
  });

  it("restarts the window when a new export launches while the old one is still shown in flight", async () => {
    const { result, setJobs, refetchList } = mountList();
    await advance(0);
    setJobs([job("running")]);
    await refetchList();
    await advance(0);
    await advance(EXPORT_POLL_WINDOW_MS + 1_000);
    expect(result.current.pollingStopped).toBe(true);

    setJobs([job("running"), { ...job("queued"), export_id: "exp-2" }]);
    await refetchList();
    await advance(0);
    expect(result.current.pollingStopped).toBe(false);
  });
});
