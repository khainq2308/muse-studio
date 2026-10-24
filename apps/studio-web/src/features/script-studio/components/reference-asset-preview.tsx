import { ImageOff, LoaderCircle, RefreshCw } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useReferenceAssetMedia } from "@/features/script-studio/api";
import { REFERENCE_PREVIEW_MAX_BYTES } from "@/features/script-studio/state";
import { ApiError } from "@/lib/api/client";
import { useInView } from "@/lib/media/use-in-view";
import { useObjectUrl } from "@/lib/media/use-object-url";
import { cn } from "@/lib/utils";

interface ReferenceAssetPreviewProps {
  assetId: string;
  label: string;
  variant?: "thumb" | "cover";
  className?: string;
}

/**
 * Lazy-loaded authenticated thumbnail for a Story Bible reference asset.
 * Fetches bytes via `apiGetBlob` only when near the viewport and revokes the object URL on unmount.
 */
export function ReferenceAssetPreview({
  assetId,
  label,
  variant = "thumb",
  className,
}: ReferenceAssetPreviewProps) {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const inView = useInView(element);
  return (
    <div
      ref={setElement}
      data-asset-id={assetId}
      className={cn(variant === "cover" ? "h-full w-full" : "w-28 shrink-0", className)}
    >
      <ReferenceAssetPreviewBody
        assetId={assetId}
        label={label}
        variant={variant}
        enabled={inView}
      />
    </div>
  );
}

function ReferenceAssetPreviewBody({
  assetId,
  label,
  variant = "thumb",
  enabled,
}: ReferenceAssetPreviewProps & { enabled: boolean }) {
  const { t } = useTranslation("script-studio");
  const query = useReferenceAssetMedia(assetId, REFERENCE_PREVIEW_MAX_BYTES, {
    enabled,
    gcTime: 30_000,
  });
  const url = useObjectUrl(query.data);
  const boxClass = cn(
    "flex w-full items-center justify-center overflow-hidden bg-muted/40 text-xs text-muted-foreground",
    variant === "cover" ? "h-full" : "aspect-square rounded-md border border-border",
  );

  if (query.isError) {
    const tooLarge = query.error instanceof ApiError && query.error.category === "too_large";
    const missing = query.error instanceof ApiError && query.error.status === 404;
    const final = tooLarge || missing;
    const message = tooLarge
      ? t("preview.tooLarge")
      : missing
        ? t("preview.missing")
        : t("preview.unavailable");
    return (
      <div
        className={cn(boxClass, "flex-col gap-1.5 p-2 text-center")}
        role="alert"
        data-testid={`reference-asset-error-${assetId}`}
      >
        <ImageOff className="size-4" aria-hidden="true" />
        <span>{message}</span>
        {!final && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void query.refetch()}
            aria-label={t("preview.retryAria", { label })}
          >
            <RefreshCw className="size-3" aria-hidden="true" />
            {t("preview.retry")}
          </Button>
        )}
      </div>
    );
  }

  if (!query.data || !url) {
    return (
      <div className={boxClass} role="status" aria-label={t("preview.loadingAria", { label })}>
        <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
      </div>
    );
  }

  if (query.data.type.startsWith("image/")) {
    return (
      <img
        src={url}
        alt={label}
        data-testid={`reference-asset-image-${assetId}`}
        className={cn(
          "w-full bg-black object-cover",
          variant === "cover" ? "h-full" : "aspect-square rounded-md border border-border",
        )}
      />
    );
  }

  const nonImageText = t("preview.nonImage", {
    type: query.data.type || t("preview.unknownType"),
  });
  return (
    <div className={boxClass} role="note">
      <span className="p-2 text-center">{nonImageText}</span>
    </div>
  );
}
