import { MapPin, Package, UserRound } from "lucide-react";
import { TakeMedia } from "@/features/shot-board/components/take-media";
import type { StoryBibleEntity } from "@/entities/story-bible/api";
import { FRAME_PREVIEW_MAX_BYTES } from "@/features/shot-board/takes";
import { cn } from "@/lib/utils";

const KIND_ICON = { character: UserRound, location: MapPin, prop: Package } as const;

/**
 * A Story Bible entity by its display name, with its first reference image as an avatar (the
 * image the first frames are generated from). Falls back to the code when the entry is unknown.
 */
export function EntityChip({
  code,
  entity,
  kind,
}: {
  code: string;
  entity: StoryBibleEntity | undefined;
  kind: keyof typeof KIND_ICON;
}) {
  const Icon = KIND_ICON[kind];
  const avatar = entity?.reference_asset_ids[0] ?? null;
  const name = entity?.display_name || code;
  return (
    <span
      className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border bg-[var(--glass-strong)] py-0.5 pr-2.5 pl-0.5 text-xs text-selection"
      title={entity ? `${name} · ${code}` : code}
      data-testid="entity-chip"
    >
      <span
        className={cn(
          "relative inline-flex size-5 shrink-0 items-center justify-center overflow-hidden rounded-full bg-media-well",
          kind === "location" && "rounded-md",
        )}
      >
        {avatar ? (
          <TakeMedia
            assetId={avatar}
            label={name}
            maxBytes={FRAME_PREVIEW_MAX_BYTES}
            variant="cover"
          />
        ) : (
          <Icon className="size-3 text-muted-foreground" aria-hidden="true" />
        )}
      </span>
      <span className="truncate">{name}</span>
    </span>
  );
}
