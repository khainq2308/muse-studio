import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: unknown }) => <a href="/">{children as string}</a>,
}));

import { ShotGenerateConfirm } from "@/features/shot-board/components/shot-generate-confirm";
import type { GenerationTaskType } from "@/features/shot-board/state";
import { makeConnection, makeShot } from "@/features/shot-board/test-fixtures";

afterEach(cleanup);

const NOT_SENT = "Ảnh tham chiếu sẽ không được gửi tới nhà cung cấp với cấu hình hiện tại";

function renderConfirm({
  referencesSupported,
  references,
  taskType = "video",
}: {
  referencesSupported: boolean;
  references: string[];
  taskType?: GenerationTaskType;
}) {
  return render(
    <ShotGenerateConfirm
      shot={makeShot({ reference_asset_ids: references })}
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
  it("warns that the shot's reference images will not reach the provider", () => {
    renderConfirm({ referencesSupported: false, references: ["ast_ref1", "ast_ref2"] });
    const notice = screen.getByTestId("generate-references-not-sent");
    expect(notice).toHaveTextContent(NOT_SENT);
    expect(notice).toHaveTextContent("2 ảnh tham chiếu");
  });

  it("stays silent when the connection sends references", () => {
    renderConfirm({ referencesSupported: true, references: ["ast_ref1"] });
    expect(screen.queryByTestId("generate-references-not-sent")).toBeNull();
  });

  it("stays silent when the shot has no reference images", () => {
    renderConfirm({ referencesSupported: false, references: [] });
    expect(screen.queryByTestId("generate-references-not-sent")).toBeNull();
  });

  it("stays silent for image tasks, whose payload carries references", () => {
    renderConfirm({ referencesSupported: false, references: ["ast_ref1"], taskType: "image" });
    expect(screen.queryByTestId("generate-references-not-sent")).toBeNull();
  });
});
