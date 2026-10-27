import {
  Activity,
  CheckCircle2,
  KeyRound,
  LoaderCircle,
  Pencil,
  Plus,
  Server,
  ShieldAlert,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmActionDialog } from "@/components/shared/confirm-action-dialog";
import { PageHeader } from "@/components/shared/page-header";
import { QueryState } from "@/components/shared/query-state";
import { Button } from "@/components/ui/button";
import {
  concurrencyExceedsAccounts,
  gatewayAccounts,
  useConnectionAccounts,
  useConnections,
  useCreateAccount,
  useCreateConnection,
  useDeleteAccount,
  useTestAccount,
  useTestConnection,
  useUpdateAccount,
  type Connection,
} from "@/entities/connection/api";
import { ConnectionEditForm } from "@/features/connections/components/connection-edit-form";
import { actionErrorMessage, authErrorMessage } from "@/lib/api/errors";
import { formatNumber, formatTime } from "@/lib/i18n/formatters";
import { useSessionStore } from "@/lib/stores/session-store";
import { cn } from "@/lib/utils";

/** Limits mirrored from the OpenAPI ConnectionCreateIn / AccountCreateIn schemas. */
const MAX_CONCURRENCY_LIMITS = { min: 1, max: 20 } as const;
const TIMEOUT_SECONDS_LIMITS = { min: 5, max: 120 } as const;
const PRIORITY_LIMITS = { min: 0, max: 10000 } as const;

/** Row-level actions whose failures are shown under the row; labels live in `connections:actions`. */
type RowAction =
  "testConnection" | "enableAccount" | "disableAccount" | "testAccount" | "removeAccount";

interface RowError {
  id: string;
  action: RowAction;
  error: unknown;
}

function clampNumber(value: number, limits: { min: number; max: number }): number {
  if (!Number.isFinite(value)) return limits.min;
  return Math.min(limits.max, Math.max(limits.min, Math.round(value)));
}

function formatLatency(latencyMs: number | null): string {
  if (latencyMs === null) return "—";
  return `${formatNumber(latencyMs, { maximumFractionDigits: 1 })} ms`;
}

function healthBadgeClass(state: Connection["health_state"]): string {
  switch (state) {
    case "healthy":
      return "border-success/30 bg-success/10 text-success";
    case "degraded":
      return "border-warning/30 bg-warning/10 text-warning";
    case "auth_error":
    case "unavailable":
      return "border-destructive/30 bg-destructive/10 text-destructive";
    default:
      return "border-border bg-secondary text-muted-foreground";
  }
}

