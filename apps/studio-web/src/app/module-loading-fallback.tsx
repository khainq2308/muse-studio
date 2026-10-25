import { LoaderCircle } from "lucide-react";
import { useTranslation } from "react-i18next";

export function ModuleLoadingFallback() {
  const { t } = useTranslation();
  return (
    <div
      role="status"
      data-testid="module-loading-fallback"
      className="flex min-h-[35vh] items-center justify-center p-6 text-sm text-muted-foreground"
    >
      <LoaderCircle className="mr-2 size-5 animate-spin" aria-hidden="true" />
      <span>{t("queryState.loading")}</span>
    </div>
  );
}

export default ModuleLoadingFallback;
