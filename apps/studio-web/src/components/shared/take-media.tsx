import { ImageOff, LoaderCircle, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api/client";
import { actionErrorMessage } from "@/lib/api/errors";
import { useMediaAspect } from "@/lib/media/aspect";
import { useAssetMedia } from "@/lib/media/use-asset-media";
import { useInView } from "@/lib/media/use-in-view";
import { useObjectUrl } from "@/lib/media/use-object-url";
import { useSessionStore } from "@/lib/stores/session-store";
import { cn } from "@/lib/utils";

interface TakeMediaProps {
  /** Asset to preview; null renders the "no asset" placeholder without a request. */
  assetId: string | null;
  /** Accessible name of the media, e.g. "Take 2 media" or "Take 2 first frame". */
  label: string;
  maxBytes: number;
  /**
   * `frame`: compact frame thumbnail; `thumb`: icon-sized frame for dense lists (no text, no
   * retry button); `preview`: full-width player; `hero`: the large still of the shot viewer,
   * sized by its container's height; `cover`: a decorative still filling a positioned parent
   * (timeline clips), with no placeholder or error chrome.
   */
  variant: "frame" | "thumb" | "preview" | "hero" | "cover";
  /** Placeholder text when there is no asset ID. */
  emptyText?: string;
  /**
   * Whether the asset is a still frame (cached briefly, frame wording in errors) rather than a
   * playable take. Defaults to true for `frame`/`thumb` and false for `preview`; set it for
   * `hero`, which shows either.
   */
  still?: boolean;
  /** Message for a failed video preview; defaults to the shared action error wording. */
  previewErrorMessage?: (error: unknown) => string;
}

/**
 * Authenticated media preview. The bytes are fetched through the shared API client (the
 * admin token is a header, so `<img src>`/`<video src>` cannot point at the API directly) and
 * shown through an object URL that is revoked on unmount. Nothing is downloaded until the
 * element is near the viewport. The served media type decides between image and video.
 */
export function TakeMedia(props: TakeMediaProps) {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const inView = useInView(element);
  const { portrait } = useMediaAspect();
  // Portrait projects get narrower wells so a frame is not taller than the content around it.
  const width =
    props.variant === "frame"
      ? portrait
        ? "w-20 sm:w-24"
        : "w-28 sm:w-32"
      : props.variant === "thumb"
        ? portrait
          ? "w-14"
          : "w-24"
        : props.variant === "hero"
          ? "h-full"
          : props.variant === "cover"
            ? "absolute inset-0"
            : "w-full";
  return (
    <div ref={setElement} data-asset-id={props.assetId ?? undefined} className={width}>
      {props.variant === "cover" ? (
        <CoverStill assetId={props.assetId} maxBytes={props.maxBytes} enabled={inView} />
      ) : (
        <TakeMediaBody {...props} enabled={inView} />
      )}
    </div>
  );
}

function TakeMediaBody({
  assetId,
  label,
  maxBytes,
  variant,
  emptyText,
  still,
  previewErrorMessage,
  enabled,
}: TakeMediaProps & { enabled: boolean }) {
  const { t } = useTranslation();
  const adminToken = useSessionStore((state) => state.adminToken);
  const frame = still ?? (variant === "frame" || variant === "thumb");
  const thumb = variant === "thumb";
  const hero = variant === "hero";
  const { ratio } = useMediaAspect();
  // The project's output shape; a hero fills its container's height, others its width.
  const shape = { aspectRatio: ratio };
  // A closed video player releases its Blob at once; small frames stay cached briefly.
  const query = useAssetMedia(assetId, maxBytes, { enabled, gcTime: frame ? 30_000 : 0 });
  const url = useObjectUrl(query.data);
  // Media wells stay black in both themes so frames are judged against the same surround.
  const boxClass = cn(
    "flex items-center justify-center overflow-hidden border border-white/10 bg-media-well text-xs text-white/70",
    hero ? "h-full max-w-full" : "w-full",
    thumb ? "rounded-md" : hero ? "rounded-xl" : "rounded-lg",
  );

  if (!assetId) {
    const emptyLabel = emptyText ?? t("media.noAsset");
    return (
      <div
        className={boxClass}
        style={shape}
        data-testid="take-media-empty"
        role="img"
        aria-label={t("media.labelState", { label, state: emptyLabel })}
      >
        <span className="flex flex-col items-center gap-1 p-2 text-center" aria-hidden="true">
          <ImageOff className={thumb ? "size-3.5" : "size-4"} />
          {!thumb && emptyLabel}
        </span>
      </div>
    );
  }

  if (query.isError && thumb) {
    // Too small for an explanation: the full frame and its error show in the shot panel.
    return (
      <div
        className={boxClass}
        style={shape}
        role="img"
        aria-label={t("media.labelState", { label, state: t("media.unavailable") })}
      >
        <ImageOff className="size-3.5" aria-hidden="true" />
      </div>
    );
  }

  if (query.isError) {
    const tooLarge = query.error instanceof ApiError && query.error.category === "too_large";
    // Over-limit and missing assets are final: retrying cannot change the outcome.
    const final = tooLarge || (query.error instanceof ApiError && query.error.status === 404);
    return (
      <div className={cn(boxClass, "flex-col gap-2 p-2 text-center")} style={shape} role="alert">
        <span>
          {frame
            ? tooLarge
              ? t("media.frameTooLarge")
              : query.error instanceof ApiError && query.error.status === 404
                ? t("media.frameMissing")
                : t("media.frameUnavailable")
            : (previewErrorMessage?.(query.error) ??
              actionErrorMessage(query.error, adminToken, t("media.loadPreviewAction")))}
        </span>
        {!final && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void query.refetch()}
            aria-label={t("media.retryAria", { label })}
          >
            <RefreshCw aria-hidden="true" />
            {t("media.retry")}
          </Button>
        )}
      </div>
    );
  }

  if (!query.data || !url) {
    return (
      <div
        className={boxClass}
        style={shape}
        role="status"
        aria-label={t("media.loadingAria", { label })}
      >
        <LoaderCircle
          className={cn(thumb ? "size-3" : "size-4", "animate-spin")}
          aria-hidden="true"
        />
        {!frame && <span className="ml-2">{t("media.loadingPreview")}</span>}
      </div>
    );
  }

  const type = query.data.type;
  if (type.startsWith("image/")) {
    return (
      <img
        src={url}
        alt={label}
        data-testid="take-media-image"
        style={shape}
        className={cn(
          "border border-white/10 bg-media-well object-contain",
          hero ? "h-full max-w-full" : "w-full",
          thumb ? "rounded-sm" : hero ? "rounded-xl" : "rounded-md",
        )}
      />
    );
  }
  if (type.startsWith("video/") && !frame) {
    return (
      <video
        src={url}
        controls
        preload="metadata"
        aria-label={label}
        data-testid="take-media-video"
        style={shape}
        className={cn(
          "border border-white/10 bg-media-well",
          hero ? "h-full max-w-full rounded-xl" : "w-full rounded-md",
        )}
      />
    );
  }
  return (
    <div className={boxClass} style={shape} role="note">
      <span className="p-2 text-center">
        {t("media.unsupportedType", { type: type || t("media.unknownType") })}
      </span>
    </div>
  );
}

/**
 * Decorative background still for a positioned parent (its text names the content, so the image
 * has an empty alt). Shows nothing until the image loads, or at all for a non-image asset.
 */
function CoverStill({
  assetId,
  maxBytes,
  enabled,
}: {
  assetId: string | null;
  maxBytes: number;
  enabled: boolean;
}) {
  const query = useAssetMedia(assetId, maxBytes, { enabled: enabled && Boolean(assetId) });
  const url = useObjectUrl(query.data?.type.startsWith("image/") ? query.data : undefined);
  if (!url) return null;
  return (
    <img
      src={url}
      alt=""
      aria-hidden="true"
      data-testid="take-media-cover"
      className="h-full w-full object-cover"
      draggable={false}
    />
  );
}
