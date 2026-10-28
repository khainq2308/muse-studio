import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Connection } from "@/entities/connection/api";
import { connectionsNotSendingVideoReferences } from "@/features/script-studio/attention";
import { StoryBiblePanel } from "@/features/script-studio/components/story-bible-panel";
import type { StoryBibleEntry } from "@/features/script-studio/state";

afterEach(cleanup);

const shot = (overrides: Record<string, unknown>) =>
  ({
    subject_codes: ["char_linh"],
    location_code: "",
    prop_codes: [],
    reference_asset_ids: [],
    first_frame_asset_id: null,
    continuity_mode: "standard",
    previous_shot_id: null,
    lint_report: [],
    ...overrides,
  }) as never;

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

function renderPanel(
  entries: StoryBibleEntry[],
  referencesNotSentBy: readonly string[],
  shots: readonly never[] = [],
) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <StoryBiblePanel
        entries={entries}
        shots={shots}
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
      />
    </QueryClientProvider>,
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
  it("counts the shots that carry the references through a first frame", () => {
    const withRef = { ...lockedEntry, reference_asset_ids: ["ast_ref"] };
    renderPanel(
      [withRef],
      ["www gateway"],
      [
        shot({ first_frame_asset_id: "ast_ff" }),
        shot({}),
        // Chained shots take their frame from the shot before; they are not counted.
        shot({ continuity_mode: "frame_chain", previous_shot_id: "sht_prev" }),
      ],
    );
    const notice = screen.getByTestId("story-bible-references-not-sent");
    expect(notice).toHaveTextContent("1/2 shot đã có khung đầu");
    expect(notice).toHaveTextContent("1 shot chưa có khung đầu");
  });

  it("is a quiet note once every such shot has its first frame", () => {
    const withRef = { ...lockedEntry, reference_asset_ids: ["ast_ref"] };
    renderPanel([withRef], ["www gateway"], [shot({ first_frame_asset_id: "ast_ff" })]);
    const notice = screen.getByTestId("story-bible-references-not-sent");
    expect(notice).toHaveTextContent("1/1 shot đã có khung đầu");
    expect(notice).not.toHaveTextContent("chưa có khung đầu");
  });

  it("is absent when every connection sends references", () => {
    renderPanel([{ ...lockedEntry, reference_asset_ids: ["ast_ref"] }], [], [shot({})]);
    expect(screen.queryByTestId("story-bible-references-not-sent")).toBeNull();
  });

  it("is absent when no entry uses references", () => {
    renderPanel([{ ...lockedEntry, requires_reference_lock: false }], ["www gateway"]);
    expect(screen.queryByTestId("story-bible-references-not-sent")).toBeNull();
  });
});
