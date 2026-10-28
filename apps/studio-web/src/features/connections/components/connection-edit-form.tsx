import { LoaderCircle, Save, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  gatewayAccounts,
  useUpdateConnection,
  type Connection,
  type ConnectionUpdateRequest,
} from "@/entities/connection/api";
import { actionErrorMessage } from "@/lib/api/errors";
import { useSessionStore } from "@/lib/stores/session-store";

/** Limits mirrored from the OpenAPI ConnectionUpdateIn schema. */
const MAX_CONCURRENCY = { min: 1, max: 20 } as const;
const TIMEOUT_SECONDS = { min: 5, max: 120 } as const;

const fieldClass =
  "h-9 w-full rounded-lg border border-input bg-background px-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60";

/**
 * Edit one connection (`PATCH /api/v1/connections/{id}`), sending changed fields only. The API
 * key field starts empty: leaving it empty keeps the stored key. The provider type is fixed.
 */
export function ConnectionEditForm({
  connection,
  onDone,
}: {
  connection: Connection;
  onDone: () => void;
}) {
  const { t } = useTranslation("connections");
  const adminToken = useSessionStore((state) => state.adminToken);
  const update = useUpdateConnection();
  const [name, setName] = useState(connection.name);
  const [baseUrl, setBaseUrl] = useState(connection.base_url);
  const [apiKey, setApiKey] = useState("");
  const [maxConcurrency, setMaxConcurrency] = useState(connection.max_concurrency);
  const [timeoutSeconds, setTimeoutSeconds] = useState(connection.timeout_seconds);
  const [enabled, setEnabled] = useState(connection.enabled);

  const changes: ConnectionUpdateRequest = {};
  if (name.trim() !== connection.name) changes.name = name.trim();
  if (baseUrl.trim() !== connection.base_url) changes.base_url = baseUrl.trim();
  if (apiKey.trim()) changes.api_key = apiKey.trim();
  if (maxConcurrency !== connection.max_concurrency) changes.max_concurrency = maxConcurrency;
  if (timeoutSeconds !== connection.timeout_seconds) changes.timeout_seconds = timeoutSeconds;
  if (enabled !== connection.enabled) changes.enabled = enabled;
  const changed = Object.keys(changes).length > 0;
  const invalid =
    !name.trim() ||
    baseUrl.trim().length < 4 ||
    !Number.isInteger(maxConcurrency) ||
    maxConcurrency < MAX_CONCURRENCY.min ||
    maxConcurrency > MAX_CONCURRENCY.max ||
    !Number.isFinite(timeoutSeconds) ||
    timeoutSeconds < TIMEOUT_SECONDS.min ||
    timeoutSeconds > TIMEOUT_SECONDS.max;
  const accounts = gatewayAccounts(connection);
  const overAccounts = accounts !== null && accounts > 0 && maxConcurrency > accounts;

  return (
    <form
      data-testid={`connection-edit-${connection.id}`}
      className="mt-3 grid gap-3 border-t border-border pt-3 sm:grid-cols-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!changed || invalid) return;
        update.mutate({ connectionId: connection.id, update: changes }, { onSuccess: onDone });
      }}
    >
      <label className="space-y-1 text-xs font-medium">
        <span>{t("form.name")}</span>
        <input
          className={fieldClass}
          value={name}
          maxLength={128}
          disabled={update.isPending}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <label className="space-y-1 text-xs font-medium">
        <span>{t("form.baseUrl")}</span>
        <input
          className={fieldClass}
          value={baseUrl}
          maxLength={512}
          disabled={update.isPending}
          onChange={(event) => setBaseUrl(event.target.value)}
        />
      </label>
      <label className="space-y-1 text-xs font-medium sm:col-span-2">
        <span>{t("form.apiKey")}</span>
        <input
          type="password"
          autoComplete="new-password"
          className={fieldClass}
          value={apiKey}
          maxLength={4096}
          disabled={update.isPending}
          placeholder={t("edit.apiKeyKeep", { masked: connection.api_key_masked })}
          onChange={(event) => setApiKey(event.target.value)}
        />
      </label>
      <label className="space-y-1 text-xs font-medium">
        <span>{t("form.maxConcurrency")}</span>
        <input
          type="number"
          className={fieldClass}
          min={MAX_CONCURRENCY.min}
          max={MAX_CONCURRENCY.max}
          step={1}
          value={maxConcurrency}
          disabled={update.isPending}
          onChange={(event) => setMaxConcurrency(Number(event.target.value))}
        />
      </label>
      <label className="space-y-1 text-xs font-medium">
        <span>{t("form.timeoutSeconds")}</span>
        <input
          type="number"
          className={fieldClass}
          min={TIMEOUT_SECONDS.min}
          max={TIMEOUT_SECONDS.max}
          value={timeoutSeconds}
          disabled={update.isPending}
          onChange={(event) => setTimeoutSeconds(Number(event.target.value))}
        />
      </label>
      <label className="flex items-center gap-2 text-xs font-medium sm:col-span-2">
        <input
          type="checkbox"
          checked={enabled}
          disabled={update.isPending}
          onChange={(event) => setEnabled(event.target.checked)}
        />
        {t("edit.enabled")}
      </label>

      {overAccounts && (
        <p
          role="note"
          className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/5 p-2.5 text-xs text-warning sm:col-span-2"
        >
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          {t("edit.overAccounts", { max: maxConcurrency, accounts })}
        </p>
      )}
      {(changes.base_url !== undefined || changes.api_key !== undefined) && (
        <p className="text-xs text-muted-foreground sm:col-span-2">{t("edit.retestNote")}</p>
      )}
      {update.isError && (
        <p role="alert" className="text-xs text-destructive sm:col-span-2">
          {actionErrorMessage(update.error, adminToken, t("actions.updateConnection"))}
        </p>
      )}
      <div className="flex flex-wrap gap-2 sm:col-span-2">
        <Button type="submit" size="sm" disabled={!changed || invalid || update.isPending}>
          {update.isPending ? (
            <LoaderCircle className="animate-spin" aria-hidden="true" />
          ) : (
            <Save aria-hidden="true" />
          )}
          {t("edit.save")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={update.isPending}
          onClick={onDone}
        >
          {t("edit.cancel")}
        </Button>
      </div>
    </form>
  );
}
