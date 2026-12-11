import { Images } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  isReferenceImageJobFinished,
  type ReferenceImageJob,
} from "@/entities/reference-image/state";
import type { StoryBibleEntity } from "@/entities/story-bible/api";

type SlotClass = NonNullable<
  ReferenceImageJob["reference_selection"]
>["slots"][number]["slot_class"];

/**
 * The images the latest first frame was drawn with, numbered as its prompt names them ("Image 2 is
 * …"), each with its role. Shows what was really sent, so a wrong set or a missing identity image
 * is visible next to the frame it produced.
 */
export function ShotReferenceRoles({
  job,
  firstFrameAssetId,
  entities,
}: {
  job: ReferenceImageJob | undefined;
  /** The shot's current first frame: the list is shown only for the job that drew it. */
  firstFrameAssetId: string | null;
  entities?: ReadonlyMap<string, StoryBibleEntity>;
}) {
  const { t } = useTranslation("shot-board");
  const slots = job?.reference_selection?.slots ?? [];
  // A failed job, or one whose image is not the frame on screen (attached by hand, chained, or
  // replaced since), would describe another picture. A render under way says so.
  const drewCurrent =
    job?.state === "succeeded" &&
    Boolean(firstFrameAssetId) &&
    job.result_asset_id === firstFrameAssetId;
  const rendering = Boolean(job) && !isReferenceImageJobFinished(job);
  if (slots.length === 0 || (!drewCurrent && !rendering)) return null;

  const role = (slotClass: SlotClass, character: string | null | undefined, reason: string) => {
    const name = character ? (entities?.get(character)?.display_name ?? character) : "";
    if (slotClass === "character") return t("referenceRoles.character", { name });
    if (slotClass === "operator_shot") {
      // The operator's own image: its tag is in the reason, "operator image (layout)".
      const tag = /\(([^)]+)\)/.exec(reason)?.[1] ?? "";
      if (tag === "layout") return t("referenceRoles.layout");
      if (tag.startsWith("character:")) {
        const code = tag.slice("character:".length);
        return t("referenceRoles.character", { name: entities?.get(code)?.display_name ?? code });
      }
      if (tag.startsWith("prop:")) return t("referenceRoles.prop");
      return t("referenceRoles.pose");
    }
    return t(`referenceRoles.${slotClass}`);
  };

  return (
    <section
      data-testid="shot-reference-roles"
      aria-label={t("referenceRoles.title")}
      className="mt-3 space-y-1.5 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-strong)] p-3"
    >
      <h4 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Images className="size-3.5" aria-hidden="true" />
        {drewCurrent ? t("referenceRoles.title") : t("referenceRoles.titleRendering")}
      </h4>
      <ol className="space-y-1 text-xs">
        {slots.map((slot, index) => (
          <li key={`${slot.asset_id}-${index}`} className="flex gap-2">
            <span className="shrink-0 font-mono text-muted-foreground">
              {t("referenceRoles.number", { n: index + 1 })}
            </span>
            <span className="min-w-0 text-foreground">
              {role(slot.slot_class, slot.character, slot.reason)}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}
