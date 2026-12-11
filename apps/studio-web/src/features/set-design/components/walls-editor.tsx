import { Compass, LoaderCircle, Save } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { isCorner, type Facing } from "@/features/set-design/set-utils";
import { cn } from "@/lib/utils";

/** The sides in a 3×3 grid as they sit around the room (north at the top). */
const GRID: ReadonlyArray<Facing | null> = [
  "north_west",
  "north",
  "north_east",
  "west",
  null,
  "east",
  "south_west",
  "south",
  "south_east",
];

interface WallsEditorProps {
  draft: Record<Facing, string>;
  onChange: (side: Facing, text: string) => void;
  dirty: boolean;
  saving: boolean;
  error: string | null;
  /** Views already drawn lose their approval when the layout changes. */
  approvedViews: number;
  onSave: () => void;
  onReset: () => void;
}

/**
 * The layout wall by wall in compass terms. Words like "screen-left" or "behind the camera" are
 * true for one camera only; written per wall, every camera's sentence is derived from them.
 */
export function WallsEditor({
  draft,
  onChange,
  dirty,
  saving,
  error,
  approvedViews,
  onSave,
  onReset,
}: WallsEditorProps) {
  const { t } = useTranslation("set-design");
  return (
    <form
      className="flex flex-col lg:h-full"
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
    >
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        <p className="text-xs text-muted-foreground">{t("walls.intro")}</p>
        <div className="grid grid-cols-3 gap-2">
          {GRID.map((side) =>
            side === null ? (
              <div
                key="centre"
                aria-hidden="true"
                className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border text-muted-foreground"
              >
                <Compass className="size-5" />
                <span className="mt-1 font-mono text-xs">{t("compass.short.north")} ↑</span>
              </div>
            ) : (
              <label key={side} className="flex flex-col gap-1" data-testid={`wall-${side}`}>
                <span
                  className={cn(
                    "text-xs font-medium",
                    isCorner(side) ? "text-muted-foreground" : "text-foreground",
                  )}
                >
                  {t(isCorner(side) ? "walls.corner" : "walls.wall", {
                    side: t(`compass.long.${side}`),
                  })}
                </span>
                <textarea
                  value={draft[side]}
                  maxLength={600}
                  rows={isCorner(side) ? 2 : 4}
                  disabled={saving}
                  placeholder={t(isCorner(side) ? "walls.cornerPlaceholder" : "walls.placeholder")}
                  onChange={(event) => onChange(side, event.target.value)}
                  className="w-full resize-y rounded-lg border border-input bg-background px-2 py-1.5 text-xs focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                />
              </label>
            ),
          )}
        </div>
        {dirty && approvedViews > 0 && (
          <p className="rounded-md border border-warning/30 bg-warning/10 p-2 text-xs text-warning">
            {t("walls.unapproveWarning", { count: approvedViews })}
          </p>
        )}
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center justify-end gap-2 border-t border-border p-3">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={!dirty || saving}
          onClick={onReset}
        >
          {t("walls.reset")}
        </Button>
        <Button type="submit" size="sm" disabled={!dirty || saving} data-testid="save-walls">
          {saving ? (
            <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <Save className="size-3.5" aria-hidden="true" />
          )}
          {t("walls.save")}
        </Button>
      </div>
    </form>
  );
}
