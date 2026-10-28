import { ImageOff, LoaderCircle, Play, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api/client";
import { actionErrorMessage } from "@/lib/api/errors";
import { formatNumber } from "@/lib/i18n/formatters";
import { useMediaAspect } from "@/lib/media/aspect";
import { useAssetMedia } from "@/lib/media/use-asset-media";
import { useInView } from "@/lib/media/use-in-view";
import { useObjectUrl } from "@/lib/media/use-object-url";
import { useSessionStore } from "@/lib/stores/session-store";
import { cn } from "@/lib/utils";

/**
 * Click-to-load video. The video is never fetched on its own: a poster (an existing still such
 * as the last frame) is shown with a load button, because the whole file would be buffered in
 * memory. Texts come from the caller so the shared component carries no feature wording.
 */
export interface OnDemandVideo {
  /** Still shown until the operator asks for the video; may be null (placeholder). */
  posterAssetId: string | null;
  /** Byte bound for the poster still; defaults to 20 MB. */
  posterMaxBytes?: number;
  /** File size when known, shown next to the button (for example "184 MB"). */
  sizeBytes?: number | null;
  loadLabel: string;
  /** Short note under the button about what loading costs. */
  hint: string;
  /** Shown over the poster when the file exceeds `maxBytes`; the caller offers a download. */
  tooLargeMessage: string;
}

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
  /**
   * `hero` only: fill the parent (for example an `AspectStage` frame) instead of sizing from the
   * parent's height with the project aspect ratio.
   */
  fill?: boolean;
  /** Load the video only on request, with a poster, instead of when it nears the viewport. */
  onDemand?: OnDemandVideo;
  /**
   * A video driven by the caller's own transport: no native controls, starts playing, and the
   * element is handed over through this callback (null when it goes away).
   */
  onVideo?: (video: HTMLVideoElement | null) => void;
}

const DEFAULT_POSTER_MAX_BYTES = 20 * 1024 * 1024;
// Beyond this distance from the viewport a frame gives up its object URL and cached bytes.
const LOAD_MARGIN = "200px";
const RELEASE_MARGIN = "1500px";

/**
 * Authenticated media preview. The bytes are fetched through the shared API client (the
 * admin token is a header, so `<img src>`/`<video src>` cannot point at the API directly) and
 * shown through an object URL that is revoked on unmount. Nothing is downloaded until the
 * element is near the viewport. The served media type decides between image and video.
 */
export function TakeMedia(props: TakeMediaProps) {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  // Lists of small frames follow the viewport both ways: a frame that scrolls out before it
  // started loading is cancelled, and one far away releases its bytes. Single large items
  // (hero, preview) keep the "load once seen" behaviour.
  const lazyList =
    props.variant === "frame" || props.variant === "thumb" || props.variant === "cover";
  const near = useInView(element, LOAD_MARGIN, { once: !lazyList });
  const withinRelease = useInView(lazyList ? element : null, RELEASE_MARGIN, { once: false });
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
          ? props.fill
            ? "size-full"
            : "h-full"
          : props.variant === "cover"
            ? "absolute inset-0"
            : "w-full";
  return (
    <div ref={setElement} data-asset-id={props.assetId ?? undefined} className={width}>
      {props.variant === "cover" ? (
        <CoverStill
          assetId={props.assetId}
          maxBytes={props.maxBytes}
          enabled={near}
          released={!near && !withinRelease}
        />
      ) : props.onDemand ? (
        <OnDemandVideoMedia {...props} onDemand={props.onDemand} enabled={near} />
      ) : (
        <TakeMediaBody {...props} enabled={near} released={lazyList && !near && !withinRelease} />
      )}
    </div>
  );
}

/**
 * Poster plus load button; the video body mounts (and fetches) only after the click. A file over
 * the byte bound keeps the poster and says so instead of showing an error box.
 */
