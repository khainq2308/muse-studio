import { Link, Outlet } from "@tanstack/react-router";
import { Play, Search } from "lucide-react";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { CommandPalette } from "@/app/shell/command-palette";
import { useCommandPaletteShortcut } from "@/app/shell/use-command-palette-shortcut";
import { ProjectSwitcher } from "@/app/shell/project-switcher";
import { QueueControl } from "@/app/shell/queue-control";
import { SessionMenu } from "@/app/shell/session-menu";
import { StageNav } from "@/app/shell/stage-nav";
import { useStageProgress } from "@/app/shell/use-stage-progress";
import { useShellContext } from "@/app/shell/use-shell-context";
import { WorkspaceNav } from "@/app/shell/workspace-nav";
import { LanguageSwitcher } from "@/components/shared/language-switcher";
import { ThemeSwitcher } from "@/components/shared/theme-switcher";
import { cn } from "@/lib/utils";

/**
 * App chrome: one floating glass island. Outside a project it carries the workspace pages;
 * inside one it carries the project switcher, the production stages and the queue pill.
 * Workspace tools stay reachable from the switcher and from ⌘K.
 */
export function AppShell() {
  const { t } = useTranslation();
  const { projectId, module } = useShellContext();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const togglePalette = useCallback(() => setPaletteOpen((open) => !open), []);
  useCommandPaletteShortcut(togglePalette);

  return (
    <div className="min-h-screen bg-background text-foreground">
      {/* The fade behind the island keeps scrolled content from showing above and around it. */}
      <header className="sticky top-0 z-40 -mb-3 bg-gradient-to-b from-background via-background/85 to-transparent px-3 pt-(--app-header-pt) pb-3">
        <div className="glass mx-auto flex max-w-(--app-max-w) flex-wrap items-center gap-x-2 gap-y-1.5 rounded-2xl p-1.5 sm:p-2 md:h-(--app-header-h) md:flex-nowrap md:py-0">
          <Link
            to="/"
            aria-label={t("shell.home")}
            className={cn(
              "shrink-0 items-center gap-2.5 rounded-xl px-1.5 py-1 focus-ring",
              // Inside a project the switcher already says where you are; on a phone the logo
              // would push the tools onto a row of their own.
              projectId ? "hidden sm:flex" : "flex",
            )}
          >
            <span
              aria-hidden="true"
              className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground"
            >
              <Play className="size-3.5 translate-x-px fill-current" />
            </span>
            <span className="hidden text-[15px] font-semibold tracking-tight lg:inline">
              MuseStudio
            </span>
          </Link>

          {projectId && <ProjectSwitcher projectId={projectId} module={module} />}

          <div className="order-last flex w-full min-w-0 justify-center md:order-none md:w-auto md:flex-1">
            {projectId ? (
              <ProjectStageNav projectId={projectId} activeModule={module} />
            ) : (
              <WorkspaceNav />
            )}
          </div>

          <div className="ml-auto flex shrink-0 items-center gap-1 md:ml-0">
            {projectId && (
              <QueueControl projectId={projectId} current={module === "queue-monitor"} />
            )}
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              aria-label={t("shell.command.open")}
              aria-keyshortcuts="Meta+K Control+K"
              data-testid="command-palette-trigger"
              className="inline-flex h-9 shrink-0 items-center gap-2 rounded-[10px] px-2.5 text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-ring"
            >
              <Search className="size-4" aria-hidden="true" />
              <kbd className="hidden rounded-md border border-border px-1.5 py-0.5 font-mono text-xs xl:inline">
                ⌘K
              </kbd>
            </button>
            <div className="hidden items-center gap-1 sm:flex">
              <ThemeSwitcher />
              <LanguageSwitcher />
            </div>
            <SessionMenu />
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-(--app-max-w) px-4 pt-(--app-main-pt) pb-(--app-main-pb) sm:px-6 lg:px-8">
        <Outlet />
      </main>

      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} projectId={projectId} />
    </div>
  );
}

/** The stage bar with the project's progress (its shots and Story Bible are usually cached). */
function ProjectStageNav({
  projectId,
  activeModule,
}: {
  projectId: string;
  activeModule: Parameters<typeof StageNav>[0]["activeModule"];
}) {
  const progress = useStageProgress(projectId);
  return <StageNav projectId={projectId} activeModule={activeModule} progress={progress} />;
}

export default AppShell;
