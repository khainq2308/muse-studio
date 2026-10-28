import { KeyRound, Server, ShieldCheck } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useAdminTokenRequired } from "@/entities/system/api";
import { AdminTokenForm } from "@/features/admin-session/components/admin-token-form";
import { ApiStatusBadge } from "@/features/api-status/components/api-status-badge";
import { getApiStatusPresentation } from "@/features/api-status/status";
import { useApiStatus } from "@/features/api-status/use-api-status";
import { useSessionStore } from "@/lib/stores/session-store";
import { cn } from "@/lib/utils";

/**
 * Admin session and API health in one control. The token form only matters once per session,
 * so it lives in a popover; API trouble and a missing token stay visible on the trigger.
 * When the backend reports that no admin token is required (a token-less development server),
 * the token form and every missing-token prompt are hidden and only API health remains.
 */
export function SessionMenu() {
  const { t } = useTranslation();
  const { t: tSession } = useTranslation("admin-session");
  const { t: tStatus } = useTranslation("api-status");
  const tokenRequired = useAdminTokenRequired();
  const hasToken = useSessionStore((state) => Boolean(state.adminToken));
  const apiStatus = useApiStatus();
  const presentation = getApiStatusPresentation(apiStatus);
  const apiProblem = apiStatus === "offline" || apiStatus === "unknown";
  const statusLabel = `${tStatus("badgeLabel")} ${tStatus(`states.${apiStatus}`)}`;
  // Without a required token there is nothing to connect, so the trigger never prompts for one.
  const needsToken = tokenRequired && !hasToken;

  return (
    <Popover>
      <PopoverTrigger
        data-testid="session-menu"
        // The accessible name starts with the visible text (WCAG 2.5.3 label in name).
        aria-label={
          tokenRequired
            ? `${hasToken ? "" : `${tSession("connect")} · `}${hasToken ? t("shell.session.connected") : t("shell.session.disconnected")} · ${statusLabel}`
            : `${t("shell.session.serverTitle")} · ${statusLabel}`
        }
        className={cn(
          "relative inline-flex h-9 shrink-0 items-center gap-2 rounded-[10px] px-2.5 text-sm font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
          needsToken
            ? "border border-border text-foreground hover:bg-accent"
            : "text-muted-foreground hover:bg-accent hover:text-foreground",
        )}
      >
        {!tokenRequired ? (
          <Server className="size-4" aria-hidden="true" />
        ) : hasToken ? (
          <ShieldCheck className="size-4 text-success" aria-hidden="true" />
        ) : (
          <KeyRound className="size-4" aria-hidden="true" />
        )}
        {needsToken && <span className="hidden sm:inline">{tSession("connect")}</span>}
        {apiProblem && (
          <span className={cn("text-xs", presentation.textClassName)}>{statusLabel}</span>
        )}
        <span
          aria-hidden="true"
          className={cn(
            "absolute top-1.5 right-1.5 size-1.5 rounded-full",
            presentation.indicatorClassName,
          )}
        />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(22rem,calc(100vw-1.5rem))] space-y-4">
        {tokenRequired ? (
          <>
            <div className="space-y-1">
              <h2 className="text-sm font-semibold">{t("shell.session.title")}</h2>
              <p className="text-xs text-muted-foreground">{t("shell.session.description")}</p>
            </div>
            <AdminTokenForm />
          </>
        ) : (
          <div className="space-y-1">
            <h2 className="text-sm font-semibold">{t("shell.session.serverTitle")}</h2>
            <p className="text-xs text-muted-foreground">{t("shell.session.serverDescription")}</p>
          </div>
        )}
        <ApiStatusBadge />
      </PopoverContent>
    </Popover>
  );
}
