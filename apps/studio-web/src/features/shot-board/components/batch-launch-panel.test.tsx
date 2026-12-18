import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: unknown }) => <a href="/">{children as string}</a>,
}));

import { BatchLaunchPanel } from "@/features/shot-board/components/batch-launch-panel";
import { makeBatchResult, makeConnection, makeShot } from "@/features/shot-board/test-fixtures";

afterEach(() => cleanup());

const shots = [
  makeShot({ id: "shot-1", sequence_index: 1, title: "Hero enters" }),
  makeShot({
    id: "shot-2",
    sequence_index: 2,
    title: "Chase",
    continuity_mode: "frame_chain",
    previous_shot_id: "shot-1",
    lint_report: [
      { code: "MISSING_REF", severity: "blocker", message: "Reference missing", field: null },
    ],
  }),
  makeShot({ id: "shot-3", scene_id: "scene-2", sequence_index: 3, title: "Rooftop" }),
];

function panelProps(
  onLaunch: () => void,
  overrides: Partial<Parameters<typeof BatchLaunchPanel>[0]> = {},
): Parameters<typeof BatchLaunchPanel>[0] {
  return {
    projectId: "project-1",
    shots,
    sceneIds: ["scene-1", "scene-2"],
    connection: makeConnection({ provider_type: "muse2api", name: "Live gateway" }),
    modelId: "muse-video-v1",
    taskType: "video",
    isLaunching: false,
    result: null,
    errorMessage: null,
    onLaunch,
    ...overrides,
  };
}

function renderPanel(overrides: Partial<Parameters<typeof BatchLaunchPanel>[0]> = {}) {
  const onLaunch = vi.fn();
  const view = render(<BatchLaunchPanel {...panelProps(onLaunch, overrides)} />);
  return { onLaunch, view, props: panelProps(onLaunch, overrides) };
}

