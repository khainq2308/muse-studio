import { ImageOff, LoaderCircle } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useAssetMedia } from "@/lib/media/use-asset-media";
import { useObjectUrl } from "@/lib/media/use-object-url";
import { cn } from "@/lib/utils";

/** Plans and views are full-size stills (a 2048 px view is about 4 MB). */
export const SET_IMAGE_MAX_BYTES = 20 * 1024 * 1024;

/** A floor plan or camera view, with honest loading and failure states. */
export function SetAssetImage({
  assetId,
  alt,
  className,
  compact = false,
  empty = null,
  onLoad,
}: {
  assetId: string | null | undefined;
  alt: string;
  className?: string;
  compact?: boolean;
  empty?: ReactNode;
  onLoad?: () => void;
}) {
  const { t } = useTranslation("set-design");
  const query = useAssetMedia(assetId ?? null, SET_IMAGE_MAX_BYTES, {
    enabled: Boolean(assetId),
    gcTime: 60_000,
  });
  const url = useObjectUrl(query.data);

  if (!assetId) return <>{empty}</>;
  if (url) {
    return <img src={url} alt={alt} className={className} draggable={false} onLoad={onLoad} />;
  }
  if (query.isError) {
    return (
      <span role="status" className="flex items-center gap-1 text-xs text-destructive">
        <ImageOff className="size-3.5 shrink-0" aria-hidden="true" />
        {!compact && t("image.loadFailed")}
      </span>
    );
  }
  return (
    <span role="status" className={cn("flex items-center gap-1 text-xs text-muted-foreground")}>
      <LoaderCircle className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
      {compact ? <span className="sr-only">{t("image.loading")}</span> : t("image.loading")}
    </span>
  );
}
