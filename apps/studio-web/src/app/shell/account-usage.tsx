import { LoaderCircle, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useConnectionQuota, useConnections, type AccountQuota } from "@/entities/connection/api";
import { useGenerationSettingsStore } from "@/features/shot-board/generation-settings-store";
import { ApiError } from "@/lib/api/client";
import { cn } from "@/lib/utils";

/** Above this share of the weekly allowance the bar turns to the "act now" colour. */
const NEARLY_USED_PCT = 80;

/**
 * How much of their muse.ai allowance the gateway accounts have used, for the enabled muse2api
 * connection, as the gateway last read each account's Usage settings. Only loaded while shown.
 */
export function AccountUsage({ projectId, enabled }: { projectId: string; enabled: boolean }) {
  const { t } = useTranslation();
  const connections = useConnections();
  const chosenId = useGenerationSettingsStore((state) => state.byProject[projectId]?.connectionId);
  const gateways = (connections.data ?? []).filter(
    (item) => item.enabled && item.provider_type === "muse2api",
  );
  // The connection the project generates with, else the first enabled gateway.
  const connection = gateways.find((item) => item.id === chosenId) ?? gateways[0];
  const quota = useConnectionQuota(connection?.id ?? null, { enabled });
  if (!connection) return null;

  const accounts = quota.data ?? [];
  // A failed "read again" keeps the accounts already shown and says so under them.
  const failure = quota.data ? null : quota.error;
  const refreshFailure = quota.data ? quota.refresh.error : null;
  return (
    <section
      aria-labelledby="queue-account-usage"
      data-testid="queue-account-usage"
      className="mb-4 rounded-xl bg-secondary p-3"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3
          id="queue-account-usage"
          className="min-w-0 truncate text-xs font-medium text-muted-foreground"
        >
          {t("shell.usage.title")}
          {gateways.length > 1 && ` · ${connection.name}`}
        </h3>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs"
          disabled={quota.isFetching || quota.refresh.isPending}
          onClick={() => quota.refresh.mutate()}
        >
          {quota.refresh.isPending ? (
            <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <RefreshCw className="size-3.5" aria-hidden="true" />
          )}
          {t("shell.usage.refresh")}
        </Button>
      </div>
      {quota.isPending ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t("shell.usage.loading")}
        </p>
      ) : failure ? (
        <p role="alert" className="text-sm text-destructive">
          {failure instanceof ApiError && typeof failure.detail === "string"
            ? failure.detail
            : t("shell.usage.failed")}
        </p>
      ) : accounts.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("shell.usage.noAccounts")}</p>
      ) : (
        <ul className="grid gap-3">
          {accounts.map((account) => (
            <AccountRow key={account.account_id} account={account} />
          ))}
        </ul>
      )}
      {refreshFailure && (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {refreshFailure instanceof ApiError && typeof refreshFailure.detail === "string"
            ? refreshFailure.detail
            : t("shell.usage.failed")}
        </p>
      )}
    </section>
  );
}

function AccountRow({ account }: { account: AccountQuota }) {
  const { t } = useTranslation();
  const used = account.found ? (account.weekly_used_pct ?? null) : null;
  const name = account.label || account.account_id;
  return (
    <li data-testid={`account-usage-${account.account_id}`} className="min-w-0 text-sm">
      <p className="flex items-baseline justify-between gap-2">
        <span className="min-w-0 truncate font-medium">
          {name}
          {account.plan && (
            <span className="font-normal text-muted-foreground"> · {account.plan}</span>
          )}
        </span>
        {used !== null && (
          <span className={cn("shrink-0 tabular-nums", used >= NEARLY_USED_PCT && "text-rec")}>
            {t("shell.usage.used", { pct: Math.round(used) })}
          </span>
        )}
      </p>
      {used !== null && (
        <span
          role="meter"
          aria-label={t("shell.usage.meter", { name })}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(used)}
          className="mt-1.5 block h-1.5 overflow-hidden rounded-full bg-accent"
        >
          <span
            className={cn(
              "block h-full rounded-full",
              used >= NEARLY_USED_PCT ? "bg-rec" : "bg-foreground",
            )}
            style={{ width: `${Math.min(100, Math.max(0, used))}%` }}
          />
        </span>
      )}
      <p className="mt-1 text-xs text-muted-foreground">
        {[
          !account.enabled && t("shell.usage.disabled"),
          account.status &&
            account.status !== "active" &&
            t("shell.usage.status", { status: account.status }),
          account.resets_at && t("shell.usage.resets", { when: account.resets_at }),
          account.extra_left != null && t("shell.usage.extra", { count: account.extra_left }),
          used === null && !account.error && t("shell.usage.unread"),
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {account.error && (
        <p className="mt-0.5 text-xs text-destructive">
          {t("shell.usage.readFailed", { error: account.error })}
        </p>
      )}
    </li>
  );
}
