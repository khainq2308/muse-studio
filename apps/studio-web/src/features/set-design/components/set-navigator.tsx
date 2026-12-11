import { CheckCircle2, Clapperboard, MapPin } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { ProjectShot } from "@/entities/shot/api";
import type { StoryBibleEntity } from "@/entities/story-bible/api";
import { nextSetStep, setReadiness } from "@/features/set-design/set-utils";
import { cn } from "@/lib/utils";

interface SetNavigatorProps {
  locations: readonly StoryBibleEntity[];
  shots: readonly ProjectShot[];
  selectedCode?: string;
  onSelect: (codeName: string) => void;
  className?: string;
}

/** The project's locations, each with how far its set design has come and how many shots use it. */
export function SetNavigator({
  locations,
  shots,
  selectedCode,
  onSelect,
  className,
}: SetNavigatorProps) {
  const { t } = useTranslation("set-design");
  const shotCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const shot of shots) {
      if (shot.location_code) map.set(shot.location_code, (map.get(shot.location_code) ?? 0) + 1);
    }
    return map;
  }, [shots]);

  return (
    <aside
      aria-label={t("nav.title")}
      className={cn("flex flex-col border-r border-border bg-background/60", className)}
    >
      <div className="border-b border-border p-3 text-xs font-medium text-muted-foreground">
        {t("nav.title")} ({locations.length})
      </div>
      <nav aria-label={t("nav.title")} className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
        {locations.map((location) => {
          const readiness = setReadiness(location);
          const step = nextSetStep(readiness);
          const selected = location.code_name === selectedCode;
          return (
            <button
              key={location.code_name}
              type="button"
              aria-current={selected ? "true" : undefined}
              data-testid={`set-nav-${location.code_name}`}
              onClick={() => onSelect(location.code_name)}
              className={cn(
                "flex w-full flex-col gap-1.5 rounded-xl border px-3 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                selected
                  ? "border-primary/40 bg-primary/10"
                  : "border-transparent hover:border-border hover:bg-accent",
              )}
            >
              <span className="flex items-center gap-2">
                <MapPin className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                  {location.display_name}
                </span>
                {step === "ready" && (
                  <CheckCircle2
                    className="size-3.5 shrink-0 text-success"
                    aria-label={t("nav.ready")}
                  />
                )}
              </span>
              <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1">
                  <Clapperboard className="size-3" aria-hidden="true" />
                  {t("nav.shots", { count: shotCounts.get(location.code_name) ?? 0 })}
                </span>
                <span aria-hidden="true">·</span>
                {step === "ready" ? (
                  <span className="text-success">
                    {t("nav.cameras", { count: readiness.cameras })}
                  </span>
                ) : (
                  <span className={cn(step !== "walls" && "text-warning")}>
                    {t(`nav.next.${step}`, {
                      approved: readiness.approvedViews,
                      total: readiness.cameras,
                    })}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </nav>
    </aside>
  );
}
