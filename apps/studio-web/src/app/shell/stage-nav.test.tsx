import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    params,
    "aria-current": ariaCurrent,
    "aria-label": ariaLabel,
  }: {
    children: unknown;
    params: { projectId: string; module: string };
    "aria-current"?: "page";
    "aria-label"?: string;
  }) => (
    <a
      href={`/projects/${params.projectId}/${params.module}`}
      aria-current={ariaCurrent}
      aria-label={ariaLabel}
    >
      {children as string}
    </a>
  ),
}));

import { StageNav } from "@/app/shell/stage-nav";

afterEach(() => cleanup());

describe("StageNav", () => {
  it("lists the production stages in order and marks the open one", () => {
    render(<StageNav projectId="project-a" activeModule="shot-board" />);

    const nav = screen.getByRole("navigation", { name: "Module dự án" });
    const steps = within(within(nav).getByRole("list", { name: "Các bước sản xuất" })).getAllByRole(
      "link",
    );
    expect(steps.map((link) => link.textContent)).toEqual([
      "Kịch bản",
      "Nhân vật & DNA",
      "Bối cảnh",
      "Shot",
      "Dựng",
      "Xuất",
    ]);
    expect(steps[2]).toHaveAttribute("href", "/projects/project-a/set-design");
    expect(steps[3]).toHaveAttribute("aria-current", "page");
    expect(steps[3]).toHaveAttribute("href", "/projects/project-a/shot-board");
    expect(steps[0]).not.toHaveAttribute("aria-current");
  });

  it("offers workflow and settings as named tool links and keeps workspace tools out", () => {
    render(<StageNav projectId="project-a" activeModule="settings" />);

    const nav = screen.getByRole("navigation", { name: "Module dự án" });
    const tools = within(nav).getByRole("list", { name: "Công cụ dự án khác" });
    expect(within(tools).getByRole("link", { name: "Workflow" })).toHaveAttribute(
      "href",
      "/projects/project-a/workflow-canvas",
    );
    expect(within(tools).getByRole("link", { name: "Cài đặt dự án" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(within(nav).queryByRole("link", { name: /Kết nối|Hệ thống/ })).toBeNull();
  });
});
