import { ListFilter } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ProjectShot } from "@/features/shot-board/state";
import {
  SHOT_FILTERS,
  shotFilterCounts,
  shotFilterDescription,
  shotFilterLabel,
  type ShotFilter,
} from "@/features/shot-board/workspace";
import { cn } from "@/lib/utils";

/** Filters for the navigator and the storyboard, by real shot fields. */
export function ShotFilterBar({
  shots,
  filter,
  onFilterChange,
}: {
  shots: readonly ProjectShot[];
  filter: ShotFilter;
  onFilterChange: (filter: ShotFilter) => void;
}) {
  const { t } = useTranslation("shot-board");
  const counts = shotFilterCounts(shots);
  return (
    <div role="group" aria-label={t("filters.group")} className="flex flex-wrap items-center gap-1">
      <ListFilter className="mr-1 size-3.5 text-muted-foreground" aria-hidden="true" />
      {SHOT_FILTERS.map((option) => (
        <button
          key={option}
          type="button"
          aria-pressed={filter === option}
          title={shotFilterDescription(option)}
          onClick={() => onFilterChange(option)}
          className={cn(
            "inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
            filter === option
              ? "bg-primary text-primary-foreground"
              : "text-muted-foreground hover:bg-accent hover:text-foreground",
          )}
        >
          {shotFilterLabel(option)}
          <span className="tabular-nums opacity-70">{counts[option]}</span>
        </button>
      ))}
    </div>
  );
}