function OnDemandVideoMedia({
  onDemand,
  enabled,
  ...props
}: TakeMediaProps & { onDemand: OnDemandVideo; enabled: boolean }) {
  const { assetId, maxBytes } = props;
  // Tied to the asset so a different export never starts loading from an earlier click.
  const [requestedAssetId, setRequestedAssetId] = useState<string | null>(null);
  const requested = assetId !== null && requestedAssetId === assetId;
  const probe = useAssetMedia(assetId, maxBytes, { enabled: requested, gcTime: 0 });
  const tooLarge =
    requested && probe.error instanceof ApiError && probe.error.category === "too_large";
  const showVideo = requested && !tooLarge;
  const sizeText =
    onDemand.sizeBytes != null && onDemand.sizeBytes > 0
      ? `${formatNumber(onDemand.sizeBytes / (1024 * 1024), { maximumFractionDigits: 1 })} MB`
      : null;

  if (!assetId) return <TakeMediaBody {...props} enabled={enabled} />;
  if (showVideo) {
    return <TakeMediaBody {...props} still={false} enabled />;
  }
  return (
    <div className="relative size-full" data-testid="take-media-on-demand">
      <TakeMediaBody
        {...props}
        assetId={onDemand.posterAssetId}
        maxBytes={onDemand.posterMaxBytes ?? DEFAULT_POSTER_MAX_BYTES}
        still
        enabled={enabled}
        emptyText={props.emptyText}
      />
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-xl bg-black/40 p-3 text-center text-xs text-white">
        {tooLarge ? (
          <p role="alert" data-testid="take-media-too-large" className="max-w-xs">
            {onDemand.tooLargeMessage}
          </p>
        ) : (
          <>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => setRequestedAssetId(assetId)}
            >
              <Play aria-hidden="true" />
              {onDemand.loadLabel}
              {sizeText ? ` (${sizeText})` : ""}
            </Button>
            <p className="max-w-xs text-white/80">{onDemand.hint}</p>
          </>
        )}
      </div>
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
  fill,
  onVideo,
  enabled,
  released = false,
}: TakeMediaProps & { enabled: boolean; released?: boolean }) {
  const { t } = useTranslation();
  const adminToken = useSessionStore((state) => state.adminToken);
  const frame = still ?? (variant === "frame" || variant === "thumb");
  const thumb = variant === "thumb";
  const hero = variant === "hero";
  const { ratio } = useMediaAspect();
  // The project's output shape; a hero fills its container's height, others its width. A
  // filled hero takes the exact size of its (already ratio-shaped) parent instead.
  const filled = hero && Boolean(fill);
  const shape = filled ? undefined : { aspectRatio: ratio };
  // A closed video player releases its Blob at once; small frames stay cached briefly. Frames
  // in lists queue behind the shared limiter, and one far outside the viewport (`released`)
  // stops observing its asset so the bytes and object URL can be freed.
  const query = useAssetMedia(released ? null : assetId, maxBytes, {
    enabled,
    gcTime: frame ? 30_000 : 0,
    limited: frame,
  });
  const url = useObjectUrl(query.data);
  // Media wells stay black in both themes so frames are judged against the same surround.
  const boxClass = cn(
    "flex items-center justify-center overflow-hidden border border-white/10 bg-media-well text-xs text-white/70",
    hero ? (filled ? "size-full" : "h-full max-w-full") : "w-full",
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
          className={cn(thumb ? "size-3" : "size-4", !released && "animate-spin")}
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
          hero ? (filled ? "size-full" : "h-full max-w-full") : "w-full",
          thumb ? "rounded-sm" : hero ? "rounded-xl" : "rounded-md",
        )}
      />
    );
  }
  if (type.startsWith("video/") && !frame) {
    return (
      <video
        ref={onVideo}
        src={url}
        controls={!onVideo}
        autoPlay={Boolean(onVideo)}
        playsInline
        preload="metadata"
        aria-label={label}
        data-testid="take-media-video"
        style={shape}
        className={cn(
          "border border-white/10 bg-media-well",
          hero
            ? filled
              ? "size-full rounded-xl"
              : "h-full max-w-full rounded-xl"
            : "w-full rounded-md",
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
  released,
}: {
  assetId: string | null;
  maxBytes: number;
  enabled: boolean;
  released: boolean;
}) {
  const query = useAssetMedia(released ? null : assetId, maxBytes, {
    enabled: enabled && Boolean(assetId),
    limited: true,
  });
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
