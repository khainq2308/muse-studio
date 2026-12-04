import { ImageOff, LoaderCircle } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { DNA_IMAGE_MAX_BYTES } from "@/features/character-dna/dna-utils";
import { useAssetMedia } from "@/lib/media/use-asset-media";
import { useObjectUrl } from "@/lib/media/use-object-url";
import { cn } from "@/lib/utils";

/**
 * A reference image of the Character DNA screen, with honest loading and failure states (an
 * image that cannot be downloaded says so instead of loading forever).
 */
export function DnaAssetImage({
  assetId,
  alt,
  className,
  compact = false,
  empty = null,
}: {
  assetId: string | null | undefined;
  alt: string;
  className?: string;
  /** Icon only, for avatars and small tiles. */
  compact?: boolean;
  /** Shown when there is no asset at all. */
  empty?: ReactNode;
}) {
  const { t } = useTranslation("character-dna");
  const query = useAssetMedia(assetId ?? null, DNA_IMAGE_MAX_BYTES, {
    enabled: Boolean(assetId),
    gcTime: 60_000,
  });
  const url = useObjectUrl(query.data);

  if (!assetId) return <>{empty}</>;
  if (url) return <img src={url} alt={alt} className={className} />;
  if (query.isError) {
    return (
      <span
        role="status"
        title={t("image.loadFailed")}
        className="flex items-center gap-1 text-xs text-destructive"
      >
        <ImageOff className="size-3.5 shrink-0" aria-hidden="true" />
        {!compact && t("image.loadFailed")}
      </span>
    );
  }
  return (
    <span
      role="status"
      title={t("image.loading")}
      className={cn("flex items-center gap-1 text-xs text-muted-foreground")}
    >
      <LoaderCircle className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
      {compact ? <span className="sr-only">{t("image.loading")}</span> : t("image.loading")}
    </span>
  );
}
