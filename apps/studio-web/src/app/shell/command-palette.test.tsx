import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useCallback, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ navigate: vi.fn() }));

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("@/entities/project/api", () => ({
  useProjects: () => ({
    data: [{ id: "project-b", name: "Paper Moon", aspect_ratio: "16:9", fps: 24 }],
  }),
}));
vi.mock("@/entities/shot/api", () => ({
  useProjectShots: () => ({
    data: [{ id: "shot-7", scene_id: "scene-1", sequence_index: 2, title: "Dome opens" }],
  }),
}));

import { CommandPalette } from "@/app/shell/command-palette";
import { useCommandPaletteShortcut } from "@/app/shell/use-command-palette-shortcut";
import i18n from "@/lib/i18n";
import { useThemeStore } from "@/lib/stores/theme-store";
import { clearStoredThemePreference } from "@/lib/theme/storage";

function Harness() {
  const [open, setOpen] = useState(false);
  const toggle = useCallback(() => setOpen((value) => !value), []);
  useCommandPaletteShortcut(toggle);
  return <CommandPalette open={open} onOpenChange={setOpen} projectId="project-a" />;
}

beforeEach(() => {
  // cmdk measures its list and scrolls the active item into view; jsdom has neither API.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView = vi.fn();
  mocks.navigate.mockReset();
  useThemeStore.setState({ preference: "dark", resolved: "dark" });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  clearStoredThemePreference();
  delete document.documentElement.dataset.theme;
});

describe("CommandPalette", () => {
  it("opens with Ctrl+K and jumps to a shot of the open project", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.keyboard("{Control>}k{/Control}");
    const input = await screen.findByPlaceholderText(/Tìm dự án, shot/);
    await user.type(input, "dome");
    await user.click(screen.getByRole("option", { name: /Shot 2 · Dome opens/ }));

    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/projects/$projectId/$module",
      params: { projectId: "project-a", module: "shot-board" },
      search: { shot: "shot-7" },
    });
    expect(screen.queryByPlaceholderText(/Tìm dự án, shot/)).toBeNull();
  });

  it("switches projects, stages and the theme", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.keyboard("{Control>}k{/Control}");
    await user.click(await screen.findByRole("option", { name: /Paper Moon/ }));
    expect(mocks.navigate).toHaveBeenLastCalledWith({
      to: "/projects/$projectId/$module",
      params: { projectId: "project-b", module: "shot-board" },
    });

    await user.keyboard("{Control>}k{/Control}");
    await user.click(await screen.findByRole("option", { name: "Dựng" }));
    expect(mocks.navigate).toHaveBeenLastCalledWith({
      to: "/projects/$projectId/$module",
      params: { projectId: "project-a", module: "timeline-editor" },
    });

    await user.keyboard("{Control>}k{/Control}");
    await user.click(await screen.findByRole("option", { name: "Giao diện: Sáng" }));
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("finds Vietnamese labels typed without diacritics", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.keyboard("{Control>}k{/Control}");
    await user.type(await screen.findByPlaceholderText(/Tìm dự án, shot/), "kich ban");

    expect(await screen.findByRole("option", { name: "Kịch bản" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Dựng" })).toBeNull();
  });

  it("does not match a shot by typing part of its id as a label", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.keyboard("{Control>}k{/Control}");
    await user.type(await screen.findByPlaceholderText(/Tìm dự án, shot/), "dome");
    expect(screen.getByRole("option", { name: /Dome opens/ })).toHaveAttribute(
      "data-value",
      expect.not.stringContaining("shot-7"),
    );
  });

  it("lists the real hotkeys in a Keyboard shortcuts group", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.keyboard("{Control>}k{/Control}");
    await user.type(await screen.findByPlaceholderText(/Tìm dự án, shot/), "phim tat");

    expect(await screen.findByText("Phím tắt")).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Mở bảng lệnh/ })).toHaveTextContent("⌘K");
    expect(screen.getByRole("option", { name: /Sinh take/ })).toHaveTextContent("G");
    expect(screen.getByRole("option", { name: /Lưu thay đổi/ })).toHaveTextContent("⌘S");
  });

  it("ignores Ctrl+K while an input method is composing", async () => {
    render(<Harness />);
    fireEvent.keyDown(window, { key: "k", ctrlKey: true, isComposing: true });
    expect(screen.queryByPlaceholderText(/Tìm dự án, shot/)).toBeNull();
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(await screen.findByPlaceholderText(/Tìm dự án, shot/)).toBeInTheDocument();
  });

  it("keeps the palette open and reports a failed language change", async () => {
    const user = userEvent.setup();
    const change = vi.spyOn(i18n, "changeLanguage").mockRejectedValueOnce(new Error("offline"));
    render(<Harness />);

    await user.keyboard("{Control>}k{/Control}");
    await user.click(await screen.findByRole("option", { name: "English" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/Không đổi được ngôn ngữ/);
    expect(screen.getByPlaceholderText(/Tìm dự án, shot/)).toBeInTheDocument();
    change.mockRestore();
  });
});
