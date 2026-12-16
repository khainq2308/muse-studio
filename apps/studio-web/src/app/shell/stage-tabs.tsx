import { Link } from "@tanstack/react-router";
import { Box, Download, Map as MapIcon, Scissors, Users, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { hasStageTabs, stageOfModule, type ProjectModule } from "@/app/project-modules";
import { MODULE_TRANSLATION_KEYS } from "@/app/shell/module-labels";
import { cn } from "@/lib/utils";

const PART_ICONS: Partial<Record<ProjectModule, LucideIcon>> = {
  "character-dna": Users,
  "set-design": MapIcon,
  props: Box,
  "timeline-editor": Scissors,
  deliver: Download,
};

/**
 * The parts of a production stage that holds more than one module (assets: characters and
 * sets; edit & export: timeline and export), as tabs above the module (STAGE_TABS_HEIGHT tall with its margin: h-9 + mb-5). Renders nothing for a
 * single-module stage or a tool outside the production order.
 */
export function StageTabs({ projectId, module }: { projectId: string; module: ProjectModule }) {
  const { t } = useTranslation();
  const stage = stageOfModule(module);
  if (!stage || !hasStageTabs(module)) return null;

  return (
    <nav aria-label={t("nav.steps.stageParts")} className="relative z-10 mb-5">
      <ul className="flex flex-wrap items-center gap-1">
        {stage.modules.map((part) => {
          const active = part === module;
          const Icon = PART_ICONS[part];
          return (
            <li key={part}>
              <Link
                to="/projects/$projectId/$module"
                params={{ projectId, module: part }}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "inline-flex h-9 items-center gap-2 rounded-[10px] px-3.5 text-sm font-medium transition-colors focus-ring",
                  active
                    ? "bg-secondary text-foreground"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground",
                )}
              >
                {Icon && <Icon className="size-4" aria-hidden="true" />}
                {t(MODULE_TRANSLATION_KEYS[part])}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
