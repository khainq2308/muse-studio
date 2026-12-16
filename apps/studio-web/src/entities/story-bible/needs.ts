import type { components } from "@/lib/api/schema";

type StoryBibleEntity = components["schemas"]["StoryBibleEntryOut"];
type ProjectShot = Pick<
  components["schemas"]["ProjectShotOut"],
  "subject_codes" | "location_code" | "prop_codes" | "selected_take_id"
>;

export type AssetNeedKind = "character" | "location" | "prop";

/** One asset the script's shots name: whether the Story Bible has it, with a reference image. */
export interface AssetNeed {
  code: string;
  kind: AssetNeedKind;
  /** The Story Bible entry with this code, if any. */
  entry?: StoryBibleEntity;
  /** Has an entry and at least one reference image, so generation can keep it consistent. */
  ready: boolean;
  /** How many shots name it. */
  shotCount: number;
}

const KIND_ORDER: Record<AssetNeedKind, number> = { character: 0, location: 1, prop: 2 };

function kindOf(entry: StoryBibleEntity | undefined, named: AssetNeedKind): AssetNeedKind {
  const type = entry?.entry_type;
  return type === "character" || type === "location" || type === "prop" ? type : named;
}

/**
 * The characters, locations and props the shots name, each with its Story Bible entry and
 * whether it is ready (an entry with a reference image). Missing ones first, then by kind and
 * by how many shots use them.
 */
export function scriptAssetNeeds(
  shots: readonly ProjectShot[],
  entries: readonly StoryBibleEntity[],
): AssetNeed[] {
  const byCode = new Map(entries.map((entry) => [entry.code_name, entry]));
  const needs = new Map<string, AssetNeed>();
  const add = (raw: string | null | undefined, named: AssetNeedKind) => {
    // The project bar runs this on every page: a malformed field must not take the shell down.
    const code = typeof raw === "string" ? raw.trim() : "";
    if (!code) return;
    const existing = needs.get(code);
    if (existing) {
      existing.shotCount += 1;
      return;
    }
    const entry = byCode.get(code);
    needs.set(code, {
      code,
      kind: kindOf(entry, named),
      entry,
      ready: Boolean(entry && (entry.reference_asset_ids?.length ?? 0) > 0),
      shotCount: 1,
    });
  };
  for (const shot of shots) {
    // A code named twice in one shot counts the shot once.
    for (const code of new Set(shot.subject_codes ?? [])) add(code, "character");
    add(shot.location_code, "location");
    for (const code of new Set(shot.prop_codes ?? [])) add(code, "prop");
  }
  return [...needs.values()].sort(
    (a, b) =>
      Number(a.ready) - Number(b.ready) ||
      KIND_ORDER[a.kind] - KIND_ORDER[b.kind] ||
      b.shotCount - a.shotCount ||
      a.code.localeCompare(b.code),
  );
}

/** Progress of the production stages, for the project bar. */
export interface StageProgress {
  /** The script has been applied (the project has shots). */
  scriptReady: boolean;
  assets: { ready: number; total: number };
  shots: { picked: number; total: number };
}

export function stageProgress(
  shots: readonly ProjectShot[],
  entries: readonly StoryBibleEntity[],
): StageProgress {
  const needs = scriptAssetNeeds(shots, entries);
  return {
    scriptReady: shots.length > 0,
    assets: { ready: needs.filter((need) => need.ready).length, total: needs.length },
    shots: {
      picked: shots.filter((shot) => Boolean(shot.selected_take_id)).length,
      total: shots.length,
    },
  };
}
