import { Link } from "@tanstack/react-router";
import { AlertTriangle, Home, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";

export interface RouteErrorPageProps {
  error: unknown;
  reset?: () => void;
  /** Use 2 when rendered inside the app shell, which already owns the page's h1. */
  headingLevel?: 1 | 2;
}

/**
 * Shared fallback for unexpected route render errors.
 * Replaces the unstyled default TanStack ErrorComponent with a theme-aware,
 * accessible fallback offering recovery actions (retry and home).
 *
 * The exception itself is intentionally not rendered: it can contain internal
 * implementation details, API payloads, or provider/server diagnostics.
 */
export function RouteErrorPage({ reset, headingLevel = 1 }: RouteErrorPageProps) {
  const { t } = useTranslation();
  const Heading = headingLevel === 1 ? "h1" : "h2";

  return (
    <div
      role="alert"
      data-testid="route-error-page"
      className="flex flex-col items-center justify-center gap-4 p-6 my-auto text-center"
    >
      <div
        className="flex size-14 items-center justify-center rounded-2xl border border-destructive/30 bg-destructive/10 text-destructive"
        aria-hidden="true"
      >
        <AlertTriangle className="size-7" />
      </div>
      <div className="max-w-md space-y-1.5">
        <Heading className="text-xl font-semibold tracking-tight">{t("routeError.title")}</Heading>
        <p className="text-sm text-muted-foreground">{t("routeError.description")}</p>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
        {reset && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={reset}
            data-testid="route-error-retry"
          >
            <RefreshCw className="size-3.5" aria-hidden="true" />
            {t("routeError.retry")}
          </Button>
        )}
        <Button asChild size="sm" variant="default">
          <Link to="/" data-testid="route-error-home">
            <Home className="size-3.5" aria-hidden="true" />
            {t("routeError.returnHome")}
          </Link>
        </Button>
      </div>
    </div>
  );
}

export default RouteErrorPage;
