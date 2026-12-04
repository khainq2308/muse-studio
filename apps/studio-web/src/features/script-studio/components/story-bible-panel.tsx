import { Link } from "@tanstack/react-router";
import {
  Box,
  CheckCircle2,
  Fingerprint,
  ImageOff,
  Lock,
  MapPin,
  Palette,
  Plus,
  UserRound,
} from "lucide-react";
import { useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { QueryState } from "@/components/shared/query-state";
import { Button } from "@/components/ui/button";
import type { ProjectShot } from "@/entities/shot/api";
import {
  firstFrameCoverage,
  isBlockingMissingReference,
  type BibleAttentionItem,
} from "@/features/script-studio/attention";
import { ReferenceAssetPreview } from "@/features/script-studio/components/reference-asset-preview";
import { StoryBibleAttention } from "@/features/script-studio/components/story-bible-attention";
import { entryUsage, type EntryUsage } from "@/features/script-studio/script-document";
import {
  CHARACTER_DNA_FIELDS,
  STORY_BIBLE_ENTRY_TYPES,
  characterDnaFilledCount,
  filterStoryBibleEntries,
  isCharacterDnaV2,
  readCharacterDna,
  splitCharacterTraits,
  isKnownStoryBibleEntryType,
  summarizeMutableAttributes,
  type StoryBibleEntry,
  type StoryBibleFilterType,
} from "@/features/script-studio/state";
import { cn } from "@/lib/utils";

interface StoryBiblePanelProps {
  entries: readonly StoryBibleEntry[];
  shots: readonly ProjectShot[];
  /** Shot usage is unknown while the shot list is loading or failed. */
  shotCountsKnown: boolean;
  isPending: boolean;
  errorMessage: string | null;
  onRetry: () => void;
  attentionItems: BibleAttentionItem[];
  /** The open entry editor (new or existing); it takes the place of the grid while open. */
  editor: ReactNode;
  isEditorBusy: boolean;
  onNew: () => void;
  onEdit: (entry: StoryBibleEntry) => void;
  onAddReference: (entry: StoryBibleEntry) => void;
  /**
   * Enabled connections whose video requests carry no reference images under the current
   * server configuration (`ConnectionOut.video_references_supported === false`).
   */
  referencesNotSentBy?: readonly string[];
  /** For the link to the storyboard's first-frame batch. */
  projectId?: string;
}

const TYPE_ICONS = { character: UserRound, location: MapPin, style: Palette, prop: Box } as const;

/** Story Bible beside the script: entries as reference cards, filtered by type. */
export function StoryBiblePanel({
  entries,
  shots,
  shotCountsKnown,
  isPending,
  errorMessage,
  onRetry,
  attentionItems,
  editor,
  isEditorBusy,
  onNew,
  onEdit,
  onAddReference,
  referencesNotSentBy = [],
  projectId,
}: StoryBiblePanelProps) {
  const { t } = useTranslation("script-studio");
  const usesReferences = entries.some(
    (entry) => entry.requires_reference_lock || entry.reference_asset_ids.length > 0,
  );
  const [filter, setFilter] = useState<StoryBibleFilterType>("all");
  const usage = useMemo(() => entryUsage(entries, shots), [entries, shots]);
  const coverage = useMemo(() => firstFrameCoverage(entries, shots), [entries, shots]);
  const missingFrames = coverage.needing - coverage.covered;
  const visible = useMemo(() => filterStoryBibleEntries(entries, filter), [entries, filter]);
  const counts = useMemo(() => {
    const map: Record<StoryBibleFilterType, number> = {
      all: entries.length,
      character: 0,
      location: 0,
      style: 0,
      prop: 0,
    };
    for (const entry of entries) {
      if (isKnownStoryBibleEntryType(entry.entry_type)) map[entry.entry_type] += 1;
    }
    return map;
  }, [entries]);

  return (
    <aside
      aria-labelledby="story-bible-heading"
      data-testid="story-bible-panel"
      className="glass flex min-w-0 flex-col gap-3 self-start rounded-3xl p-4 lg:sticky lg:top-24 lg:max-h-[calc(100dvh-8rem)] lg:overflow-y-auto"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 id="story-bible-heading" className="text-lg font-semibold tracking-tight">
          {t("storyBible.title")}
        </h2>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="rounded-full"
          data-testid="story-bible-new-entry"
          disabled={isEditorBusy}
          onClick={onNew}
        >
          <Plus aria-hidden="true" />
          {t("storyBible.newEntry")}
        </Button>
      </div>

      {usesReferences && referencesNotSentBy.length > 0 && coverage.needing > 0 && (
        // References reach the video only through first frames on these connections: say how
        // many shots have one, and offer to make the missing ones instead of a bare warning.
        <div
          role="note"
          data-testid="story-bible-references-not-sent"
          className={cn(
            "flex gap-2 rounded-xl border p-3 text-xs text-foreground",
            missingFrames > 0 ? "border-warning/40 bg-warning/10" : "border-border bg-secondary/40",
          )}
        >
          {missingFrames > 0 ? (
            <ImageOff className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-success" aria-hidden="true" />
          )}
          <span className="space-y-1.5">
            <span className="block">
              {t("storyBible.referencesViaFirstFrame", {
                covered: coverage.covered,
                total: coverage.needing,
              })}
            </span>
            {missingFrames > 0 && (
              <span className="block">
                {t("storyBible.referencesMissingFrames", { count: missingFrames })}{" "}
                {projectId && (
                  <Link
                    to="/projects/$projectId/$module"
                    params={{ projectId, module: "shot-board" }}
                    search={{ layout: "board" }}
                    className="font-medium text-foreground underline underline-offset-4"
                  >
                    {t("storyBible.makeFirstFrames")}
                  </Link>
                )}
              </span>
            )}
          </span>
        </div>
      )}

      {editor ?? (
        <>
          <StoryBibleAttention
            items={attentionItems}
            shotCountsKnown={shotCountsKnown}
            isEditorBusy={isEditorBusy}
            onAddReference={onAddReference}
          />
          <QueryState
            isLoading={isPending}
            isError={Boolean(errorMessage)}
            hasData={entries.length > 0}
            isEmpty={entries.length === 0}
            loadingMessage={t("loading")}
            errorMessage={errorMessage ?? ""}
            emptyTitle={t("bible.emptyTitle")}
            emptyDescription={t("bible.emptyDescription")}
            onRetry={onRetry}
          >
            <div role="group" aria-label={t("bible.filterAria")} className="flex flex-wrap gap-1.5">
              {(["all", ...STORY_BIBLE_ENTRY_TYPES] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={filter === value}
                  onClick={() => setFilter(value)}
                  className={cn(
                    "inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                    filter === value
                      ? "border-transparent bg-primary font-semibold text-primary-foreground"
                      : "border-border text-muted-foreground hover:text-foreground",
                  )}
                >
                  {value === "all" ? t("bible.filterAll") : t(`entryTypes.${value}`)}{" "}
                  <span className="tabular-nums opacity-80">{counts[value]}</span>
                </button>
              ))}
            </div>
            {visible.length === 0 ? (
              <p
                data-testid="story-bible-filter-empty"
                className="py-6 text-sm text-muted-foreground"
              >
                {t("bible.filterEmpty")}
              </p>
            ) : (
              <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2" data-testid="story-bible-grid">
                {visible.map((entry) => (
                  <li key={entry.id}>
                    <EntryCard
                      entry={entry}
                      usage={shotCountsKnown ? usage.get(entry.code_name) : undefined}
                      disabled={isEditorBusy}
                      onEdit={() => onEdit(entry)}
                    />
                  </li>
                ))}
              </ul>
            )}
          </QueryState>
        </>
      )}
    </aside>
  );
}

