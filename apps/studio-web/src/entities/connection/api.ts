import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { apiDelete, apiGet, apiPatch, apiPost } from "@/lib/api/client";
import { queryKeys } from "@/lib/api/queryKeys";
import type { components } from "@/lib/api/schema";
import { useSessionStore } from "@/lib/stores/session-store";

export type Connection = components["schemas"]["ConnectionOut"];
export type ConnectionCreateRequest = components["schemas"]["ConnectionCreateIn"];
export type ConnectionAccount = components["schemas"]["AccountOut"];
export type AccountCreateRequest = components["schemas"]["AccountCreateIn"];
export type AccountUpdateRequest = components["schemas"]["AccountUpdateIn"];
export type AccountQuota = components["schemas"]["AccountQuotaOut"];
export type ConnectionUpdateRequest = components["schemas"]["ConnectionUpdateIn"];

/**
 * Accounts behind the gateway, recorded by the last "Test & probe"
 * (`capabilities_snapshot.gateway_accounts`); null when unknown.
 */
export function gatewayAccounts(
  connection: Pick<Connection, "capabilities_snapshot">,
): number | null {
  const value = connection.capabilities_snapshot?.gateway_accounts;
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

/**
 * Concurrency above the gateway's account count only queues work inside the gateway (and
 * hides it from the Studio queue), so the Connections page warns about it.
 */
export function concurrencyExceedsAccounts(
  connection: Pick<Connection, "capabilities_snapshot" | "max_concurrency">,
): boolean {
  const accounts = gatewayAccounts(connection);
  return accounts !== null && accounts > 0 && connection.max_concurrency > accounts;
}

/** Change a connection's settings (`PATCH /api/v1/connections/{connection_id}`). */
export function useUpdateConnection() {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: queryKeys.connectionActions(sessionVersion),
    mutationFn: ({
      connectionId,
      update,
    }: {
      connectionId: string;
      update: ConnectionUpdateRequest;
    }) =>
      apiPatch<Connection>("/api/v1/connections/{connection_id}", update, {
        pathParams: { connection_id: connectionId },
      }),
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: queryKeys.connections(sessionVersion) }),
  });
}

export function useConnections() {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  return useQuery({
    queryKey: queryKeys.connections(sessionVersion),
    queryFn: ({ signal }) => apiGet("/api/v1/connections", { signal }),
  });
}

export function useConnectionAccounts(connectionId: string | null) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  return useQuery({
    queryKey: queryKeys.connectionAccounts(sessionVersion, connectionId ?? ""),
    queryFn: ({ signal }) =>
      apiGet("/api/v1/connections/{connection_id}/accounts", {
        signal,
        pathParams: { connection_id: connectionId! },
      }),
    enabled: Boolean(connectionId),
  });
}

