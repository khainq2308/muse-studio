import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { WORKSPACE_DESTINATIONS } from "@/app/shell/module-labels";

const LINK_CLASS =
  "inline-flex h-9 shrink-0 items-center rounded-[10px] px-3.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";
const ACTIVE_CLASS =
  "bg-primary font-semibold text-primary-foreground shadow-sm hover:bg-primary hover:text-primary-foreground";

/** Workspace destinations shown in the top island outside a project. */
export function WorkspaceNav() {
  const { t } = useTranslation();
  return (
    <nav
      aria-label={t("nav.workspace")}
      className="flex min-w-0 items-center overflow-x-auto [scrollbar-width:none]"
    >
      <ul className="flex items-center gap-0.5 rounded-xl border border-border bg-secondary/60 p-1">
        {WORKSPACE_DESTINATIONS.map(({ to, translationKey }) => (
          <li key={to}>
            <Link
              to={to}
              activeOptions={{ exact: true, includeSearch: false }}
              className={LINK_CLASS}
              activeProps={{ className: ACTIVE_CLASS }}
            >
              {t(translationKey)}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
