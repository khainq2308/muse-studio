import { Coins, LoaderCircle, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { WorkflowExecutorKind, WorkflowNodeType } from "@/features/workflow-canvas/graph-edit";

const GROUP_ORDER: readonly WorkflowExecutorKind[] = ["real", "gate", "simulated"];

interface NodePaletteProps {
  catalog: WorkflowNodeType[] | undefined;
  isPending: boolean;
  error: string | null;
  disabled: boolean;
  onAdd: (entry: WorkflowNodeType) => void;
  onRetry: () => void;
}

/** Catalog node types grouped by executor kind; adding one puts it in the unsaved draft. */
export function NodePalette({
  catalog,
  isPending,
  error,
  disabled,
  onAdd,
  onRetry,
}: NodePaletteProps) {
  const { t } = useTranslation("workflow-canvas");
  return (
    <section aria-label={t("palette.ariaLabel")} className="space-y-3 glass rounded-3xl p-4">
      <div>
        <h3 className="text-sm font-semibold">{t("palette.title")}</h3>
        <p className="text-xs text-muted-foreground">{t("palette.hint")}</p>
      </div>
      {error ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive"
        >
          <span>{error}</span>
          <Button type="button" size="sm" variant="outline" onClick={onRetry}>
            {t("retry")}
          </Button>
        </div>
      ) : isPending ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
          {t("palette.loading")}
        </p>
      ) : (catalog ?? []).length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("palette.empty")}</p>
      ) : (
        GROUP_ORDER.map((kind) => {
          const entries = (catalog ?? []).filter((entry) => entry.executor === kind);
          if (entries.length === 0) return null;
          return (
            <div key={kind} className="space-y-1.5">
              <p className="text-xs font-medium text-muted-foreground">
                {t(`palette.groups.${kind}`)}
              </p>
              <ul className="flex flex-wrap gap-1.5">
                {entries.map((entry) => (
                  <li key={entry.node_type}>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={disabled}
                      aria-label={t("palette.add", { type: entry.node_type })}
                      onClick={() => onAdd(entry)}
                    >
                      <Plus className="size-3.5" aria-hidden="true" />
                      <span className="font-mono text-xs">{entry.node_type}</span>
                      {entry.spends_quota && (
                        <Coins className="size-3.5 text-warning" aria-hidden="true" />
                      )}
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          );
        })
      )}
    </section>
  );
}
