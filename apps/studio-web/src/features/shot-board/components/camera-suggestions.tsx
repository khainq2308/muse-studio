import { ArrowRight, Check, ChevronDown, LoaderCircle, Sparkles, Video, X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  useApplyCameraSuggestions,
  useSetCameraSuggestions,
  type SetCameraSuggestion,
} from "@/features/shot-board/api";
import { shotLabel, type ProjectShot } from "@/features/shot-board/state";
import i18n from "@/lib/i18n";

const SHOWN_WHEN_FOLDED = 3;

/** A set element name from the server (`desk`, `fireplace`), in the reader's language. */
function elementName(element: string): string {
  const key = `shot-board:suggestions.elements.${element}`;
  return i18n.exists(key) ? i18n.t(key as never) : element;
}

function names(elements: readonly string[]): string {
  return elements.map(elementName).join(", ");
}

/**
 * Cameras suggested for shots of the storyboard, each with why (what the new camera sees, what
 * stands behind the current one) and an Apply button; Apply all takes every listed shot from its
 * suggested camera. Applying is a shot edit (no generation), so it asks no confirmation. Renders
 * nothing while there is nothing to suggest or after the operator put the list aside.
 */
export function CameraSuggestions({
  projectId,
  shots,
}: {
  projectId: string;
  shots: readonly ProjectShot[];
}) {
  const { t } = useTranslation("shot-board");
  const query = useSetCameraSuggestions(projectId);
  const apply = useApplyCameraSuggestions(projectId);
  const [hidden, setHidden] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const shotsById = new Map(shots.map((shot) => [shot.id, shot]));
  // A suggestion for a shot the list no longer holds (deleted meanwhile) is left out.
  const suggestions = (query.data ?? []).filter((item) => shotsById.has(item.shot_id));
  if (hidden || suggestions.length === 0) return null;

  const shown = expanded ? suggestions : suggestions.slice(0, SHOWN_WHEN_FOLDED);
  const applying = apply.isPending ? apply.variables : undefined;

  return (
    <section
      aria-labelledby="camera-suggestions-heading"
      data-testid="camera-suggestions"
      className="rounded-2xl border border-border bg-card p-4"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Sparkles className="size-4 text-rec" aria-hidden="true" />
        <h2 id="camera-suggestions-heading" className="text-sm font-semibold">
          {t("suggestions.title", { count: suggestions.length })}
        </h2>
        <p className="text-sm text-muted-foreground">{t("suggestions.intro")}</p>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="ml-auto size-8"
          aria-label={t("suggestions.hide")}
          onClick={() => setHidden(true)}
        >
          <X aria-hidden="true" />
        </Button>
      </div>

      <ul className="mt-3 grid gap-2">
        {shown.map((item) => (
          <SuggestionRow
            key={item.shot_id}
            item={item}
            shot={shotsById.get(item.shot_id)!}
            busy={applying?.some((s) => s.shot_id === item.shot_id) ?? false}
            disabled={apply.isPending}
            onApply={() => apply.mutate([item])}
          />
        ))}
      </ul>

      {apply.isError && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {t("suggestions.failed", {
            message: apply.error instanceof Error ? apply.error.message : "",
          })}
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {suggestions.length > SHOWN_WHEN_FOLDED && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
          >
            <ChevronDown
              className={expanded ? "rotate-180 transition-transform" : "transition-transform"}
              aria-hidden="true"
            />
            {expanded
              ? t("suggestions.fold")
              : t("suggestions.more", { count: suggestions.length - SHOWN_WHEN_FOLDED })}
          </Button>
        )}
        <span className="ml-auto text-xs text-muted-foreground">{t("suggestions.free")}</span>
        <Button
          type="button"
          size="sm"
          disabled={apply.isPending}
          onClick={() => apply.mutate(suggestions)}
        >
          {apply.isPending && (applying?.length ?? 0) > 1 ? (
            <LoaderCircle className="animate-spin" aria-hidden="true" />
          ) : (
            <Check aria-hidden="true" />
          )}
          {t("suggestions.applyAll", { count: suggestions.length })}
        </Button>
      </div>
    </section>
  );
}

function SuggestionRow({
  item,
  shot,
  busy,
  disabled,
  onApply,
}: {
  item: SetCameraSuggestion;
  shot: ProjectShot;
  busy: boolean;
  disabled: boolean;
  onApply: () => void;
}) {
  const { t } = useTranslation("shot-board");
  const why =
    item.current_camera_label && item.current_behind.length > 0
      ? t("suggestions.whyBehind", {
          elements: names(item.current_behind),
          current: item.current_camera_label,
          camera: item.camera_label,
        })
      : t("suggestions.whySeen", { elements: names(item.seen), camera: item.camera_label });

  return (
    <li
      data-testid={`camera-suggestion-${item.shot_id}`}
      className="flex flex-wrap items-center gap-3 rounded-xl bg-secondary px-3 py-2.5"
    >
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-medium">{shotLabel(shot)}</span>
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            {item.current_camera_label ? (
              <span className="font-mono line-through">{item.current_camera_label}</span>
            ) : (
              <span>{t("storyboard.noCamera")}</span>
            )}
            <ArrowRight className="size-3.5" aria-hidden="true" />
          </span>
          <span className="inline-flex h-6 items-center gap-1 rounded-md bg-accent px-2 font-mono text-xs font-semibold">
            <Video className="size-3.5" aria-hidden="true" />
            {item.camera_label}
          </span>
          {!item.view_approved && (
            <span className="text-xs text-warning">{t("suggestions.viewNotApproved")}</span>
          )}
        </p>
        <p className="mt-0.5 text-sm text-muted-foreground">{why}</p>
      </div>
      <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={onApply}>
        {busy && <LoaderCircle className="animate-spin" aria-hidden="true" />}
        {t("suggestions.apply")}
        <span className="sr-only"> {shotLabel(shot)}</span>
      </Button>
    </li>
  );
}
