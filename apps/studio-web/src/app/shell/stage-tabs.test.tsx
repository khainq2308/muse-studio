import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    params,
    "aria-current": ariaCurrent,
  }: {
    children: unknown;
    params: { projectId: string; module: string };
    "aria-current"?: "page";
  }) => (
    <a href={`/projects/${params.projectId}/${params.module}`} aria-current={ariaCurrent}>
      {children as string}
    </a>
  ),
}));

import { hasStageTabs } from "@/app/project-modules";
import { StageTabs } from "@/app/shell/stage-tabs";

afterEach(() => cleanup());

describe("StageTabs", () => {
  it("shows the parts of the assets stage and marks the open one", () => {
    render(<StageTabs projectId="project-a" module="set-design" />);

    const nav = screen.getByRole("navigation", { name: "Các phần của bước" });
    const links = within(nav).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual(["Nhân vật", "Phim trường", "Đạo cụ"]);
    expect(links[0]).toHaveAttribute("href", "/projects/project-a/character-dna");
    expect(links[1]).toHaveAttribute("aria-current", "page");
  });

  it("splits edit & export into the timeline and the export page", () => {
    render(<StageTabs projectId="project-a" module="deliver" />);

    const links = within(screen.getByRole("navigation")).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual(["Dựng", "Xuất"]);
    expect(links[1]).toHaveAttribute("aria-current", "page");
  });

  it("renders nothing for a single-module stage or a tool", () => {
    expect(hasStageTabs("shot-board")).toBe(false);
    expect(hasStageTabs("settings")).toBe(false);
    const { container } = render(<StageTabs projectId="project-a" module="shot-board" />);
    expect(container).toBeEmptyDOMElement();
  });
});