function AccountPoolPanel({ connection }: { connection: Connection }) {
  const { t } = useTranslation("connections");
  const activeAdminToken = useSessionStore((state) => state.adminToken);
  const accountsQuery = useConnectionAccounts(connection.id);
  const createAccount = useCreateAccount(connection.id);
  const updateAccount = useUpdateAccount(connection.id);
  const deleteAccount = useDeleteAccount(connection.id);
  const testAccount = useTestAccount(connection.id);

  const [showAddAccount, setShowAddAccount] = useState(false);
  const [label, setLabel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [proxyUrl, setProxyUrl] = useState("");
  const [priority, setPriority] = useState(100);
  const [testingAccountId, setTestingAccountId] = useState<string | null>(null);
  const [deletingAccountId, setDeletingAccountId] = useState<string | null>(null);
  const [confirmDeleteAccountId, setConfirmDeleteAccountId] = useState<string | null>(null);
  const [accountError, setAccountError] = useState<RowError | null>(null);

  function closeAddAccount() {
    setShowAddAccount(false);
    setApiKey("");
    setProxyUrl("");
    createAccount.reset();
  }

  const accounts = accountsQuery.data ?? [];
  const capabilitiesEntries = Object.entries(connection.capabilities_snapshot ?? {});

  return (
    <div className="space-y-4 rounded-2xl border border-border bg-[var(--glass-strong)] p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
        <div>
          <div className="flex items-center gap-2">
            <Server className="size-4 text-primary" aria-hidden="true" />
            <h3 className="text-base font-semibold">
              {t("pool.title", { name: connection.name })}
            </h3>
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">{t("pool.description")}</p>
        </div>

        <Button
          type="button"
          size="sm"
          variant={showAddAccount ? "outline" : "default"}
          onClick={() => {
            if (showAddAccount) {
              closeAddAccount();
              return;
            }
            createAccount.reset();
            setShowAddAccount(true);
          }}
        >
          {showAddAccount ? (
            <>
              <X className="size-4" aria-hidden="true" />
              {t("pool.close")}
            </>
          ) : (
            <>
              <Plus className="size-4" aria-hidden="true" />
              {t("pool.addAccount")}
            </>
          )}
        </Button>
      </div>

      {capabilitiesEntries.length > 0 && (
        <div className="rounded-lg border border-border bg-card p-3">
          <p className="text-xs font-semibold text-foreground">{t("pool.capabilitySnapshot")}</p>
          <dl className="mt-2 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
            {capabilitiesEntries.slice(0, 8).map(([key, value]) => (
              <div key={key} className="min-w-0">
                <dt className="truncate font-mono text-xs text-muted-foreground">{key}</dt>
                <dd className="truncate font-medium text-foreground">
                  {typeof value === "object" && value !== null
                    ? Array.isArray(value)
                      ? t("pool.itemsCount", { count: value.length })
                      : t("pool.configured")
                    : String(value)}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      )}

      {showAddAccount && (
        <form
          aria-label={t("pool.form.ariaLabel")}
          className="space-y-3 glass rounded-3xl p-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!label.trim() || !apiKey.trim() || createAccount.isPending) return;
            createAccount.mutate(
              {
                label: label.trim(),
                api_key: apiKey.trim(),
                proxy_url: proxyUrl.trim() || null,
                priority,
                enabled: true,
              },
              {
                onSuccess: () => {
                  setLabel("");
                  setApiKey("");
                  setProxyUrl("");
                  setShowAddAccount(false);
                },
              },
            );
          }}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-xs font-medium">
              <span>{t("pool.form.label")}</span>
              <input
                required
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                placeholder={t("pool.form.labelPlaceholder")}
                className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </label>
            <label className="space-y-1 text-xs font-medium">
              <span>{t("pool.form.priority")}</span>
              <input
                type="number"
                min={PRIORITY_LIMITS.min}
                max={PRIORITY_LIMITS.max}
                value={priority}
                onChange={(event) =>
                  setPriority(clampNumber(Number(event.target.value), PRIORITY_LIMITS))
                }
                className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </label>
            <label className="space-y-1 text-xs font-medium sm:col-span-2">
              <span>{t("pool.form.apiKey")}</span>
              <input
                required
                type="password"
                autoComplete="off"
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
                placeholder={t("pool.form.apiKeyPlaceholder")}
                className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </label>
            <label className="space-y-1 text-xs font-medium sm:col-span-2">
              <span>{t("pool.form.proxyUrl")}</span>
              <input
                value={proxyUrl}
                onChange={(event) => setProxyUrl(event.target.value)}
                placeholder={t("pool.form.proxyUrlPlaceholder")}
                className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </label>
          </div>

          {createAccount.isError && (
            <p role="alert" className="text-xs text-destructive">
              {actionErrorMessage(
                createAccount.error,
                activeAdminToken,
                t("actions.createAccount"),
              )}
            </p>
          )}

          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={closeAddAccount}>
              {t("pool.form.cancel")}
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={!label.trim() || !apiKey.trim() || createAccount.isPending}
            >
              {createAccount.isPending ? t("pool.form.submitting") : t("pool.form.submit")}
            </Button>
          </div>
        </form>
      )}

      <QueryState
        isLoading={accountsQuery.isPending}
        isError={accountsQuery.isError}
        isEmpty={accounts.length === 0}
        hasData={accounts.length > 0}
        loadingMessage={t("pool.accounts.loading")}
        errorMessage={authErrorMessage(
          accountsQuery.error,
          activeAdminToken,
          t("resources.accounts"),
        )}
        emptyTitle={t("pool.accounts.emptyTitle")}
        emptyDescription={t("pool.accounts.emptyDescription")}
        onRetry={() => void accountsQuery.refetch()}
      >
        <ul className="space-y-2.5">
          {accounts.map((account) => (
            <li key={account.id} className="space-y-3 glass rounded-3xl p-3.5">
              <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <KeyRound className="size-3.5 text-primary" aria-hidden="true" />
                    <span className="text-sm font-semibold">{account.label}</span>
                    <span
                      className={cn(
                        "rounded-full border px-2 py-0.5 text-xs font-medium",
                        healthBadgeClass(account.health_state),
                      )}
                    >
                      {t(`healthStates.${account.health_state}`)}
                    </span>
                    <span className="rounded bg-secondary px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                      {t("pool.accounts.priority", { priority: account.priority })}
                    </span>
                  </div>
                  <p className="font-mono text-xs text-muted-foreground">
                    {t("pool.accounts.meta", {
                      key: account.api_key_masked,
                      latency: formatLatency(account.latency_ms),
                    })}
                    {account.proxy_display_host
                      ? t("pool.accounts.proxyPart", { host: account.proxy_display_host })
                      : ""}
                  </p>
                  {account.last_error_redacted && (
                    <p className="text-xs text-destructive">{account.last_error_redacted}</p>
                  )}
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={updateAccount.isPending}
                    onClick={() => {
                      setAccountError(null);
                      updateAccount.mutate(
                        account.id,
                        { enabled: !account.enabled },
                        {
                          onError: (error) =>
                            setAccountError({
                              id: account.id,
                              action: account.enabled ? "disableAccount" : "enableAccount",
                              error,
                            }),
                        },
                      );
                    }}
                  >
                    {account.enabled ? t("pool.accounts.disable") : t("pool.accounts.enable")}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={testAccount.isPending && testingAccountId === account.id}
                    onClick={() => {
                      setTestingAccountId(account.id);
                      setAccountError(null);
                      testAccount.mutate(account.id, {
                        onSuccess: () => setTestingAccountId(null),
                        onError: (error) => {
                          setTestingAccountId(null);
                          setAccountError({ id: account.id, action: "testAccount", error });
                        },
                      });
                    }}
                  >
                    {testAccount.isPending && testingAccountId === account.id ? (
                      <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Activity className="size-3.5" aria-hidden="true" />
                    )}
                    {t("pool.accounts.test")}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={
                      confirmDeleteAccountId === account.id ||
                      (deleteAccount.isPending && deletingAccountId === account.id)
                    }
                    onClick={() => {
                      setAccountError(null);
                      setConfirmDeleteAccountId(account.id);
                    }}
                  >
                    <Trash2 className="size-3.5 text-destructive" aria-hidden="true" />
                    {t("pool.accounts.remove")}
                  </Button>
                </div>
              </div>

              {confirmDeleteAccountId === account.id && (
                <ConfirmActionDialog
                  title={t("pool.accounts.removeConfirmTitle", { label: account.label })}
                  confirmLabel={
                    deleteAccount.isPending && deletingAccountId === account.id
                      ? t("pool.accounts.removing")
                      : t("pool.accounts.removeConfirmAction")
                  }
                  destructive
                  isSubmitting={deleteAccount.isPending && deletingAccountId === account.id}
                  onCancel={() => setConfirmDeleteAccountId(null)}
                  onConfirm={() => {
                    setDeletingAccountId(account.id);
                    deleteAccount.mutate(account.id, {
                      onSuccess: () => {
                        setDeletingAccountId(null);
                        setConfirmDeleteAccountId(null);
                      },
                      onError: (error) => {
                        setDeletingAccountId(null);
                        setConfirmDeleteAccountId(null);
                        setAccountError({ id: account.id, action: "removeAccount", error });
                      },
                    });
                  }}
                >
                  <p>{t("pool.accounts.removeConfirmDesc")}</p>
                </ConfirmActionDialog>
              )}

              {accountError?.id === account.id && (
                <p role="alert" className="text-xs text-destructive">
                  {actionErrorMessage(
                    accountError.error,
                    activeAdminToken,
                    t(`actions.${accountError.action}`),
                  )}
                </p>
              )}
            </li>
          ))}
        </ul>
      </QueryState>
    </div>
  );
}

/** The only provider type the studio creates connections for. */
const CREATABLE_PROVIDER_TYPE = "muse2api";

/** Workspace-level provider connections; every project generates through these. */
export function ConnectionsPage() {
  const { t } = useTranslation("connections");
  const activeAdminToken = useSessionStore((state) => state.adminToken);
  const connectionsQuery = useConnections();
  const createConnection = useCreateConnection();
  const testConnection = useTestConnection();

  const [selectedConnectionId, setSelectedConnectionId] = useState<string | null>(null);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [maxConcurrency, setMaxConcurrency] = useState(2);
  const [timeoutSeconds, setTimeoutSeconds] = useState(30);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [connectionError, setConnectionError] = useState<RowError | null>(null);

  function closeCreateForm() {
    setShowCreateForm(false);
    setApiKey("");
    createConnection.reset();
  }

  const connections = connectionsQuery.data ?? [];
  const activeConnection =
    connections.find((item) => item.id === selectedConnectionId) ?? connections[0] ?? null;

  return (
    <div data-testid="connections-page" className="space-y-6">
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <>
            <Button
              type="button"
              size="sm"
              variant={showCreateForm ? "outline" : "default"}
              onClick={() => {
                if (showCreateForm) {
                  closeCreateForm();
                  return;
                }
                createConnection.reset();
                setShowCreateForm(true);
              }}
            >
              {showCreateForm ? (
                <>
                  <X className="size-4" aria-hidden="true" />
                  {t("closeForm")}
                </>
              ) : (
                <>
                  <Plus className="size-4" aria-hidden="true" />
                  {t("newConnection")}
                </>
              )}
            </Button>
          </>
        }
      />

      {showCreateForm && (
        <form
          aria-label={t("form.ariaLabel")}
          className="space-y-4 rounded-xl border border-primary/20 bg-secondary/40 p-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!name.trim() || !baseUrl.trim() || createConnection.isPending) return;
            createConnection.mutate(
              {
                name: name.trim(),
                provider_type: CREATABLE_PROVIDER_TYPE,
                base_url: baseUrl.trim(),
                api_key: apiKey.trim() || null,
                max_concurrency: maxConcurrency,
                timeout_seconds: timeoutSeconds,
                enabled: true,
              },
              {
                onSuccess: (created) => {
                  setName("");
                  setApiKey("");
                  setShowCreateForm(false);
                  setSelectedConnectionId(created.id);
                },
              },
            );
          }}
        >
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="space-y-1 text-xs font-medium">
              <span>{t("form.name")}</span>
              <input
                required
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder={t("form.namePlaceholder")}
                className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </label>
            {/* Connections are created for muse2api only; the backend's mock provider is a
                development/test seam and is deliberately not offered here. */}
            <div className="space-y-1 text-xs font-medium">
              <span id="create-connection-provider-type">{t("form.providerType")}</span>
              <p
                aria-labelledby="create-connection-provider-type"
                className="flex h-9 w-full items-center rounded-lg border border-input bg-secondary/60 px-3 font-mono text-sm text-muted-foreground"
              >
                {CREATABLE_PROVIDER_TYPE}
              </p>
            </div>
            <label className="space-y-1 text-xs font-medium">
              <span>{t("form.baseUrl")}</span>
              <input
                required
                type="url"
                value={baseUrl}
                onChange={(event) => setBaseUrl(event.target.value)}
                placeholder={t("form.baseUrlPlaceholder")}
                className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </label>
            <label className="space-y-1 text-xs font-medium">
              <span>{t("form.apiKey")}</span>
              <input
                type="password"
                autoComplete="off"
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
                placeholder={t("form.apiKeyPlaceholder")}
                className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </label>
            <label className="space-y-1 text-xs font-medium">
              <span>{t("form.maxConcurrency")}</span>
              <input
                type="number"
                min={MAX_CONCURRENCY_LIMITS.min}
                max={MAX_CONCURRENCY_LIMITS.max}
                value={maxConcurrency}
                onChange={(event) =>
                  setMaxConcurrency(clampNumber(Number(event.target.value), MAX_CONCURRENCY_LIMITS))
                }
                className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </label>
            <label className="space-y-1 text-xs font-medium">
              <span>{t("form.timeoutSeconds")}</span>
              <input
                type="number"
                min={TIMEOUT_SECONDS_LIMITS.min}
                max={TIMEOUT_SECONDS_LIMITS.max}
                value={timeoutSeconds}
                onChange={(event) =>
                  setTimeoutSeconds(clampNumber(Number(event.target.value), TIMEOUT_SECONDS_LIMITS))
                }
                className="h-9 w-full rounded-lg border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </label>
          </div>

          {createConnection.isError && (
            <p role="alert" className="text-xs text-destructive">
              {actionErrorMessage(
                createConnection.error,
                activeAdminToken,
                t("actions.createConnection"),
              )}
            </p>
          )}

          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={closeCreateForm}>
              {t("form.cancel")}
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={!name.trim() || !baseUrl.trim() || createConnection.isPending}
            >
              {createConnection.isPending ? t("form.submitting") : t("form.submit")}
            </Button>
          </div>
        </form>
      )}

      <QueryState
        isLoading={connectionsQuery.isPending}
        isError={connectionsQuery.isError}
        isEmpty={connections.length === 0}
        hasData={connections.length > 0}
        loadingMessage={t("list.loading")}
        errorMessage={authErrorMessage(
          connectionsQuery.error,
          activeAdminToken,
          t("resources.connections"),
        )}
        emptyTitle={t("list.emptyTitle")}
        emptyDescription={t("list.emptyDescription")}
        onRetry={() => void connectionsQuery.refetch()}
      >
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="space-y-3 lg:col-span-5">
            {connections.map((conn) => {
              const isSelected = activeConnection?.id === conn.id;
              return (
                <div
                  key={conn.id}
                  data-testid={`connection-card-${conn.id}`}
                  className={cn(
                    "rounded-xl border p-4 transition-all",
                    isSelected
                      ? "border-primary bg-primary/5 shadow-xs"
                      : "border-border bg-background hover:border-primary/40",
                  )}
                >
                  {/* A real button (not a clickable div) so the card is keyboard selectable; the
                      "Test & probe" action stays a sibling to avoid nesting interactive content. */}
                  <button
                    type="button"
                    aria-pressed={isSelected}
                    aria-label={t("list.selectAria", { name: conn.name })}
                    aria-describedby={`connection-details-${conn.id}`}
                    onClick={() => setSelectedConnectionId(conn.id)}
                    className="flex w-full cursor-pointer items-start justify-between gap-3 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                  >
                    <span id={`connection-details-${conn.id}`} className="block min-w-0">
                      <span className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="min-w-0 truncate text-sm font-semibold">{conn.name}</span>
                        <span className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                          {conn.provider_type}
                        </span>
                      </span>
                      <span className="mt-1 block truncate text-xs text-muted-foreground">
                        {conn.base_url}
                      </span>
                      <span className="mt-1 block break-words font-mono text-xs text-muted-foreground">
                        {t("list.specs", {
                          max: conn.max_concurrency,
                          timeout: conn.timeout_seconds,
                          key: conn.api_key_masked,
                        })}
                      </span>
                    </span>

                    <span className="block shrink-0 text-right text-xs">
                      <span
                        className={cn(
                          "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium",
                          healthBadgeClass(conn.health_state),
                        )}
                      >
                        {conn.health_state === "healthy" ? (
                          <CheckCircle2 className="size-3" aria-hidden="true" />
                        ) : conn.health_state === "auth_error" ||
                          conn.health_state === "unavailable" ? (
                          <ShieldAlert className="size-3" aria-hidden="true" />
                        ) : null}
                        {t(`healthStates.${conn.health_state}`)}
                      </span>
                      <span className="mt-1 block font-mono text-muted-foreground">
                        {formatLatency(conn.latency_ms)}
                      </span>
                    </span>
                  </button>

                  {conn.last_error_redacted && (
                    <p className="mt-2 rounded border border-destructive/30 bg-destructive/5 px-2.5 py-1.5 text-xs text-destructive">
                      {conn.last_error_redacted}
                    </p>
                  )}

                  {concurrencyExceedsAccounts(conn) && (
                    <p
                      role="note"
                      className="mt-2 flex items-center gap-1.5 text-xs text-warning"
                      data-testid={`connection-over-accounts-${conn.id}`}
                    >
                      <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
                      {t("edit.overAccountsShort", {
                        max: conn.max_concurrency,
                        accounts: gatewayAccounts(conn),
                      })}
                    </p>
                  )}

                  <div className="mt-3 flex items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">
                      {conn.last_checked_at
                        ? t("list.checked", { time: formatTime(conn.last_checked_at) })
                        : t("list.neverProbed")}
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={testConnection.isPending && testingId === conn.id}
                      onClick={(event) => {
                        event.stopPropagation();
                        setTestingId(conn.id);
                        setConnectionError(null);
                        testConnection.mutate(conn.id, {
                          onSuccess: () => setTestingId(null),
                          onError: (error) => {
                            setTestingId(null);
                            setConnectionError({ id: conn.id, action: "testConnection", error });
                          },
                        });
                      }}
                    >
                      {testConnection.isPending && testingId === conn.id ? (
                        <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <Activity className="size-3.5" aria-hidden="true" />
                      )}
                      {t("list.testAndProbe")}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-expanded={editingId === conn.id}
                      aria-label={t("edit.editNamed", { name: conn.name })}
                      onClick={() => setEditingId(editingId === conn.id ? null : conn.id)}
                    >
                      <Pencil className="size-3.5" aria-hidden="true" />
                      {t("edit.edit")}
                    </Button>
                  </div>
                  {editingId === conn.id && (
                    <ConnectionEditForm connection={conn} onDone={() => setEditingId(null)} />
                  )}

                  {connectionError?.id === conn.id && (
                    <p role="alert" className="mt-2 text-xs text-destructive">
                      {actionErrorMessage(
                        connectionError.error,
                        activeAdminToken,
                        t(`actions.${connectionError.action}`),
                      )}
                    </p>
                  )}
                </div>
              );
            })}
          </div>

          <div className="lg:col-span-7">
            {activeConnection && (
              <AccountPoolPanel key={activeConnection.id} connection={activeConnection} />
            )}
          </div>
        </div>
      </QueryState>
    </div>
  );
}

export default ConnectionsPage;
