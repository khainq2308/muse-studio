import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { ApiError, apiGetBlob } from "@/lib/api/client";
import { shouldRetryApiRequest } from "@/lib/api/errors";
import { queryKeys } from "@/lib/api/queryKeys";
import { frameFetchLimiter } from "@/lib/media/fetch-limiter";
import { useSessionStore } from "@/lib/stores/session-store";

/** Media failures that repeating unchanged cannot fix, or that would re-download a large body. */
export function retryAssetMedia(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError) {
    if (error.category === "timeout" || error.category === "too_large") return false;
    if (error.status === 404) return false;
  }
  return shouldRetryApiRequest(failureCount, error);
}

/**
 * The Blob of an asset that a viewer has already loaded under the same size bound, or
 * undefined. Lets a download reuse a preview instead of fetching the same bytes again.
 */
export function getCachedAssetMedia(
  queryClient: QueryClient,
  sessionVersion: number,
  assetId: string,
  maxBytes: number,
): Blob | undefined {
  return queryClient.getQueryData<Blob>(queryKeys.assetMedia(sessionVersion, assetId, maxBytes));
}

interface UseAssetMediaOptions {
  enabled?: boolean;
  gcTime?: number;
  /**
   * Queue the fetch behind the shared frame limiter (at most 4 in flight, first in first out).
   * Use for lists of frame thumbnails; leave off for single large items such as a video
   * preview, which would hold a slot for its whole download.
   */
  limited?: boolean;
}

/**
 * Bytes of one asset for an on-demand preview (`GET /api/v1/assets/{asset_id}/download`).
 * Asset IDs are immutable, so the Blob never goes stale. `gcTime` controls how long the
 * Blob stays in memory after the last viewer unmounts: video previews use 0 so closing a
 * preview releases it immediately. Timeouts, over-limit bodies and missing (404) assets
 * are not retried automatically; the operator can retry explicitly.
 *
 * A fetch that nobody wants any more (every observer is disabled, for example a thumbnail
 * that scrolled away) is cancelled: a still-queued request never starts. The cache entry is
 * shared by key, so a viewer that still observes it keeps the request alive.
 */
export function useAssetMedia(
  assetId: string | null,
  maxBytes: number,
  options: UseAssetMediaOptions = {},
) {
  const { enabled = true, gcTime = 30_000, limited = false } = options;
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const queryKey = queryKeys.assetMedia(sessionVersion, assetId ?? "", maxBytes);
  const active = enabled && Boolean(assetId);
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => {
      const fetchBlob = () =>
        apiGetBlob("/api/v1/assets/{asset_id}/download", {
          signal,
          maxBytes,
          pathParams: { asset_id: assetId ?? "" },
        });
      return limited ? frameFetchLimiter.run(fetchBlob, signal) : fetchBlob();
    },
    enabled: active,
    staleTime: Infinity,
    gcTime,
    retry: retryAssetMedia,
  });
  const keyHash = JSON.stringify(queryKey);
  useEffect(() => {
    if (active || !assetId) return;
    const cached = queryClient.getQueryCache().find({ queryKey, exact: true });
    if (cached && cached.state.fetchStatus === "fetching" && !cached.isActive()) {
      void cached.cancel({ revert: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyHash stands for queryKey
  }, [active, assetId, keyHash, queryClient]);
  return query;
}
