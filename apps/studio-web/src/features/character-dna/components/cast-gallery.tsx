import { AlertTriangle, Check, Search, UserRound } from "lucide-react";
import type React from "react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Input } from "@/components/ui/input";
import type { ProjectShot } from "@/entities/shot/api";
import type { StoryBibleEntity } from "@/entities/story-bible/api";
import { TakeMedia } from "@/components/shared/take-media";
import { computeCharacterReadiness, extractDnaProfile } from "@/features/character-dna/dna-utils";

const PORTRAIT_MAX_BYTES = 20 * 1024 * 1024;

/**
 * The cast as large portrait cards: the approved reference (else the first one), name, head-to-
 * body ratio and height, how many shots the character appears in, and whether its DNA is ready.
 * Opening a card shows that character's DNA studio.
 */
export function CastGallery({
  characters,
  shots,
  onOpen,
}: {
  characters: readonly StoryBibleEntity[];
  shots: readonly ProjectShot[];
  onOpen: (codeName: string) => void;
}) {
  const { t } = useTranslation("character-dna");
  const [filter, setFilter] = useState("");

  const cards = useMemo(
    () =>
      characters.map((character) => {
        const profile = extractDnaProfile(character);
        const readiness = computeCharacterReadiness(character);
        const approved = profile?.references?.find((ref) => ref.status === "approved");
        const htb = profile?.physical?.head_to_body;
        const cm = profile?.physical?.height_cm;
        return {
          character,
          image: approved?.asset_id ?? character.reference_asset_ids?.[0],
          ready: readiness.isFullyReady,
          proportions: [
            typeof htb === "number" ? `${htb} H` : null,
            typeof cm === "number" ? `${cm} cm` : null,
          ]
            .filter(Boolean)
            .join(" · "),
          shotCount: shots.filter((shot) => shot.subject_codes?.includes(character.code_name))
            .length,
        };
      }),
    [characters, shots],
  );
  const query = filter.trim().toLowerCase();
  const shown = query
    ? cards.filter(
        ({ character }) =>
          character.display_name.toLowerCase().includes(query) ||
          character.code_name.toLowerCase().includes(query),
      )
    : cards;
  const readyCount = cards.filter((card) => card.ready).length;

  return (
    <section
      aria-labelledby="cast-gallery-heading"
      data-testid="cast-gallery"
      className="space-y-5"
    >
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-sm text-muted-foreground">
            {t("gallery.summary", { ready: readyCount, total: cards.length })}
          </p>
          <h1 id="cast-gallery-heading" className="text-3xl font-light tracking-tight">
            {t("gallery.title")}
          </h1>
        </div>
        {cards.length > 4 && (
          <div className="relative w-full max-w-64">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              type="search"
              value={filter}
              onChange={(event: React.ChangeEvent<HTMLInputElement>) =>
                setFilter(event.target.value)
              }
              aria-label={t("nav.searchPlaceholder")}
              placeholder={t("nav.searchPlaceholder")}
              className="pl-9"
            />
          </div>
        )}
      </div>

      {shown.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
          {t("nav.noMatch")}
        </p>
      ) : (
        <ul className="grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-4">
          {shown.map(({ character, image, ready, proportions, shotCount }) => (
            <li key={character.code_name}>
              <button
                type="button"
                onClick={() => onOpen(character.code_name)}
                data-testid={`cast-card-${character.code_name}`}
                className="group focus-ring interactive-card relative block aspect-[3/4] w-full overflow-hidden rounded-2xl border border-border bg-media-well text-left"
              >
                {image ? (
                  // Loaded only near the viewport and released far from it: casts can be large.
                  <TakeMedia
                    assetId={image}
                    label={t("gallery.portraitOf", { name: character.display_name })}
                    maxBytes={PORTRAIT_MAX_BYTES}
                    variant="cover"
                  />
                ) : (
                  <span className="absolute inset-0 flex items-center justify-center text-muted-foreground">
                    <UserRound className="size-10" aria-hidden="true" />
                  </span>
                )}
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/90 to-transparent"
                />
                <span
                  className={`absolute top-3 left-3 inline-flex items-center gap-1 rounded-md bg-black/60 px-2 py-0.5 text-xs font-medium ${ready ? "text-success" : "text-warning"}`}
                >
                  {ready ? (
                    <Check className="size-3.5" aria-hidden="true" />
                  ) : (
                    <AlertTriangle className="size-3.5" aria-hidden="true" />
                  )}
                  {ready ? t("gallery.ready") : t("gallery.needsWork")}
                </span>
                <span className="absolute inset-x-4 bottom-3 flex items-end justify-between gap-2 text-white">
                  <span className="min-w-0">
                    <span className="block truncate text-lg font-medium tracking-tight">
                      {character.display_name}
                    </span>
                    {proportions && (
                      <span className="block truncate font-mono text-xs text-white/75">
                        {proportions}
                      </span>
                    )}
                  </span>
                  <span className="shrink-0 rounded-md bg-black/50 px-2 py-0.5 text-xs">
                    {t("nav.shotCount", { count: shotCount })}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
