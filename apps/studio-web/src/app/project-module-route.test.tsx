import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  blocker: { status: "idle" as "idle" | "blocked", proceed: vi.fn(), reset: vi.fn() },
  params: { projectId: "project-a", module: "queue-monitor" },
  mounts: [] as string[],
  projects: {
    isPending: false,
    isSuccess: true,
    data: [{ id: "project-a" }, { id: "project-b" }] as Array<{ id: string }> | undefined,
  },
  lastBlockerOpts: undefined as
    | {
        shouldBlockFn?: (args: {
          current: { pathname: string };
          next: { pathname: string };
        }) => boolean;
        enableBeforeUnload?: () => boolean;
      }
    | undefined,
  onScriptDirtyChange: undefined as ((dirty: boolean) => void) | undefined,
  onEditDirtyChange: undefined as ((dirty: boolean) => void) | undefined,
  onShotUnsavedWorkChange: undefined as ((unsaved: boolean) => void) | undefined,
}));

vi.mock("@tanstack/react-router", () => ({
  useParams: () => mocks.params,
  useSearch: () => ({}),
  useNavigate: () => () => Promise.resolve(),
  useBlocker: (opts: unknown) => {
    mocks.lastBlockerOpts = opts as typeof mocks.lastBlockerOpts;
    return mocks.blocker;
  },
  Link: ({
    children,
    to,
    params,
    "aria-current": ariaCurrent,
  }: {
    children: unknown;
    to: string;
    params?: { projectId: string; module: string };
    "aria-current"?: "page";
  }) => (
    <a
      href={params ? `/projects/${params.projectId}/${params.module}` : to}
      aria-current={ariaCurrent}
    >
      {children as string}
    </a>
  ),
}));

vi.mock("@/entities/project/api", () => ({
  useProjects: () => mocks.projects,
}));

vi.mock("@/features/queue-monitor", async () => {
  const { useEffect } = await import("react");
  return {
    default: function QueueMonitorStub({ projectId }: { projectId: string }) {
      useEffect(() => {
        mocks.mounts.push(projectId);
      }, []); // eslint-disable-line react-hooks/exhaustive-deps
      return <div data-testid="queue-stub">{projectId}</div>;
    },
  };
});

vi.mock("@/features/shot-board", () => ({
  default: function ShotBoardStub({
    projectId,
    onUnsavedWorkChange,
  }: {
    projectId: string;
    onUnsavedWorkChange?: (unsaved: boolean) => void;
  }) {
    mocks.onShotUnsavedWorkChange = onUnsavedWorkChange;
    return <div data-testid="shot-board-stub">{projectId}</div>;
  },
}));

vi.mock("@/features/script-studio", () => ({
  default: function ScriptStudioStub({
    projectId,
    onDirtyChange,
  }: {
    projectId: string;
    onDirtyChange?: (dirty: boolean) => void;
  }) {
    mocks.onScriptDirtyChange = onDirtyChange;
    return <div data-testid="script-studio-stub">{projectId}</div>;
  },
}));

vi.mock("@/features/workflow-canvas", () => ({
  default: function WorkflowCanvasStub({ projectId }: { projectId: string }) {
    return <div data-testid="workflow-canvas-stub">{projectId}</div>;
  },
}));

vi.mock("@/features/timeline-editor", () => ({
  default: function TimelineEditorStub({
    projectId,
    onDirtyChange,
  }: {
    projectId: string;
    onDirtyChange?: (dirty: boolean) => void;
  }) {
    mocks.onEditDirtyChange = onDirtyChange;
    return <div data-testid="timeline-editor-stub">{projectId}</div>;
  },
  DeliverPage: function DeliverStub({ projectId }: { projectId: string }) {
    return <div data-testid="deliver-stub">{projectId}</div>;
  },
}));

vi.mock("@/features/projects", () => ({
  ProjectSettingsPage: function ProjectSettingsStub({ projectId }: { projectId: string }) {
    return <div data-testid="project-settings-stub">{projectId}</div>;
  },
}));

vi.mock("@/features/system-ops", () => ({
  ProjectDataPage: function ProjectDataStub({ projectId }: { projectId: string }) {
    return <div data-testid="project-data-stub">{projectId}</div>;
  },
}));

