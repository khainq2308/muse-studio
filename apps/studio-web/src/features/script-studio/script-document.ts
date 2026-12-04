import type { ProjectShot } from "@/entities/shot/api";
import { groupShotsByScene } from "@/entities/shot/order";
import type { ScriptRevision, StoryBibleEntry } from "@/features/script-studio/state";

type DocumentShot = Pick<
  ProjectShot,
  "id" | "scene_id" | "sequence_index" | "location_code" | "subject_codes"
>;

export interface ScriptScene<T extends DocumentShot> {
  sceneId: string;
  /** 1-based position of the scene in the script. */
  number: number;
  /** Display name of the scene's location, or its code when the Story Bible has no entry. */
  location: string;
  shots: T[];
}

/**
 * The applied script read back from its shots: scenes in order, each labelled with the location
 * of its first shot (the backend keeps no scene heading of its own).
 */
export function scriptScenes<T extends DocumentShot>(
  shots: readonly T[],
  entries: readonly StoryBibleEntry[],
): ScriptScene<T>[] {
  const names = new Map(entries.map((entry) => [entry.code_name, entry.display_name]));
  return groupShotsByScene(shots).map((group, index) => {
    const code = group.shots.find((shot) => shot.location_code)?.location_code ?? "";
    return {
      sceneId: group.sceneId,
      number: index + 1,
      location: names.get(code) ?? code,
      shots: group.shots,
    };
  });
}

/** The Story Bible entries a shot uses: its subjects and its location. */
export function shotEntries(
  shot: Pick<DocumentShot, "location_code" | "subject_codes">,
  entries: readonly StoryBibleEntry[],
): StoryBibleEntry[] {
  const codes = new Set([...shot.subject_codes, shot.location_code]);
  return entries.filter((entry) => codes.has(entry.code_name));
}

export interface TextSegment {
  text: string;
  mention: boolean;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Words that may open a character's name but never name them alone: articles, function words
 * and forms of address ("The culprit", "Ông Bảy"). Matched case-insensitively.
 */
const NOT_A_NAME_PART = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "into",
  "over",
  "under",
  "near",
  "this",
  "that",
  "his",
  "her",
  "its",
  "our",
  "their",
  "mr",
  "mrs",
  "miss",
  "sir",
  "lady",
  "lord",
  "old",
  "young",
  "little",
  "ông",
  "anh",
  "chị",
  "bác",
  "chú",
  "thầy",
  "cậu",
  "dì",
  "cô",
  "bà",
  "em",
]);

/**
 * Names a script line may use for an entry. A character is often written by one part of their
 * name ("Kenji" for "Kenji Yamada", "Mori" for "Kogoro Mori"), so each part of three letters or
 * more counts too, if it is capitalised like a name and is not a word such as "The" (a character
 * called "The culprit" must not highlight every "the"). Locations and props match only their
 * full name ("room" alone is not a set).
 */
export function mentionNames(entry: { entry_type: string; display_name: string }): string[] {
  const full = entry.display_name.trim();
  if (!full) return [];
  if (entry.entry_type !== "character") return [full];
  const parts = full
    .split(/\s+/)
    .filter(
      (part) =>
        [...part].length >= 3 &&
        /^\p{Lu}/u.test(part) &&
        !NOT_A_NAME_PART.has(part.normalize("NFC").toLocaleLowerCase()),
    );
  return [full, ...parts];
}

/**
 * Split shot text so the names of the entries it uses can be highlighted. Matching is
 * case-insensitive on whole words (a combining mark continues a word); longer names win where
 * names overlap. Text and names are compared in NFC, so text pasted in decomposed form matches.
 */
export function mentionSegments(rawText: string, names: readonly string[]): TextSegment[] {
  const text = rawText.normalize("NFC");
  const usable = [
    ...new Set(names.map((name) => name.normalize("NFC").trim()).filter(Boolean)),
  ].sort((left, right) => right.length - left.length);
  if (!text || usable.length === 0) return text ? [{ text, mention: false }] : [];
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{M}\\p{N}_])(?:${usable.map(escapeRegExp).join("|")})(?![\\p{L}\\p{M}\\p{N}_])`,
    "giu",
  );
  const segments: TextSegment[] = [];
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (start > cursor) segments.push({ text: text.slice(cursor, start), mention: false });
    segments.push({ text: match[0], mention: true });
    cursor = start + match[0].length;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), mention: false });
  return segments;
}

/** How many shots an entry reaches: a count, every shot (the style lock), or unknown (props). */
export type EntryUsage = { kind: "shots"; count: number } | { kind: "all" } | { kind: "none" };

/**
 * Characters reach the shots listing them as subjects, locations the shots set there, as the
 * prompt compiler looks them up (`subject_codes` and `location_code`). The prompt compiler
 * applies one style entry to every shot (the last by code name), and props are not compiled
 * into prompts, so they reach none.
 */
export function entryUsage(
  entries: readonly StoryBibleEntry[],
  shots: readonly Pick<DocumentShot, "location_code" | "subject_codes">[],
): Map<string, EntryUsage> {
  const styles = entries
    .filter((entry) => entry.entry_type === "style")
    .map((entry) => entry.code_name)
    .sort();
  const activeStyle = styles[styles.length - 1];
  const usage = new Map<string, EntryUsage>();
  for (const entry of entries) {
    if (entry.entry_type === "style") {
      usage.set(
        entry.code_name,
        entry.code_name === activeStyle && shots.length > 0 ? { kind: "all" } : { kind: "none" },
      );
    } else if (entry.entry_type === "character") {
      const count = shots.filter((shot) => shot.subject_codes.includes(entry.code_name)).length;
      usage.set(entry.code_name, { kind: "shots", count });
    } else if (entry.entry_type === "location") {
      const count = shots.filter((shot) => shot.location_code === entry.code_name).length;
      usage.set(entry.code_name, { kind: "shots", count });
    } else {
      usage.set(entry.code_name, { kind: "none" });
    }
  }
  return usage;
}

/**
 * Whether any revision was ever applied, and the newest draft saved after every applied one.
 * The backend marks a revision approved when it is applied but never clears the mark on older
 * ones and records no "current" revision, so which revision the shots come from is unknown:
 * applying v1 after v2 leaves both approved.
 */
export function revisionStatus(revisions: readonly ScriptRevision[]): {
  anyApplied: boolean;
  pendingDraft: ScriptRevision | undefined;
} {
  const newestApplied = Math.max(
    -Infinity,
    ...revisions.filter((revision) => revision.is_approved).map((r) => r.version_number),
  );
  const pendingDraft = [...revisions]
    .sort((a, b) => b.version_number - a.version_number)
    .find((revision) => !revision.is_approved && revision.version_number > newestApplied);
  return { anyApplied: Number.isFinite(newestApplied), pendingDraft };
}
