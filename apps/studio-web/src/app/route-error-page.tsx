import { Link } from "@tanstack/react-router";
import { AlertTriangle, Home, RefreshCw, RotateCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { isChunkLoadError } from "@/lib/lazy-with-retry";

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
export function RouteErrorPage({ error, reset, headingLevel = 1 }: RouteErrorPageProps) {
  const { t } = useTranslation();
  // React.lazy caches a rejected import, so "Try again" would throw the same error: a failed
  // chunk (usually a new deploy) needs a full page reload instead.
  const chunkFailed = isChunkLoadError(error);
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
        <p className="text-sm text-muted-foreground">
          {chunkFailed ? t("routeError.chunkDescription") : t("routeError.description")}
        </p>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
        {chunkFailed && (
          <Button
            type="button"
            size="sm"
            onClick={() => window.location.reload()}
            data-testid="route-error-reload"
          >
            <RotateCw className="size-3.5" aria-hidden="true" />
            {t("routeError.reload")}
          </Button>
        )}
        {reset && !chunkFailed && (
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
        <Button asChild size="sm" variant={chunkFailed ? "outline" : "default"}>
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
