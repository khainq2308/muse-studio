import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssetNeed } from "@/entities/story-bible/needs";
import { ScriptNeedsPanel } from "@/features/script-studio/components/script-needs-panel";
import type { StoryBibleEntry } from "@/features/script-studio/state";

afterEach(() => cleanup());

const phone = { code_name: "PHONE", display_name: "Điện thoại" } as StoryBibleEntry;
const needs: AssetNeed[] = [
  { code: "KOGORO", kind: "character", ready: false, shotCount: 3 },
  { code: "PHONE", kind: "prop", entry: phone, ready: false, shotCount: 2 },
  { code: "RAN", kind: "character", ready: true, shotCount: 5 },
];

describe("ScriptNeedsPanel", () => {
  it("lists the missing assets with the action that fixes each", async () => {
    const user = userEvent.setup();
    const onAddReference = vi.fn();
    const onNew = vi.fn();
    render(
      <ScriptNeedsPanel
        needs={needs}
        disabled={false}
        onAddReference={onAddReference}
        onNew={onNew}
      />,
    );

    expect(screen.getByTestId("script-needs")).toHaveTextContent("1/3 sẵn sàng");
    const kogoro = screen.getByTestId("script-need-KOGORO");
    expect(kogoro).toHaveTextContent("Chưa có trong Story Bible");
    await user.click(within(kogoro).getByRole("button", { name: /Tạo mục/ }));
    expect(onNew).toHaveBeenCalled();

    const prop = screen.getByTestId("script-need-PHONE");
    expect(prop).toHaveTextContent("Điện thoại");
    expect(prop).toHaveTextContent("Chưa có ảnh tham chiếu");
    await user.click(within(prop).getByRole("button", { name: /Thêm ảnh/ }));
    expect(onAddReference).toHaveBeenCalledWith(phone);
    expect(screen.queryByTestId("script-need-RAN")).not.toBeInTheDocument();
  });

  it("says when every asset is ready", () => {
    render(
      <ScriptNeedsPanel
        needs={[{ code: "RAN", kind: "character", ready: true, shotCount: 1 }]}
        disabled={false}
        onAddReference={vi.fn()}
        onNew={vi.fn()}
      />,
    );
    expect(screen.getByTestId("script-needs")).toHaveTextContent(
      "Mọi tài sản kịch bản nhắc tới đều có ảnh tham chiếu.",
    );
  });
});
