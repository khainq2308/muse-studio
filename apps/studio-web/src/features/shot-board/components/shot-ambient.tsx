import { AmbientBackdrop } from "@/components/shared/ambient-backdrop";
import { useAssetMedia } from "@/features/shot-board/api";
import { FRAME_PREVIEW_MAX_BYTES } from "@/features/shot-board/takes";
import { useObjectUrl } from "@/lib/media/use-object-url";

/**
 * Glow behind the board taken from the open shot's last frame. It reads the same cached frame
 * as the viewer and the navigator thumbnail, so it adds no download of its own.
 */
export function ShotAmbient({ assetId }: { assetId: string | null }) {
  const query = useAssetMedia(assetId, FRAME_PREVIEW_MAX_BYTES, {
    enabled: Boolean(assetId),
    gcTime: 30_000,
  });
  const url = useObjectUrl(query.data?.type.startsWith("image/") ? query.data : undefined);
  // Fixed to the viewport (so it never widens the page) and faded towards the bottom, so the
  // glow reads as light spilling from above rather than a tinted block.
  return (
    <AmbientBackdrop
      src={url}
      className="fixed inset-0 [mask-image:radial-gradient(120%_75%_at_50%_0%,black,transparent)]"
    />
  );
}
