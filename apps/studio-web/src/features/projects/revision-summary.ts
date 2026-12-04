import type { TFunction } from "i18next";
import type { ProjectRevision } from "@/features/projects/api";

/** Project settings a creation snapshot records, in display order. */
const SNAPSHOT_FIELDS = [
  "name",
  "aspect_ratio",
  "fps",
  "style_preset",
  "language",
  "output_profile",
] as const;

export interface RevisionSummary {
  title: string;
  /** A sentence about what the revision did, when the snapshot says more than the title. */
  detail: string | null;
  fields: { key: string; label: string; value: string }[];
}

/**
 * A project revision in words. The backend writes two kinds (project creation and duplication)
 * with an English commit message and the raw request as the snapshot; both are read here instead
 * of printing `duplicated_from` / `include_content` keys. Any other revision keeps its message
 * and shows no snapshot fields.
 */
export function revisionSummary(
  revision: Pick<ProjectRevision, "commit_message" | "snapshot_json">,
  projectNames: ReadonlyMap<string, string>,
  t: TFunction<"projects">,
): RevisionSummary {
  const snapshot = (revision.snapshot_json ?? {}) as Record<string, unknown>;
  if (typeof snapshot.duplicated_from === "string") {
    const source = snapshot.duplicated_from;
    const detail =
      snapshot.story_bible_only === true
        ? t("settings.revisions.copyBible")
        : snapshot.include_content === true
          ? t("settings.revisions.copyAll")
          : t("settings.revisions.copySettings");
    return {
      title: t("settings.revisions.duplicatedTitle", { name: projectNames.get(source) ?? source }),
      detail,
      fields: [],
    };
  }
  if (revision.commit_message === "Initial project snapshot") {
    const fields = SNAPSHOT_FIELDS.flatMap((key) => {
      const value = snapshot[key];
      if (value === undefined || value === null || value === "") return [];
      return [{ key, label: t(`settings.revisions.fields.${key}`), value: String(value) }];
    });
    return { title: t("settings.revisions.initialTitle"), detail: null, fields };
  }
  return { title: revision.commit_message, detail: null, fields: [] };
}
