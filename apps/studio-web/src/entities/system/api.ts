import { useQuery } from "@tanstack/react-query";
import { apiGet } from "@/lib/api/client";
import { queryKeys } from "@/lib/api/queryKeys";

export function useHealth() {
  return useQuery({
    queryKey: queryKeys.health,
    queryFn: ({ signal }) => apiGet("/healthz", { signal }),
    refetchInterval: 30_000,
  });
}

/**
 * Whether product routes need the admin token, read from the shared `/healthz` query (no extra
 * request). Only an explicit `admin_token_required: false` from a successful health check turns
 * the token UI off; while loading, after an error, or when the field is absent the studio keeps
 * asking for a token, which is the safe default.
 */
export function useAdminTokenRequired(): boolean {
  const healthQuery = useHealth();
  if (healthQuery.isError) return true;
  return healthQuery.data?.admin_token_required !== false;
}
