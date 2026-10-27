import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: unknown }) => <a href="/">{children as string}</a>,
}));

import { ShotGenerateConfirm } from "@/features/shot-board/components/shot-generate-confirm";
import type { GenerationTaskType } from "@/features/shot-board/state";
import { makeConnection, makeShot } from "@/features/shot-board/test-fixtures";

afterEach(cleanup);

const NO_FRAME = "Shot này chưa có khung đầu: video sẽ chỉ dựa vào mô tả chữ";
const VIA_FRAME = "Ảnh tham chiếu đến video qua khung đầu của shot";

function renderConfirm({
  referencesSupported,
  references,
  taskType = "video",
  subjects = [],
  firstFrame = null,
}: {
  referencesSupported: boolean;
  references: string[];
  taskType?: GenerationTaskType;
  subjects?: string[];
  firstFrame?: string | null;
}) {
  return render(
    <ShotGenerateConfirm
      shot={makeShot({
        reference_asset_ids: references,
        subject_codes: subjects,
        first_frame_asset_id: firstFrame,
      })}
      connection={makeConnection({
        provider_type: "muse2api",
        name: "Gateway",
        video_references_supported: referencesSupported,
      })}
      modelId="veo-3"
      taskType={taskType}
      isSubmitting={false}
      onConfirm={() => {}}
      onCancel={() => {}}
    />,
  );
}

describe("ShotGenerateConfirm reference delivery notice", () => {
  it("warns when references can reach the video only through a first frame the shot lacks", () => {
    renderConfirm({ referencesSupported: false, references: [], subjects: ["char_conan"] });
    expect(screen.getByTestId("generate-references-not-sent")).toHaveTextContent(NO_FRAME);
  });

  it("only notes the first-frame route when the shot has its first frame", () => {
    renderConfirm({ referencesSupported: false, references: ["ast_ref1"], firstFrame: "ast_ff" });
    expect(screen.getByTestId("generate-references-not-sent")).toHaveTextContent(VIA_FRAME);
  });

  it("stays silent when the connection sends references", () => {
    renderConfirm({ referencesSupported: true, references: ["ast_ref1"] });
    expect(screen.queryByTestId("generate-references-not-sent")).toBeNull();
  });

  it("stays silent when the shot uses no references or characters", () => {
    renderConfirm({ referencesSupported: false, references: [] });
    expect(screen.queryByTestId("generate-references-not-sent")).toBeNull();
  });

  it("stays silent for image tasks, whose payload carries references", () => {
    renderConfirm({ referencesSupported: false, references: ["ast_ref1"], taskType: "image" });
    expect(screen.queryByTestId("generate-references-not-sent")).toBeNull();
  });
});