describe("BatchLaunchPanel", () => {
  it("does not stay stuck in confirming when the connection disappears behind the dialog", async () => {
    const user = userEvent.setup();
    const { view, props } = renderPanel();

    await user.click(screen.getByRole("button", { name: "Khởi chạy hàng loạt" }));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();

    view.rerender(<BatchLaunchPanel {...props} connection={undefined} />);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    // The launch control is back (disabled by the missing connection), not hidden.
    expect(screen.getByRole("button", { name: "Khởi chạy hàng loạt" })).toBeDisabled();
    expect(screen.getByLabelText("Phạm vi")).toBeEnabled();

    // The connection returns: the panel is idle, not silently re-opening a stale confirmation.
    view.rerender(<BatchLaunchPanel {...props} />);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Khởi chạy hàng loạt" })).toBeEnabled();
  });

  it("returns focus to the panel heading when the launch button is disabled after confirming", async () => {
    const user = userEvent.setup();
    const { view, props } = renderPanel();

    await user.click(screen.getByRole("button", { name: "Khởi chạy hàng loạt" }));
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Xác nhận khởi chạy" }),
    );
    view.rerender(<BatchLaunchPanel {...props} isLaunching />);

    const heading = screen.getByRole("heading", { name: "Sinh hàng loạt" });
    expect(screen.getByRole("button", { name: "Đang khởi chạy..." })).toBeDisabled();
    expect(heading).toHaveFocus();
  });

  it("returns focus to the launch button after cancelling the confirmation", async () => {
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByRole("button", { name: "Khởi chạy hàng loạt" }));
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Tiếp tục chỉnh sửa" }),
    );
    expect(screen.getByRole("button", { name: "Khởi chạy hàng loạt" })).toHaveFocus();
  });

  it("confirms provider, model and shot count before launching a scene batch", async () => {
    const user = userEvent.setup();
    const { onLaunch } = renderPanel();

    await user.selectOptions(screen.getByLabelText("Phạm vi"), "scene-1");
    await user.click(screen.getByRole("button", { name: "Khởi chạy hàng loạt" }));

    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent("Khởi chạy hàng loạt cho 2 shot?");
    expect(dialog).toHaveTextContent("Live gateway");
    expect(dialog).toHaveTextContent("Nhà cung cấp thật (muse2api): có thể tốn quota");
    expect(dialog).toHaveTextContent("muse-video-v1");
    expect(onLaunch).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("button", { name: "Xác nhận khởi chạy" }));
    expect(onLaunch).toHaveBeenCalledWith({
      connection_id: "conn-mock",
      model_id: "muse-video-v1",
      only_changed: true,
      require_first_frame_qc: true,
      scene_id: "scene-1",
    });
  });

  it("launches exactly the shots picked on the storyboard with a fixed scope", async () => {
    const user = userEvent.setup();
    const { onLaunch } = renderPanel({ selectedShotIds: ["shot-1", "shot-3"] });

    expect(screen.getByTestId("batch-scope-selected")).toHaveTextContent("2 shot đã chọn");
    expect(screen.queryByRole("combobox", { name: "Phạm vi" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Khởi chạy hàng loạt" }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent("Khởi chạy hàng loạt cho 2 shot?");
    await user.click(within(dialog).getByRole("button", { name: "Xác nhận khởi chạy" }));
    expect(onLaunch).toHaveBeenCalledWith({
      connection_id: "conn-mock",
      model_id: "muse-video-v1",
      only_changed: true,
      require_first_frame_qc: true,
      shot_ids: ["shot-1", "shot-3"],
    });
  });

  it("requires a separate acknowledgement before running all shots regardless of changes", async () => {
    const user = userEvent.setup();
    const { onLaunch } = renderPanel();

    await user.click(screen.getByLabelText(/Chạy tất cả, bất kể có thay đổi hay không/));
    await user.click(screen.getByRole("button", { name: "Khởi chạy hàng loạt" }));
    const confirm = screen.getByRole("button", { name: "Xác nhận khởi chạy" });
    expect(confirm).toBeDisabled();
    expect(screen.getByRole("alertdialog")).toHaveTextContent(
      "Toàn bộ 3 shot trong phạm vi sẽ được render lại",
    );

    await user.click(screen.getByLabelText(/toàn bộ 3 shot sẽ được chạy lại/));
    await user.click(confirm);
    expect(onLaunch).toHaveBeenCalledWith(
      expect.objectContaining({ only_changed: false, model_id: "muse-video-v1" }),
    );
    expect(onLaunch.mock.calls[0]?.[0]).not.toHaveProperty("scene_id");
  });

  it("labels the mock provider as free and refuses to launch with an image output", () => {
    renderPanel({ connection: makeConnection(), taskType: "image" });
    expect(screen.getByRole("button", { name: "Khởi chạy hàng loạt" })).toBeDisabled();
    expect(screen.getByText(/Sinh hàng loạt chỉ xuất video/)).toBeInTheDocument();
  });

  it("renders frame-chain warnings with affected shots and blocked shots with reasons", () => {
    renderPanel({
      result: makeBatchResult({
        warnings: [
          {
            code: "frame_chain_continuity_not_guaranteed",
            message: "Connection 'Live gateway' first-frame conditioning is 'unknown'.",
            shot_ids: ["shot-2", "shot-unknown"],
          },
        ],
      }),
    });

    const result = screen.getByTestId("batch-launch-result");
    expect(within(result).getByRole("status")).toHaveTextContent(
      "Đợt bat_0001: 1 vào hàng đợi, 1 bỏ qua, 1 bị chặn trên tổng 3 shot.",
    );
    const warning = within(result).getByTestId("batch-warning");
    expect(warning).toHaveAttribute("data-code", "frame_chain_continuity_not_guaranteed");
    expect(warning).toHaveTextContent("Không đảm bảo nối khung liền mạch");
    expect(warning).toHaveTextContent("first-frame conditioning is 'unknown'");
    expect(
      within(warning)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Shot 2 · Chase", "shot-unknown"]);
    expect(within(result).getByTestId("batch-blocked-shots")).toHaveTextContent(
      "Shot 2 · Chase: Bị chặn: Reference missing",
    );
    expect(result).toHaveTextContent(
      "Bỏ qua (không thay đổi hoặc đã có tác vụ xử lý): Shot 3 · Rooftop",
    );
    expect(
      within(result).getByText("Theo dõi tiến độ trong Hàng đợi sinh media"),
    ).toBeInTheDocument();
  });
  it("holds back shots whose first frame has not passed the check unless unticked", async () => {
    // On by default since 2026-12-18: frames the check flagged went to video and kept their faults.
    const user = userEvent.setup();
    const { onLaunch } = renderPanel();

    const gate = screen.getByLabelText(/Chỉ tạo video khi khung đầu đã đạt kiểm tra/);
    expect(gate).toBeChecked();
    await user.click(gate);
    await user.click(screen.getByRole("button", { name: "Khởi chạy hàng loạt" }));
    await user.click(screen.getByRole("button", { name: "Xác nhận khởi chạy" }));
    expect(onLaunch).toHaveBeenCalledWith(
      expect.objectContaining({ require_first_frame_qc: false, only_changed: true }),
    );
  });

  it("names the shots the first-frame check held back", () => {
    renderPanel({
      result: makeBatchResult({
        blocked_shot_ids: ["shot-1"],
        warnings: [
          {
            code: "first_frame_qc_not_passed",
            message: "1 shot chưa được tạo video vì khung đầu chưa qua kiểm tra.",
            shot_ids: ["shot-1"],
          },
        ],
      }),
    });
    const result = screen.getByTestId("batch-launch-result");
    expect(within(result).getByTestId("batch-warning")).toHaveTextContent(
      "Khung đầu chưa đạt kiểm tra",
    );
    expect(within(result).getByTestId("batch-blocked-shots")).toHaveTextContent(
      "Shot 1 · Hero enters: Khung đầu chưa đạt kiểm tra (đang chờ, cần xem lại hoặc chưa kiểm tra).",
    );
  });
});