function EntryCard({
  entry,
  usage,
  disabled,
  onEdit,
}: {
  entry: StoryBibleEntry;
  usage: EntryUsage | undefined;
  disabled: boolean;
  onEdit: () => void;
}) {
  const { t } = useTranslation("script-studio");
  const known = isKnownStoryBibleEntryType(entry.entry_type);
  const typeLabel = known
    ? t(`entryTypes.${entry.entry_type}`)
    : t("entryTypes.unknown", { type: entry.entry_type || "—" });
  const Icon = known ? TYPE_ICONS[entry.entry_type] : Box;
  const assetId = entry.reference_asset_ids[0];
  const attributes = summarizeMutableAttributes(entry)
    .map((item) => item.value)
    .join(" · ");
  const missing = isBlockingMissingReference(entry);
  const isCharacter = entry.entry_type === "character";
  const dna = readCharacterDna(entry.mutable_attributes);
  const dnaV2 = isCharacter && isCharacterDnaV2(entry.mutable_attributes);
  const dnaCount = isCharacter ? characterDnaFilledCount(dna) : 0;
  const dnaTotal = CHARACTER_DNA_FIELDS.length;
  // With a DNA, the compiled "face: …; eyes: …" text is too long for a card: show the free
  // description, else the one detail that identifies the character.
  const description =
    dnaCount > 0
      ? splitCharacterTraits(entry.immutable_traits, dna) || dna.signature_detail.trim()
      : entry.immutable_traits.trim();
  const usedBy =
    usage?.kind === "all"
      ? t("storyBible.usedByAll")
      : usage?.kind === "shots" && usage.count > 0
        ? t("storyBible.usedBy", { count: usage.count })
        : null;
  // The cover opens the editor too; a click on its own control (thumbnail retry) stays there.
  const onCoverClick = (event: MouseEvent<HTMLDivElement>) => {
    if (disabled || (event.target as HTMLElement).closest("button")) return;
    onEdit();
  };

  return (
    <article
      data-testid={`story-bible-entry-${entry.code_name}`}
      aria-label={`${typeLabel} ${entry.display_name}`}
      className="group flex h-full flex-col overflow-hidden rounded-2xl border border-border bg-[var(--glass-strong)] transition-colors hover:border-foreground/30"
    >
      <div
        onClick={onCoverClick}
        className={cn(
          "relative h-40 overflow-hidden",
          !disabled && "cursor-pointer",
          assetId ? "bg-[var(--media-well)]" : "bg-secondary/50",
        )}
      >
        {assetId ? (
          <ReferenceAssetPreview
            assetId={assetId}
            label={t("storyBible.referenceLabel", { name: entry.display_name })}
            variant="cover"
          />
        ) : missing ? (
          <p className="flex h-full items-center justify-center bg-[repeating-linear-gradient(135deg,transparent_0_10px,var(--border)_10px_11px)] p-4 text-center text-xs text-warning">
            {usage?.kind === "shots" && usage.count > 0
              ? t("storyBible.missingReferenceUsed", { count: usage.count })
              : t("storyBible.missingReference")}
          </p>
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-muted-foreground">
            <Icon className="size-7" aria-hidden="true" />
            <span className="text-xs">{t("storyBible.noReference")}</span>
          </div>
        )}
        {/* One badge, named by what it means: a detailed (v2) profile, or how much of the basic
            description is filled. The tooltip says where each is edited. */}
        {dnaV2 ? (
          <span
            data-testid={`story-bible-dna-${entry.code_name}`}
            title={t("bible.card.dnaV2Hint")}
            className="absolute top-2 left-2 flex items-center gap-1 rounded-md bg-black/70 px-1.5 py-0.5 text-xs text-white backdrop-blur"
          >
            <Fingerprint className="size-3" aria-hidden="true" />
            {t("bible.card.dnaV2Badge")}
          </span>
        ) : (
          dnaCount > 0 && (
            <span
              data-testid={`story-bible-dna-${entry.code_name}`}
              aria-label={t("bible.card.dnaAria", { count: dnaCount, total: dnaTotal })}
              title={t("bible.card.dnaHint", { count: dnaCount, total: dnaTotal })}
              className="absolute top-2 left-2 flex items-center gap-1 rounded-md bg-black/70 px-1.5 py-0.5 text-xs text-white backdrop-blur"
            >
              <Fingerprint className="size-3" aria-hidden="true" />
              {t("bible.card.dnaBadge", { count: dnaCount, total: dnaTotal })}
            </span>
          )
        )}
        {usedBy && (
          <span className="pointer-events-none absolute right-2 bottom-2 rounded-md bg-black/70 px-1.5 py-0.5 font-mono text-xs text-white backdrop-blur">
            {usedBy}
          </span>
        )}
      </div>
      <div className="flex flex-1 flex-col gap-1 p-3">
        <button
          type="button"
          disabled={disabled}
          onClick={onEdit}
          data-edit-trigger=""
          aria-label={t("bible.card.editAria", { name: entry.display_name, code: entry.code_name })}
          className="flex items-center gap-1.5 text-left text-sm font-semibold hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:no-underline"
        >
          <span className="min-w-0 truncate">{entry.display_name}</span>
          {entry.requires_reference_lock && (
            <>
              <Lock className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="sr-only">, {t("bible.card.locked")}</span>
            </>
          )}
        </button>
        <p className="line-clamp-2 text-xs text-muted-foreground">
          {typeLabel}
          {description && ` · ${description}`}
        </p>
        {attributes && <p className="line-clamp-1 text-xs text-muted-foreground">{attributes}</p>}
        <p className="mt-auto flex items-center gap-2 text-xs text-muted-foreground/80">
          <span className="min-w-0 truncate font-mono">{entry.code_name}</span>
          {entry.reference_asset_ids.length > 1 && (
            <span className="ml-auto shrink-0">
              {t("bible.card.referenceAssets", { count: entry.reference_asset_ids.length })}
            </span>
          )}
        </p>
      </div>
    </article>
  );
}
