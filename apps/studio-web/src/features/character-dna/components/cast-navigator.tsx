import { Search } from "lucide-react";
import type React from "react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Input } from "@/components/ui/input";
import type { ProjectShot } from "@/entities/shot/api";
import type { StoryBibleEntity } from "@/entities/story-bible/api";
import type { CharacterDnaOut } from "@/features/character-dna/api";
import { computeCharacterReadiness, extractDnaProfile } from "@/features/character-dna/dna-utils";
import { DnaAssetImage } from "@/features/character-dna/components/dna-asset-image";
import { cn } from "@/lib/utils";

interface CastNavigatorProps {
  characters: StoryBibleEntity[];
  shots: ProjectShot[];
  dnaByCode?: Map<string, CharacterDnaOut>;
  selectedCodeName?: string;
  onSelectCharacter: (codeName: string) => void;
  className?: string;
}

export function CastNavigator({
  characters,
  shots,
  dnaByCode,
  selectedCodeName,
  onSelectCharacter,
  className,
}: CastNavigatorProps) {
  const { t } = useTranslation("character-dna");
  const [filter, setFilter] = useState("");

  // Calculate shot counts per character using subject_codes
  const shotCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const char of characters) {
      let count = 0;
      for (const shot of shots) {
        if (shot.subject_codes?.includes(char.code_name)) {
          count++;
        }
      }
      map.set(char.code_name, count);
    }
    return map;
  }, [characters, shots]);

  const readinessByCode = useMemo(() => {
    const map = new Map<string, ReturnType<typeof computeCharacterReadiness>>();
    for (const char of characters) {
      map.set(char.code_name, computeCharacterReadiness(char, dnaByCode?.get(char.code_name)));
    }
    return map;
  }, [characters, dnaByCode]);

  const readyCount = useMemo(() => {
    let count = 0;
    for (const r of readinessByCode.values()) {
      if (r.isFullyReady) count++;
    }
    return count;
  }, [readinessByCode]);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return characters;
    return characters.filter(
      (c) => c.display_name.toLowerCase().includes(q) || c.code_name.toLowerCase().includes(q),
    );
  }, [characters, filter]);

  return (
    <aside
      aria-label={t("nav.title")}
      className={cn(
        "flex flex-col justify-between border-r border-border bg-background/60",
        className,
      )}
    >
      <div className="flex-1 flex flex-col min-h-0">
        {/* Clean Minimal Header */}
        <div className="p-3 border-b border-border space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-muted-foreground">
              {t("nav.title")} ({characters.length})
            </span>
            <span className="font-mono font-medium text-success">
              {t("readiness.castReadyCount", {
                ready: readyCount,
                total: characters.length,
              })}
            </span>
          </div>

          {characters.length > 3 && (
            <div className="relative">
              <Search
                className="absolute left-2.5 top-1/2 -translate-y-1/2 size-3 text-muted-foreground pointer-events-none"
                aria-hidden="true"
              />
              <Input
                type="text"
                value={filter}
                onChange={(e: React.ChangeEvent<HTMLInputElement>) => setFilter(e.target.value)}
                aria-label={t("nav.searchPlaceholder")}
                placeholder={t("nav.searchPlaceholder")}
                className="h-7 pl-7 pr-2 text-xs bg-muted/50 border-border"
              />
            </div>
          )}
        </div>

        {/* Cast List */}
        <nav className="flex-1 overflow-y-auto p-2 space-y-1" aria-label={t("nav.title")}>
          {filtered.length === 0 ? (
            <p className="p-4 text-center text-xs text-muted-foreground">
              {filter ? t("nav.noMatch") : t("emptyCast.description")}
            </p>
          ) : (
            filtered.map((char) => {
              const count = shotCounts.get(char.code_name) ?? 0;
              const isSelected = char.code_name === selectedCodeName;
              const dnaOut = dnaByCode?.get(char.code_name);
              const profile = extractDnaProfile(char, dnaOut);
              const readiness = readinessByCode.get(char.code_name);
              const isReady = Boolean(readiness?.isFullyReady);

              const htb =
                typeof profile?.physical?.head_to_body === "number"
                  ? profile.physical.head_to_body
                  : null;
              const cm =
                typeof profile?.physical?.height_cm === "number"
                  ? profile.physical.height_cm
                  : null;

              const ratioText =
                htb !== null && cm !== null
                  ? `${htb} H · ${cm} cm`
                  : htb !== null
                    ? `${htb} H`
                    : cm !== null
                      ? `${cm} cm`
                      : profile
                        ? t("nav.noProportion")
                        : t("nav.noProportionV1");

              const approvedRef = profile?.references?.find((r) => r.status === "approved");
              const avatarAssetId = approvedRef?.asset_id ?? char.reference_asset_ids?.[0];

              return (
                <button
                  key={char.code_name}
                  type="button"
                  onClick={() => onSelectCharacter(char.code_name)}
                  data-testid={`cast-item-${char.code_name}`}
                  aria-current={isSelected ? "true" : undefined}
                  className={cn(
                    "w-full flex items-center gap-2.5 rounded-xl p-2 text-left text-xs transition-all border",
                    isSelected
                      ? "bg-accent/80 text-foreground font-semibold border-border"
                      : "text-muted-foreground hover:text-foreground hover:bg-accent/30 border-transparent",
                  )}
                >
                  <CharacterAvatar assetId={avatarAssetId} name={char.display_name} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-foreground">{char.display_name}</span>
                      <span
                        className={cn(
                          "size-1.5 rounded-full shrink-0",
                          isReady ? "bg-success" : "bg-warning",
                        )}
                        title={isReady ? t("nav.ready") : t("nav.needsWork")}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-1.5 text-xs text-muted-foreground font-mono mt-0.5">
                      <span className="sr-only">{char.code_name}</span>
                      <span className="whitespace-nowrap" title={char.code_name}>
                        {ratioText}
                      </span>
                      <span className="shrink-0">{t("nav.shotCount", { count })}</span>
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </nav>
      </div>

      {/* Subtle Single-Line Keyboard Shortcut Footer */}
      <div className="px-3 py-2 border-t border-border text-xs text-muted-foreground flex items-center justify-between gap-2 shrink-0 bg-muted/20">
        <span className="flex items-center gap-1">
          <span>{t("nav.shortcutAngles")}</span>
          <kbd className="px-1 py-0 rounded border border-border bg-card font-mono text-xs text-foreground/80">
            1–5
          </kbd>
        </span>
        <span className="flex items-center gap-1">
          <span>{t("nav.shortcutCharacters")}</span>
          <kbd className="px-1 py-0 rounded border border-border bg-card font-mono text-xs text-foreground/80">
            J/K
          </kbd>
        </span>
      </div>
    </aside>
  );
}

function CharacterAvatar({ assetId, name }: { assetId?: string; name: string }) {
  return (
    <span className="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-card">
      <DnaAssetImage
        assetId={assetId}
        alt=""
        compact
        className="size-8 object-cover"
        empty={
          <span className="font-mono text-xs font-semibold text-foreground" aria-hidden="true">
            {name.slice(0, 2).toUpperCase()}
          </span>
        }
      />
    </span>
  );
}