import ProjectModuleRoute from "@/app/project-module-route";

beforeEach(() => {
  mocks.params = { projectId: "project-a", module: "queue-monitor" };
  mocks.mounts = [];
  mocks.projects = {
    isPending: false,
    isSuccess: true,
    data: [{ id: "project-a" }, { id: "project-b" }],
  };
});

afterEach(() => cleanup());

describe("ProjectModuleRoute", () => {
  it("remounts the queue monitor when the project changes", async () => {
    const { rerender } = render(<ProjectModuleRoute />);
    expect((await screen.findByTestId("queue-stub")).textContent).toBe("project-a");

    mocks.params = { projectId: "project-b", module: "queue-monitor" };
    rerender(<ProjectModuleRoute />);

    expect((await screen.findByTestId("queue-stub")).textContent).toBe("project-b");
    await waitFor(() => expect(mocks.mounts).toEqual(["project-a", "project-b"]));
  });

  it("renders the Shot Board module", async () => {
    mocks.params = { projectId: "project-a", module: "shot-board" };
    render(<ProjectModuleRoute />);

    expect((await screen.findByTestId("shot-board-stub")).textContent).toBe("project-a");
    expect(screen.queryByTestId("project-module-placeholder")).toBeNull();
    // Module navigation moved to the app shell's project bar (see shell/stage-nav.test.tsx).
    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it("renders the Script Studio module", async () => {
    mocks.params = { projectId: "project-a", module: "script-studio" };
    render(<ProjectModuleRoute />);

    expect((await screen.findByTestId("script-studio-stub")).textContent).toBe("project-a");
    expect(screen.queryByTestId("project-module-placeholder")).toBeNull();
  });

  it("composes project settings with the project's backups and assets", async () => {
    mocks.params = { projectId: "project-a", module: "settings" };
    render(<ProjectModuleRoute />);

    expect((await screen.findByTestId("project-settings-stub")).textContent).toBe("project-a");
    expect((await screen.findByTestId("project-data-stub")).textContent).toBe("project-a");
  });

  it("renders the Workflow Automation and Timeline & Export modules", async () => {
    for (const [module, testId] of [
      ["workflow-canvas", "workflow-canvas-stub"],
      ["timeline-editor", "timeline-editor-stub"],
      ["deliver", "deliver-stub"],
    ] as const) {
      mocks.params = { projectId: "project-a", module };
      const { unmount } = render(<ProjectModuleRoute />);
      expect((await screen.findByTestId(testId)).textContent).toBe("project-a");
      unmount();
    }
  });

  it("asks before leaving the Edit stage with unsaved clip edits", async () => {
    mocks.params = { projectId: "project-a", module: "timeline-editor" };
    const { rerender } = render(<ProjectModuleRoute />);
    await screen.findByTestId("timeline-editor-stub");
    // A navigation is only ever blocked while the stage is dirty.
    act(() => mocks.onEditDirtyChange?.(true));
    mocks.blocker = { status: "blocked", proceed: vi.fn(), reset: vi.fn() };
    rerender(<ProjectModuleRoute />);

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent(/Rời stage Dựng và bỏ thay đổi\?/);
    screen.getByRole("button", { name: "Bỏ thay đổi và rời đi" }).click();
    expect(mocks.blocker.proceed).toHaveBeenCalledTimes(1);
    mocks.blocker = { status: "idle", proceed: vi.fn(), reset: vi.fn() };
  });

  it("asks before leaving Script Studio with unsaved script or bible edits", async () => {
    mocks.params = { projectId: "project-a", module: "script-studio" };
    const { rerender } = render(<ProjectModuleRoute />);
    await screen.findByTestId("script-studio-stub");
    // A navigation is only ever blocked while the stage is dirty.
    act(() => mocks.onScriptDirtyChange?.(true));
    mocks.blocker = { status: "blocked", proceed: vi.fn(), reset: vi.fn() };
    rerender(<ProjectModuleRoute />);

    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent(/Rời Kịch bản & Story Bible và bỏ thay đổi\?/);
    screen.getByRole("button", { name: "Bỏ thay đổi và rời đi" }).click();
    expect(mocks.blocker.proceed).toHaveBeenCalledTimes(1);
    mocks.blocker = { status: "idle", proceed: vi.fn(), reset: vi.fn() };
  });

  it("only blocks navigation when dirty and leaving the script-studio module/project (allows ?view= query updates)", async () => {
    mocks.params = { projectId: "project-a", module: "script-studio" };
    render(<ProjectModuleRoute />);
    await screen.findByTestId("script-studio-stub");

    // While clean: nothing is blocked
    expect(
      mocks.lastBlockerOpts?.shouldBlockFn?.({
        current: { pathname: "/projects/project-a/script-studio" },
        next: { pathname: "/projects/project-a/shot-board" },
      }),
    ).toBe(false);
    expect(mocks.lastBlockerOpts?.enableBeforeUnload?.()).toBe(false);

    // Trigger dirty state and let React re-render with new blocker options
    act(() => {
      mocks.onScriptDirtyChange?.(true);
    });

    const shouldBlock = mocks.lastBlockerOpts?.shouldBlockFn;
    const enableBeforeUnload = mocks.lastBlockerOpts?.enableBeforeUnload;
    expect(shouldBlock).toBeDefined();

    // Internal view change (?view=script -> ?view=bible): same pathname -> allowed
    expect(
      shouldBlock?.({
        current: { pathname: "/projects/project-a/script-studio" },
        next: { pathname: "/projects/project-a/script-studio" },
      }),
    ).toBe(false);

    // Navigating to another module (e.g. shot-board): different pathname -> blocked
    expect(
      shouldBlock?.({
        current: { pathname: "/projects/project-a/script-studio" },
        next: { pathname: "/projects/project-a/shot-board" },
      }),
    ).toBe(true);

    // Navigating to another project: different pathname -> blocked
    expect(
      shouldBlock?.({
        current: { pathname: "/projects/project-a/script-studio" },
        next: { pathname: "/projects/project-b/script-studio" },
      }),
    ).toBe(true);

    // Browser reload / tab close while dirty is guarded
    expect(enableBeforeUnload?.()).toBe(true);
  });

  it("arms only the reload prompt for a Shot Board composer draft, never in-app navigation", async () => {
    mocks.params = { projectId: "project-a", module: "shot-board" };
    render(<ProjectModuleRoute />);
    await screen.findByTestId("shot-board-stub");
    expect(mocks.lastBlockerOpts?.enableBeforeUnload?.()).toBe(false);

    act(() => {
      mocks.onShotUnsavedWorkChange?.(true);
    });

    // Reload / tab close would lose the draft, so the browser prompt is on...
    expect(mocks.lastBlockerOpts?.enableBeforeUnload?.()).toBe(true);
    // ...but switching module or project keeps the draft in memory and is not blocked.
    expect(
      mocks.lastBlockerOpts?.shouldBlockFn?.({
        current: { pathname: "/projects/project-a/shot-board" },
        next: { pathname: "/projects/project-a/timeline-editor" },
      }),
    ).toBe(false);

    act(() => {
      mocks.onShotUnsavedWorkChange?.(false);
    });
    expect(mocks.lastBlockerOpts?.enableBeforeUnload?.()).toBe(false);
  });

  it("shows a not-found page instead of an empty module for an unknown project", () => {
    mocks.params = { projectId: "missing-project", module: "queue-monitor" };
    render(<ProjectModuleRoute />);

    expect(screen.getByRole("heading", { name: "Không tìm thấy dự án" })).toBeTruthy();
    expect(screen.getByText(/missing-project/)).toBeTruthy();
    expect(screen.queryByTestId("queue-stub")).toBeNull();
  });

  it("waits for the project list before rendering the module", () => {
    mocks.projects = { isPending: true, isSuccess: false, data: undefined };
    render(<ProjectModuleRoute />);

    expect(screen.getByRole("status")).toHaveTextContent("Đang tải dự án…");
    expect(screen.queryByTestId("queue-stub")).toBeNull();
  });

  it("does not claim the project is missing when the project list cannot be read", async () => {
    mocks.projects = { isPending: false, isSuccess: false, data: undefined };
    render(<ProjectModuleRoute />);

    expect(screen.queryByRole("heading", { name: "Không tìm thấy dự án" })).toBeNull();
    expect(await screen.findByTestId("queue-stub")).toBeTruthy();
  });
});
