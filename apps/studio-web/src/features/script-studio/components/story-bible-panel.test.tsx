import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Connection } from "@/entities/connection/api";
import { connectionsNotSendingVideoReferences } from "@/features/script-studio/attention";
import { StoryBiblePanel } from "@/features/script-studio/components/story-bible-panel";
import type { StoryBibleEntry } from "@/features/script-studio/state";

afterEach(cleanup);

const NOT_SENT = "Ảnh tham chiếu sẽ không được gửi tới nhà cung cấp với cấu hình hiện tại";

function makeConnection(overrides: Partial<Connection>): Connection {
  return {
    id: "conn-1",
    name: "Gateway",
    provider_type: "muse2api",
    base_url: "https://gateway.example",
    api_key_masked: "****",
    proxy_display_host: null,
    timeout_seconds: 30,
    max_concurrency: 2,
    enabled: true,
    health_state: "healthy",
    latency_ms: null,
    capabilities_snapshot: {},
    last_error_redacted: null,
    last_checked_at: null,
    video_references_supported: true,
    ...overrides,
  };
}

const lockedEntry: StoryBibleEntry = {
  id: "bib_1",
  entry_type: "character",
  code_name: "char_linh",
  display_name: "Detective Linh",
  immutable_traits: "",
  mutable_attributes: {},
  reference_asset_ids: [],
  requires_reference_lock: true,
};

function renderPanel(entries: StoryBibleEntry[], referencesNotSentBy: readonly string[]) {
  return render(
    <StoryBiblePanel
      entries={entries}
      shots={[]}
      shotCountsKnown
      isPending={false}
      errorMessage={null}
      onRetry={() => {}}
      attentionItems={[]}
      editor={null}
      isEditorBusy={false}
      onNew={() => {}}
      onEdit={() => {}}
      onAddReference={() => {}}
      referencesNotSentBy={referencesNotSentBy}
    />,
  );
}

describe("connectionsNotSendingVideoReferences", () => {
  it("names enabled connections whose video payload has no reference field", () => {
    expect(
      connectionsNotSendingVideoReferences([
        makeConnection({ name: "www gateway", video_references_supported: false }),
        makeConnection({ name: "compat gateway", video_references_supported: true }),
        makeConnection({ name: "disabled", video_references_supported: false, enabled: false }),
      ]),
    ).toEqual(["www gateway"]);
    expect(connectionsNotSendingVideoReferences(undefined)).toEqual([]);
  });
});

describe("StoryBiblePanel reference delivery notice", () => {
  it("says references will not be sent when a connection drops them", () => {
    renderPanel([lockedEntry], ["www gateway"]);
    const notice = screen.getByTestId("story-bible-references-not-sent");
    expect(notice).toHaveTextContent(NOT_SENT);
    expect(notice).toHaveTextContent("www gateway");
  });

  it("is absent when every connection sends references", () => {
    renderPanel([lockedEntry], []);
    expect(screen.queryByTestId("story-bible-references-not-sent")).toBeNull();
  });

  it("is absent when no entry uses references", () => {
    renderPanel([{ ...lockedEntry, requires_reference_lock: false }], ["www gateway"]);
    expect(screen.queryByTestId("story-bible-references-not-sent")).toBeNull();
  });
});
