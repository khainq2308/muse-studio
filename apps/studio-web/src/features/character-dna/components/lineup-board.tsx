import { User } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ProjectShot } from "@/entities/shot/api";
import type { StoryBibleEntity } from "@/entities/story-bible/api";
import type { CharacterDnaOut } from "@/features/character-dna/api";
import {
  type CharacterReadinessSummary,
  computeLineupScale,
} from "@/features/character-dna/dna-utils";
import { DnaAssetImage } from "@/features/character-dna/components/dna-asset-image";
import { cn } from "@/lib/utils";

interface LineupBoardProps {
  characters: StoryBibleEntity[];
  shots: ProjectShot[];
  dnaByCode?: Map<string, CharacterDnaOut>;
  selectedCodeName?: string;
  onSelectCharacter: (codeName: string) => void;
  className?: string;
}

type LineupFilter = "all" | "ready" | "incomplete";

export function LineupBoard({
  characters,
  dnaByCode,
  selectedCodeName,
  onSelectCharacter,
  className,
}: LineupBoardProps) {
  const { t } = useTranslation("character-dna");
  const [filter, setFilter] = useState<LineupFilter>("all");

  const lineup = useMemo(() => computeLineupScale(characters, dnaByCode), [characters, dnaByCode]);

  const allReadiness = useMemo(
    () => [...lineup.scaled.map((s) => s.readiness), ...lineup.unscaled.map((u) => u.readiness)],
    [lineup],
  );
  const readyCount = allReadiness.filter((r) => r.isFullyReady).length;
  const incompleteCount = allReadiness.length - readyCount;

  const filteredScaled = useMemo(() => {
    if (filter === "all") return lineup.scaled;
    if (filter === "ready") return lineup.scaled.filter((s) => s.readiness.isFullyReady);
    return lineup.scaled.filter((s) => !s.readiness.isFullyReady);
  }, [lineup.scaled, filter]);

  const filteredUnscaled = useMemo(() => {
    if (filter === "all") return lineup.unscaled;
    if (filter === "ready") return lineup.unscaled.filter((u) => u.readiness.isFullyReady);
    return lineup.unscaled.filter((u) => !u.readiness.isFullyReady);
  }, [lineup.unscaled, filter]);

  const allRelations = useMemo(() => {
    return lineup.scaled.flatMap((s) =>
      s.heightRelations.map((rel) => ({
        fromCode: s.character.code_name,
        fromName: s.character.display_name,
        ...rel,
      })),
    );
  }, [lineup.scaled]);

  return (
    <section
      aria-label={t("lineup.title")}
      data-testid="character-lineup-board"
      className={cn(
        "relative flex flex-col justify-between h-full bg-secondary/40 p-4 overflow-y-auto text-foreground",
        className,
      )}
    >
      {/* Subtle Theme-Adaptive Studio Grid Background */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-[0.08]"
        style={{
          backgroundImage:
            "radial-gradient(currentColor 1px, transparent 1px), linear-gradient(to right, currentColor 1px, transparent 1px), linear-gradient(to bottom, currentColor 1px, transparent 1px)",
          backgroundSize: "24px 24px, 96px 96px, 96px 96px",
        }}
      />

      {/* Top Header & Relative Anchor Pill */}
      <div className="relative z-20 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-foreground">{t("lineup.title")}</h2>
          <p className="text-xs text-muted-foreground mt-0.5">{t("lineup.subtitle")}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {allRelations.length > 0 && (
            <span className="bg-card/90 backdrop-blur-md border border-border shadow-2xs rounded-xl px-3 py-1.5 text-xs font-mono font-medium text-info">
              {allRelations[0].fromName} ={" "}
              {allRelations[0].ratio !== null ? `×${allRelations[0].ratio} ` : ""}
              {allRelations[0].targetDisplayName}
              {allRelations[0].anchor ? ` (${allRelations[0].anchor})` : ""}
            </span>
          )}

          <div className="bg-card/90 backdrop-blur-md border border-border shadow-2xs rounded-xl p-1 flex items-center gap-1">
            {(
              [
                {
                  id: "all",
                  label: t("lineup.filterAll", { count: characters.length }),
                },
                {
                  id: "ready",
                  label: t("lineup.filterReady", { count: readyCount }),
                },
                {
                  id: "incomplete",
                  label: t("lineup.filterIncomplete", {
                    count: incompleteCount,
                  }),
                },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setFilter(item.id)}
                className={cn(
                  "rounded-lg px-2.5 py-1 text-xs font-medium transition-colors",
                  filter === item.id
                    ? "bg-primary text-primary-foreground font-semibold shadow-2xs"
                    : "text-muted-foreground hover:text-foreground hover:bg-accent/60",
                )}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Center Scale Stage (Dedicated Left Ruler Track + Main Proportional Figure Scroll Track) */}
      <div className="relative z-20 flex-1 my-2 border-b-2 border-info/60 min-h-[220px] flex overflow-hidden">
        {/* Left Studio Ruler Gutter (Pinned on the left, never scrolls, never overlaps characters) */}
        <div
          aria-hidden="true"
          className="w-32 shrink-0 pt-9 pb-3 flex flex-col justify-between text-xs font-mono text-muted-foreground select-none pr-2.5 border-r border-border/40"
        >
          {[100, 75, 50, 25, 0].map((pct) => {
            const cm =
              lineup.maxHeightCm !== null ? Math.round((lineup.maxHeightCm * pct) / 100) : null;
            return (
              <div
                key={pct}
                className={cn("flex items-end justify-end", pct === 0 && "text-info font-semibold")}
              >
                <span className="bg-card/95 border border-border/80 px-1.5 py-0 rounded shadow-2xs whitespace-nowrap">
                  {pct === 0
                    ? t("lineup.groundLabel")
                    : cm !== null
                      ? t("lineup.heightCmUnit", { cm })
                      : t("missingValue")}
                </span>
              </div>
            );
          })}
        </div>

        {/* Main Figure Scroll Track with Aligned Dashed Guidelines */}
        <div className="relative flex-1 pt-9 pb-3 px-4 flex items-end justify-start gap-3 overflow-x-auto overflow-y-hidden">
          {/* Horizontal Scale Lines (Aligned with the figure bar track) */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-9 bottom-3 flex flex-col justify-between"
          >
            {[100, 75, 50, 25, 0].map((pct) => (
              <div
                key={pct}
                className={cn(
                  "border-b w-full",
                  pct === 0 ? "border-transparent" : "border-dashed border-foreground/15",
                )}
              />
            ))}
          </div>

          {/* Scaled Character Columns */}
          {filteredScaled.map((item) => {
            const isSelected = item.character.code_name === selectedCodeName;
            const labelParts = [
              item.headToBody !== null ? `${item.headToBody} H` : null,
              item.heightCm !== null ? `${item.heightCm} cm` : null,
            ].filter(Boolean);

            return (
              <button
                key={item.character.code_name}
                type="button"
                data-testid={`lineup-scaled-${item.character.code_name}`}
                onClick={() => onSelectCharacter(item.character.code_name)}
                className="relative z-10 flex flex-col items-center cursor-pointer group shrink-0 justify-end h-full"
              >
                {/* Responsive bar track harmonized with scale grid lines */}
                <div className="h-full w-[132px] flex flex-col items-center justify-end">
                  <div
                    style={{ height: `${item.heightPercent}%` }}
                    className="w-full flex flex-col items-center justify-end relative"
                  >
                    <span
                      className={cn(
                        "absolute -top-7 whitespace-nowrap px-1.5 py-0.5 rounded-md font-mono text-xs transition-colors border shadow-2xs flex items-center gap-1 z-20",
                        isSelected
                          ? "bg-info/15 border-info/40 text-info font-semibold"
                          : "bg-card border-border text-foreground",
                      )}
                    >
                      <span>{labelParts.join(" · ")}</span>
                      <ReadinessDots readiness={item.readiness} />
                    </span>

                    <div
                      className={cn(
                        "w-full h-full rounded-xl border flex flex-col items-center justify-between p-2 transition-all overflow-hidden shadow-sm",
                        isSelected
                          ? "border-info ring-2 ring-info/25 bg-card"
                          : "border-border bg-card/90 group-hover:border-foreground/30",
                      )}
                    >
                      <div className="flex-1 w-full flex items-center justify-center overflow-hidden bg-muted/30 rounded-lg">
                        <LineupFigureMedia
                          assetId={item.primaryAssetId}
                          name={item.character.display_name}
                        />
                      </div>
                      <div className="w-full pt-1.5 border-t border-border text-center text-xs shrink-0">
                        <span className="font-semibold text-foreground whitespace-nowrap">
                          {item.character.display_name}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Bottom Compact Unscaled Drawer (Matches Approved HTML Mockup) */}
      {filteredUnscaled.length > 0 && (
        <div
          data-testid="lineup-unscaled-section"
          className="relative z-20 bg-card/95 backdrop-blur-md border border-border shadow-sm rounded-xl px-3 py-1.5 flex items-center justify-between gap-2 text-xs shrink-0"
        >
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span className="size-2 rounded-full bg-warning shrink-0" />
            <span className="text-foreground font-semibold shrink-0">
              {t("lineup.unscaledTitle", { count: filteredUnscaled.length })}:
            </span>
            <div className="flex items-center gap-1.5 overflow-x-auto [scrollbar-width:none] min-w-0 flex-1">
              {filteredUnscaled.map((item) => (
                <button
                  key={item.character.code_name}
                  type="button"
                  data-testid={`lineup-unscaled-${item.character.code_name}`}
                  onClick={() => onSelectCharacter(item.character.code_name)}
                  className="px-2 py-0.5 rounded-md bg-muted hover:bg-accent border border-border/70 text-muted-foreground hover:text-foreground font-mono transition-colors shrink-0 whitespace-nowrap"
                >
                  {item.character.display_name} (
                  {!item.readiness.isV2
                    ? t("lineup.unscaledV1")
                    : typeof item.profile?.physical?.head_to_body === "number"
                      ? t("lineup.unscaledHeads", { count: item.profile.physical.head_to_body })
                      : t("lineup.unscaledNoData")}
                  )
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              const first = filteredUnscaled[0];
              if (first) onSelectCharacter(first.character.code_name);
            }}
            className="text-info hover:underline font-medium shrink-0 whitespace-nowrap"
          >
            {t("lineup.openSheet")}
          </button>
        </div>
      )}
    </section>
  );
}

function LineupFigureMedia({ assetId, name }: { assetId: string | null; name: string }) {
  return (
    <DnaAssetImage
      assetId={assetId}
      alt={name}
      compact
      className="h-full w-full object-cover"
      empty={
        <div className="flex flex-col items-center justify-center p-2 text-muted-foreground/50">
          <User className="size-5" aria-hidden="true" />
        </div>
      }
    />
  );
}

export function ReadinessDots({ readiness }: { readiness: CharacterReadinessSummary }) {
  const { t } = useTranslation("character-dna");
  const pillars = [
    { key: "v2", label: t("readiness.dnaV2"), ok: readiness.isV2 },
    { key: "fields", label: t("readiness.fields"), ok: readiness.fieldsReady },
    { key: "refs", label: t("readiness.references"), ok: readiness.refsReady },
    { key: "rules", label: t("readiness.rules"), ok: readiness.rulesReady },
  ];

  return (
    <span
      className="inline-flex items-center gap-1 shrink-0"
      title={pillars
        .map((p) => `${p.label}: ${p.ok ? t("readiness.ready") : t("readiness.incomplete")}`)
        .join(" · ")}
    >
      {pillars.map((p) => (
        <span
          key={p.key}
          className={cn(
            "size-1.5 rounded-full",
            p.ok ? "bg-success" : readiness.isV2 ? "bg-warning" : "bg-muted-foreground/30",
          )}
        />
      ))}
    </span>
  );
}
