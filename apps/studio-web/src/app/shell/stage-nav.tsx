import { Link } from "@tanstack/react-router";
import {
  Check,
  FileText,
  FolderCog,
  GitBranch,
  Layers,
  LayoutGrid,
  Scissors,
  type LucideIcon,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  PRODUCTION_STAGES,
  stageOfModule,
  type ProductionStageId,
  type ProjectModule,
} from "@/app/project-modules";
import { MODULE_TRANSLATION_KEYS } from "@/app/shell/module-labels";
import type { StageProgress } from "@/entities/story-bible/needs";
import { cn } from "@/lib/utils";

const STAGE_LINK =
  "inline-flex h-8 shrink-0 items-center gap-2 rounded-[10px] px-3 text-sm whitespace-nowrap sm:h-9 sm:px-3.5 font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";
const STAGE_IDLE = "text-muted-foreground hover:bg-accent hover:text-foreground";
const STAGE_ACTIVE = "bg-primary font-semibold text-primary-foreground shadow-sm";

const STAGE_ICONS: Record<ProductionStageId, LucideIcon> = {
  script: FileText,
  assets: Layers,
  board: LayoutGrid,
  edit: Scissors,
};

const TOOL_ICONS: Partial<Record<ProjectModule, LucideIcon>> = {
  "workflow-canvas": GitBranch,
  settings: FolderCog,
};

/**
 * Project navigation inside the top island: the four production stages as a segmented control
 * (a stage stays current on every module it holds; its own tabs switch between them),
 * then the advanced workflow and project settings as icon links. The generation queue opens
 * from its own status pill; workspace tools live in the project switcher.
 */
export function StageNav({
  projectId,
  activeModule,
  progress,
}: {
  projectId: string;
  activeModule: ProjectModule | null;
  /** How far each stage is, once known; shown as a count or a check beside its name. */
  progress?: StageProgress;
}) {
  const { t } = useTranslation();
  const activeStage = stageOfModule(activeModule);

  return (
    <nav
      aria-label={t("nav.projectModules")}
      className="flex min-w-0 items-center gap-1.5 overflow-x-auto [scrollbar-width:none]"
    >
      <ol
        aria-label={t("nav.steps.production")}
        className="flex items-center gap-0.5 rounded-xl border border-border bg-secondary/60 p-1"
      >
        {PRODUCTION_STAGES.map((stage) => {
          const active = stage.id === activeStage?.id;
          const Icon = STAGE_ICONS[stage.id];
          return (
            <li key={stage.id}>
              <Link
                to="/projects/$projectId/$module"
                params={{ projectId, module: stage.modules[0] }}
                aria-current={active ? "page" : undefined}
                className={cn(STAGE_LINK, active ? STAGE_ACTIVE : STAGE_IDLE)}
              >
                <Icon className="size-4" aria-hidden="true" />
                {t(`nav.stages.${stage.id}`)}
                <StageBadge stage={stage.id} progress={progress} />
              </Link>
            </li>
          );
        })}
      </ol>
      <ul aria-label={t("nav.steps.moreTools")} className="flex items-center gap-0.5">
        {(["workflow-canvas", "settings"] as const).map((module) => {
          const Icon = TOOL_ICONS[module]!;
          const active = module === activeModule;
          const label = t(MODULE_TRANSLATION_KEYS[module]);
          return (
            <li key={module}>
              <Link
                to="/projects/$projectId/$module"
                params={{ projectId, module }}
                aria-current={active ? "page" : undefined}
                aria-label={label}
                title={label}
                className={cn(
                  STAGE_LINK,
                  "w-8 justify-center px-0 sm:w-9 sm:px-0",
                  active ? STAGE_ACTIVE : STAGE_IDLE,
                )}
              >
                <Icon className="size-4" aria-hidden="true" />
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** A stage's progress beside its name: a check when done, else "done/total". */
function StageBadge({ stage, progress }: { stage: ProductionStageId; progress?: StageProgress }) {
  const { t } = useTranslation();
  if (!progress) return null;
  const count =
    stage === "assets"
      ? { done: progress.assets.ready, total: progress.assets.total, key: "assets" as const }
      : stage === "board"
        ? { done: progress.shots.picked, total: progress.shots.total, key: "shots" as const }
        : null;
  const complete =
    stage === "script"
      ? progress.scriptReady
      : count
        ? count.total > 0 && count.done === count.total
        : false;
  if (complete) {
    return (
      <>
        <Check className="hidden size-3.5 opacity-70 md:inline" aria-hidden="true" />
        <span className="sr-only">{t("nav.stageProgress.done")}</span>
      </>
    );
  }
  if (!count || count.total === 0) return null;
  return (
    // On a phone the bar has no room for counts; screen readers still get them.
    <span className="font-mono text-xs tabular-nums opacity-60">
      <span aria-hidden="true" className="hidden md:inline">
        {count.done}/{count.total}
      </span>
      <span className="sr-only">
        {t(`nav.stageProgress.${count.key}`, { done: count.done, total: count.total })}
      </span>
    </span>
  );
}