export function useCreateConnection() {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: queryKeys.connectionActions(sessionVersion),
    mutationFn: ({ request }: { request: ConnectionCreateRequest; sessionVersion: number }) =>
      apiPost("/api/v1/connections", request),
    onSettled: (_data, _error, variables) =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: queryKeys.connections(variables.sessionVersion),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.metricsSummary(variables.sessionVersion),
        }),
      ]),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (
      request: ConnectionCreateRequest,
      callbacks?: {
        onSuccess?: (connection: Connection) => void;
        onError?: (error: unknown) => void;
      },
    ) =>
      rawMutate(
        { request, sessionVersion },
        {
          onSuccess: (data) => callbacks?.onSuccess?.(data),
          onError: (error) => callbacks?.onError?.(error),
        },
      ),
    [rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

export function useTestConnection() {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: queryKeys.connectionActions(sessionVersion),
    mutationFn: ({ connectionId }: { connectionId: string; sessionVersion: number }) =>
      apiPost("/api/v1/connections/{connection_id}/test", undefined, {
        pathParams: { connection_id: connectionId },
      }),
    onSettled: (_data, _error, variables) =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: queryKeys.connections(variables.sessionVersion),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.connectionAccounts(variables.sessionVersion, variables.connectionId),
        }),
      ]),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (
      connectionId: string,
      callbacks?: {
        onSuccess?: (connection: Connection) => void;
        onError?: (error: unknown) => void;
      },
    ) =>
      rawMutate(
        { connectionId, sessionVersion },
        {
          onSuccess: (data) => callbacks?.onSuccess?.(data),
          onError: (error) => callbacks?.onError?.(error),
        },
      ),
    [rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

export function useCreateAccount(connectionId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: queryKeys.connectionActions(sessionVersion),
    mutationFn: ({
      request,
      connectionId: scopeConnectionId,
    }: {
      request: AccountCreateRequest;
      connectionId: string;
      sessionVersion: number;
    }) =>
      apiPost("/api/v1/connections/{connection_id}/accounts", request, {
        pathParams: { connection_id: scopeConnectionId },
      }),
    onSettled: (_data, _error, variables) =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: queryKeys.connectionAccounts(variables.sessionVersion, variables.connectionId),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.connections(variables.sessionVersion),
        }),
      ]),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (
      request: AccountCreateRequest,
      callbacks?: {
        onSuccess?: (account: ConnectionAccount) => void;
        onError?: (error: unknown) => void;
      },
    ) =>
      rawMutate(
        { request, connectionId, sessionVersion },
        {
          onSuccess: (data) => callbacks?.onSuccess?.(data),
          onError: (error) => callbacks?.onError?.(error),
        },
      ),
    [connectionId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

export function useUpdateAccount(connectionId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: queryKeys.connectionActions(sessionVersion),
    mutationFn: ({
      accountId,
      update,
      connectionId: scopeConnectionId,
    }: {
      accountId: string;
      update: AccountUpdateRequest;
      connectionId: string;
      sessionVersion: number;
    }) =>
      apiPatch<ConnectionAccount>(
        "/api/v1/connections/{connection_id}/accounts/{account_id}",
        update,
        {
          pathParams: { connection_id: scopeConnectionId, account_id: accountId },
        },
      ),
    onSettled: (_data, _error, variables) =>
      queryClient.invalidateQueries({
        queryKey: queryKeys.connectionAccounts(variables.sessionVersion, variables.connectionId),
      }),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (
      accountId: string,
      update: AccountUpdateRequest,
      callbacks?: {
        onSuccess?: (account: ConnectionAccount) => void;
        onError?: (error: unknown) => void;
      },
    ) =>
      rawMutate(
        { accountId, update, connectionId, sessionVersion },
        {
          onSuccess: (data) => callbacks?.onSuccess?.(data),
          onError: (error) => callbacks?.onError?.(error),
        },
      ),
    [connectionId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

export function useDeleteAccount(connectionId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: queryKeys.connectionActions(sessionVersion),
    mutationFn: ({
      accountId,
      connectionId: scopeConnectionId,
    }: {
      accountId: string;
      connectionId: string;
      sessionVersion: number;
    }) =>
      apiDelete<null>("/api/v1/connections/{connection_id}/accounts/{account_id}", {
        pathParams: { connection_id: scopeConnectionId, account_id: accountId },
      }),
    onSettled: (_data, _error, variables) =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: queryKeys.connectionAccounts(variables.sessionVersion, variables.connectionId),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.connections(variables.sessionVersion),
        }),
      ]),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (
      accountId: string,
      callbacks?: { onSuccess?: () => void; onError?: (error: unknown) => void },
    ) =>
      rawMutate(
        { accountId, connectionId, sessionVersion },
        {
          onSuccess: () => callbacks?.onSuccess?.(),
          onError: (error) => callbacks?.onError?.(error),
        },
      ),
    [connectionId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

export function useTestAccount(connectionId: string) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: queryKeys.connectionActions(sessionVersion),
    mutationFn: ({
      accountId,
      connectionId: scopeConnectionId,
    }: {
      accountId: string;
      connectionId: string;
      sessionVersion: number;
    }) =>
      apiPost("/api/v1/connections/{connection_id}/accounts/{account_id}/test", undefined, {
        pathParams: { connection_id: scopeConnectionId, account_id: accountId },
      }),
    onSettled: (_data, _error, variables) =>
      Promise.all([
        queryClient.invalidateQueries({
          queryKey: queryKeys.connectionAccounts(variables.sessionVersion, variables.connectionId),
        }),
        queryClient.invalidateQueries({
          queryKey: queryKeys.connections(variables.sessionVersion),
        }),
      ]),
  });
  const { mutate: rawMutate } = mutation;
  const mutate = useCallback(
    (
      accountId: string,
      callbacks?: {
        onSuccess?: (account: ConnectionAccount) => void;
        onError?: (error: unknown) => void;
      },
    ) =>
      rawMutate(
        { accountId, connectionId, sessionVersion },
        {
          onSuccess: (data) => callbacks?.onSuccess?.(data),
          onError: (error) => callbacks?.onError?.(error),
        },
      ),
    [connectionId, rawMutate, sessionVersion],
  );
  return { ...mutation, mutate };
}

/**
 * Usage of each muse.ai account behind a muse2api connection, as the gateway reads it from the
 * account's Usage settings (cached there for 30 minutes). Read-only; spends no generation.
 * `refresh` makes the gateway read the settings again.
 */
/** The gateway reads each account's settings in a browser tab, which takes tens of seconds. */
const QUOTA_TIMEOUT_MS = 150_000;

export function useConnectionQuota(connectionId: string | null, options?: { enabled?: boolean }) {
  const sessionVersion = useSessionStore((state) => state.sessionVersion);
  const queryClient = useQueryClient();
  const queryKey = queryKeys.connectionQuota(sessionVersion, connectionId ?? "");
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      apiGet("/api/v1/connections/{connection_id}/quota", {
        signal,
        pathParams: { connection_id: connectionId! },
        timeoutMs: QUOTA_TIMEOUT_MS,
      }),
    enabled: Boolean(connectionId) && (options?.enabled ?? true),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const refresh = useMutation({
    mutationKey: queryKeys.connectionQuotaRefresh(sessionVersion, connectionId ?? ""),
    mutationFn: () =>
      apiGet("/api/v1/connections/{connection_id}/quota", {
        pathParams: { connection_id: connectionId! },
        query: { refresh: true },
        timeoutMs: QUOTA_TIMEOUT_MS,
      }),
    onSuccess: (data) => queryClient.setQueryData(queryKey, data),
  });
  return { ...query, refresh };
}
