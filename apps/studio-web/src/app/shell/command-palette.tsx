import { useNavigate } from "@tanstack/react-router";
import {
  BookOpenText,
  Clapperboard,
  FolderCog,
  FileVideo,
  FolderOpen,
  GitBranch,
  Languages,
  LayoutGrid,
  ListChecks,
  Monitor,
  Moon,
  Sun,
  type LucideIcon,
} from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { ProjectModule } from "@/app/project-modules";
import { MODULE_TRANSLATION_KEYS, WORKSPACE_DESTINATIONS } from "@/app/shell/module-labels";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useProjects } from "@/entities/project/api";
import { useProjectShots } from "@/entities/shot/api";
import { navigatorOrder } from "@/entities/shot/order";
import { shotLabel } from "@/features/shot-board/state";
import { changeLanguage } from "@/lib/i18n";
import { useThemeStore } from "@/lib/stores/theme-store";
import { THEME_PREFERENCES, type ThemePreference } from "@/lib/theme/storage";

const STAGE_ORDER: ProjectModule[] = [
  "script-studio",
  "shot-board",
  "timeline-editor",
  "deliver",
  "queue-monitor",
  "workflow-canvas",
  "settings",
];

const STAGE_ICONS: Record<ProjectModule, LucideIcon> = {
  "script-studio": BookOpenText,
  "shot-board": LayoutGrid,
  "timeline-editor": Clapperboard,
  deliver: FileVideo,
  "queue-monitor": ListChecks,
  "workflow-canvas": GitBranch,
  settings: FolderCog,
};

const THEME_ICONS: Record<ThemePreference, LucideIcon> = {
  system: Monitor,
  dark: Moon,
  light: Sun,
};

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string | null;
}

/**
 * Jump anywhere and run app-level commands: project stages, shots of the open project, other
 * projects, workspace pages, theme and language. Every entry navigates or changes a local
 * preference; nothing here spends quota.
 */
export function CommandPalette({ open, onOpenChange, projectId }: CommandPaletteProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const setTheme = useThemeStore((state) => state.setPreference);
  const projectsQuery = useProjects();

  const run = (action: () => void) => {
    onOpenChange(false);
    action();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="top-[18%] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-xl"
      >
        <DialogTitle className="sr-only">{t("shell.command.title")}</DialogTitle>
        <DialogDescription className="sr-only">{t("shell.command.placeholder")}</DialogDescription>
        <Command loop>
          <CommandInput placeholder={t("shell.command.placeholder")} />
          <CommandList>
            <CommandEmpty>{t("shell.command.empty")}</CommandEmpty>

            {projectId && (
              <CommandGroup heading={t("shell.command.groups.stages")}>
                {STAGE_ORDER.map((module) => (
                  <CommandItem
                    key={module}
                    value={`stage ${module} ${t(MODULE_TRANSLATION_KEYS[module])}`}
                    onSelect={() =>
                      run(
                        () =>
                          void navigate({
                            to: "/projects/$projectId/$module",
                            params: { projectId, module },
                          }),
                      )
                    }
                  >
                    <StageIcon module={module} />
                    {t(MODULE_TRANSLATION_KEYS[module])}
                  </CommandItem>
                ))}
              </CommandGroup>
            )}

            {projectId && open && (
              <ShotCommands
                projectId={projectId}
                onSelect={(shotId) =>
                  run(
                    () =>
                      void navigate({
                        to: "/projects/$projectId/$module",
                        params: { projectId, module: "shot-board" },
                        search: { shot: shotId },
                      }),
                  )
                }
              />
            )}

            <CommandGroup heading={t("shell.command.groups.projects")}>
              {(projectsQuery.data ?? []).map((project) => (
                <CommandItem
                  key={project.id}
                  value={`project ${project.name} ${project.id}`}
                  onSelect={() =>
                    run(
                      () =>
                        void navigate({
                          to: "/projects/$projectId/$module",
                          params: { projectId: project.id, module: "shot-board" },
                        }),
                    )
                  }
                >
                  <FolderOpen aria-hidden="true" />
                  <span className="truncate">{project.name || project.id}</span>
                  <CommandShortcut>
                    {project.aspect_ratio} · {project.fps} fps
                  </CommandShortcut>
                </CommandItem>
              ))}
            </CommandGroup>

            <CommandGroup heading={t("shell.command.groups.workspace")}>
              {WORKSPACE_DESTINATIONS.map(({ to, translationKey }) => (
                <CommandItem
                  key={to}
                  value={`workspace ${to} ${t(translationKey)}`}
                  onSelect={() => run(() => void navigate({ to }))}
                >
                  <LayoutGrid aria-hidden="true" />
                  {t(translationKey)}
                </CommandItem>
              ))}
            </CommandGroup>

            <CommandGroup heading={t("shell.command.groups.appearance")}>
              {THEME_PREFERENCES.map((preference) => {
                const Icon = THEME_ICONS[preference];
                return (
                  <CommandItem
                    key={preference}
                    value={`theme ${preference} ${t(`theme.${preference}`)}`}
                    onSelect={() => run(() => setTheme(preference))}
                  >
                    <Icon aria-hidden="true" />
                    {t("theme.label")}: {t(`theme.${preference}`)}
                  </CommandItem>
                );
              })}
            </CommandGroup>

            <CommandGroup heading={t("shell.command.groups.language")}>
              {(["vi", "en"] as const).map((language) => (
                <CommandItem
                  key={language}
                  value={`language ${language} ${t(`language.${language}`)}`}
                  onSelect={() => run(() => void changeLanguage(language))}
                >
                  <Languages aria-hidden="true" />
                  {t(`language.${language}`)}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  );
}

/** Shots of the open project, in navigator order; only fetched while the palette is open. */
function ShotCommands({
  projectId,
  onSelect,
}: {
  projectId: string;
  onSelect: (shotId: string) => void;
}) {
  const { t } = useTranslation();
  const shotsQuery = useProjectShots(projectId);
  const shots = useMemo(() => navigatorOrder(shotsQuery.data ?? []), [shotsQuery.data]);
  if (shots.length === 0) return null;
  return (
    <CommandGroup heading={t("shell.command.groups.shots")}>
      {shots.map((shot) => (
        <CommandItem
          key={shot.id}
          value={`shot ${shotLabel(shot)} ${shot.id}`}
          onSelect={() => onSelect(shot.id)}
        >
          <Clapperboard aria-hidden="true" />
          <span className="truncate">{shotLabel(shot)}</span>
        </CommandItem>
      ))}
    </CommandGroup>
  );
}

function StageIcon({ module }: { module: ProjectModule }) {
  const Icon = STAGE_ICONS[module];
  return <Icon aria-hidden="true" />;
}
