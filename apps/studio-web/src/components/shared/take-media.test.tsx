import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TakeMedia, type OnDemandVideo } from "@/components/shared/take-media";

const ON_DEMAND: OnDemandVideo = {
  posterAssetId: "poster-1",
  loadLabel: "Load video",
  hint: "Loads the whole file",
  tooLargeMessage: "Too large to preview",
};

function png(): Response {
  return new Response(new Blob(["png"], { type: "image/png" }), {
    status: 200,
    headers: { "content-type": "image/png" },
  });
}

function stubFetch(handler: (path: string) => Response) {
  const fetchMock = vi.fn<typeof fetch>(async (input) => handler(new URL(String(input)).pathname));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function paths(fetchMock: ReturnType<typeof stubFetch>) {
  return fetchMock.mock.calls.map(([input]) => new URL(String(input)).pathname);
}

function mount(onDemand: OnDemandVideo = ON_DEMAND) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <TakeMedia
        assetId="video-1"
        label="Rendered preview"
        maxBytes={1024}
        variant="hero"
        fill
        still={false}
        onDemand={onDemand}
      />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal(
    "URL",
    Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => {} }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("TakeMedia on-demand video", () => {
  it("shows the poster and a load button and does not fetch the video on its own", async () => {
    const fetchMock = stubFetch(() => png());
    mount();

    expect(screen.getByRole("button", { name: /Load video/ })).toBeInTheDocument();
    expect(screen.getByText("Loads the whole file")).toBeInTheDocument();
    await waitFor(() => expect(paths(fetchMock)).toContain("/api/v1/assets/poster-1/download"));
    expect(paths(fetchMock)).not.toContain("/api/v1/assets/video-1/download");
  });

  it("fetches and plays the video only after the button is pressed", async () => {
    const fetchMock = stubFetch((path) =>
      path.includes("video-1")
        ? new Response(new Blob(["mp4"], { type: "video/mp4" }), {
            headers: { "content-type": "video/mp4" },
          })
        : png(),
    );
    mount();
    await waitFor(() => expect(paths(fetchMock)).toContain("/api/v1/assets/poster-1/download"));

    fireEvent.click(screen.getByRole("button", { name: /Load video/ }));

    expect(await screen.findByTestId("take-media-video")).toBeInTheDocument();
    expect(paths(fetchMock)).toContain("/api/v1/assets/video-1/download");
  });

  it("keeps the poster and explains an over-limit file instead of showing an error box", async () => {
    stubFetch((path) =>
      path.includes("video-1")
        ? new Response(new Uint8Array(8), {
            headers: { "content-type": "video/mp4", "content-length": "999999" },
          })
        : png(),
    );
    mount();

    fireEvent.click(screen.getByRole("button", { name: /Load video/ }));

    expect(await screen.findByTestId("take-media-too-large")).toHaveTextContent(
      "Too large to preview",
    );
    expect(screen.queryByRole("button", { name: /Load video/ })).toBeNull();
    expect(screen.queryByTestId("take-media-video")).toBeNull();
  });
});
