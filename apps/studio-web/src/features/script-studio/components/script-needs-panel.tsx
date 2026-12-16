import { AlertTriangle, Box, Check, ImagePlus, Map as MapIcon, Plus, Users } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import type { AssetNeed, AssetNeedKind } from "@/entities/story-bible/needs";
import type { StoryBibleEntry } from "@/features/script-studio/state";

const KIND_ICONS: Record<AssetNeedKind, typeof Users> = {
  character: Users,
  location: MapIcon,
  prop: Box,
};

const SHOWN_WHEN_FOLDED = 5;

/**
 * What the script needs from the Story Bible: every character, location and prop its shots name,
 * how many are ready (an entry with a reference image), and the missing ones with the action that
 * fixes each (add a reference image to the entry, or create the entry).
 */
export function ScriptNeedsPanel({
  needs,
  disabled,
  onAddReference,
  onNew,
}: {
  needs: readonly AssetNeed[];
  /** The Story Bible editor is busy (saving or uploading). */
  disabled: boolean;
  onAddReference: (entry: StoryBibleEntry) => void;
  onNew: () => void;
}) {
  const { t } = useTranslation("script-studio");
  const [expanded, setExpanded] = useState(false);
  if (needs.length === 0) return null;

  const missing = needs.filter((need) => !need.ready);
  const ready = needs.length - missing.length;
  const shown = expanded ? missing : missing.slice(0, SHOWN_WHEN_FOLDED);

  return (
    <section
      aria-labelledby="script-needs-heading"
      data-testid="script-needs"
      className="rounded-2xl border border-border bg-card p-4"
    >
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="script-needs-heading" className="text-base font-semibold">
          {t("needs.title")}
        </h2>
        <span
          className={`text-sm tabular-nums ${missing.length === 0 ? "text-success" : "text-muted-foreground"}`}
        >
          {t("needs.ready", { ready, total: needs.length })}
        </span>
      </div>
      {missing.length === 0 ? (
        <p className="mt-2 flex items-center gap-2 text-sm text-success">
          <Check className="size-4" aria-hidden="true" />
          {t("needs.allReady")}
        </p>
      ) : (
        <>
          <p className="mt-1 text-sm text-muted-foreground">{t("needs.intro")}</p>
          <ul className="mt-3 grid gap-1.5">
            {shown.map((need) => {
              const Icon = KIND_ICONS[need.kind];
              const name = need.entry?.display_name || need.code;
              return (
                <li
                  key={need.code}
                  data-testid={`script-need-${need.code}`}
                  className="flex items-center gap-3 rounded-xl bg-secondary px-3 py-2"
                >
                  <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{name}</span>
                    <span className="flex items-center gap-1 text-xs text-warning">
                      <AlertTriangle className="size-3" aria-hidden="true" />
                      {need.entry ? t("needs.noReference") : t("needs.noEntry")}
                      <span className="text-muted-foreground">
                        · {t("needs.shots", { count: need.shotCount })}
                      </span>
                    </span>
                  </span>
                  {need.entry ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={disabled}
                      onClick={() => need.entry && onAddReference(need.entry)}
                    >
                      <ImagePlus aria-hidden="true" />
                      {t("needs.addReference")}
                      <span className="sr-only"> {name}</span>
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={disabled}
                      onClick={onNew}
                    >
                      <Plus aria-hidden="true" />
                      {t("needs.create")}
                      <span className="sr-only"> {name}</span>
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
          {missing.length > SHOWN_WHEN_FOLDED && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="mt-2"
              aria-expanded={expanded}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded
                ? t("needs.fold")
                : t("needs.more", { count: missing.length - SHOWN_WHEN_FOLDED })}
            </Button>
          )}
        </>
      )}
    </section>
  );
}
