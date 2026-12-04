import type { StoryBibleEntity } from "@/entities/story-bible/api";
import {
  hasCommandModifier,
  isEditableTarget,
  isImeComposing,
  isInsideOverlay,
  isMediaTarget,
} from "@/lib/keyboard";
import type {
  CharacterDnaOut,
  DnaChangeIn,
  DnaFacePanel,
  DnaProfileV2,
  DnaReference,
  DnaRule,
  DnaSignatureProp,
} from "@/features/character-dna/api";

/** Reference images and sheets are full-size stills: same cap as the other reference previews. */
export const DNA_IMAGE_MAX_BYTES = 20 * 1024 * 1024;

export const FACE_PANELS: readonly DnaFacePanel[] = [
  "front",
  "left_three_quarter",
  "right_three_quarter",
  "left_profile",
  "right_profile",
] as const;

export const CRITICAL_RULE_PATHS = [
  "face.signature",
  "face.eyes.color",
  "hair.color",
  "hair.style",
  "physical.head_to_body",
] as const;

export const REQUIRED_READINESS_PATHS = [
  "identity.canonical_name",
  "identity.story_age",
  "identity.visual_age",
  "identity.role",
  "physical.head_to_body",
  "physical.body_type",
  "face.signature",
  "face.eyes.shape",
  "face.eyes.color",
  "hair.color",
  "hair.style",
  "hair.views.front",
  "hair.views.back",
] as const;

/**
 * The version-2 profile of a character: from the typed `/dna` response when it was loaded, else
 * from the Story Bible entry's `mutable_attributes.dna`, where the backend stores the same
 * `CharacterDnaV2` document (only read for the cast list, which does not load every `/dna`).
 */
export function extractDnaProfile(
  character: StoryBibleEntity,
  dnaOut?: CharacterDnaOut,
): DnaProfileV2 | undefined {
  if (dnaOut?.schema_version === 2 && dnaOut.profile) {
    return dnaOut.profile;
  }
  const rawDna = character.mutable_attributes?.dna;
  if (
    rawDna &&
    typeof rawDna === "object" &&
    !Array.isArray(rawDna) &&
    (rawDna as Record<string, unknown>).schema_version === 2
  ) {
    return rawDna as unknown as DnaProfileV2;
  }
  return undefined;
}

export function isCharacterDnaV2(character: StoryBibleEntity, dnaOut?: CharacterDnaOut): boolean {
  return Boolean(extractDnaProfile(character, dnaOut));
}

export interface CharacterReadinessSummary {
  isV2: boolean;
  fieldsReady: boolean;
  refsReady: boolean;
  rulesReady: boolean;
  isFullyReady: boolean;
  approvedFieldsCount: number;
  proposedFieldsCount: number;
  conflictFieldsCount: number;
  approvedRefsCount: number;
  candidateRefsCount: number;
  approvedRulesCount: number;
  proposedRulesCount: number;
  unmetItems: string[];
}

/** Compute the 4-pillar production readiness summary from real profile data and server readiness items. */
export function computeCharacterReadiness(
  character: StoryBibleEntity,
  dnaOut?: CharacterDnaOut,
): CharacterReadinessSummary {
  const profile = extractDnaProfile(character, dnaOut);
  if (!profile) {
    return {
      isV2: false,
      fieldsReady: false,
      refsReady: false,
      rulesReady: false,
      isFullyReady: false,
      approvedFieldsCount: 0,
      proposedFieldsCount: 0,
      conflictFieldsCount: 0,
      approvedRefsCount: 0,
      candidateRefsCount: 0,
      approvedRulesCount: 0,
      proposedRulesCount: 0,
      unmetItems: ["schema_version_1"],
    };
  }

  const provenance = profile.provenance ?? {};
  const provEntries = Object.entries(provenance);
  const approvedFieldsCount = provEntries.filter(([, r]) => r.status === "approved").length;
  const proposedFieldsCount = provEntries.filter(([, r]) => r.status === "proposed").length;
  const conflictFieldsCount = provEntries.filter(([, r]) => r.status === "conflict").length;

  const approvedPathSet = new Set(
    provEntries.filter(([, r]) => r.status === "approved").map(([p]) => p),
  );

  const activeOutfitId = profile.active_outfit_id || profile.outfits?.[0]?.id || "episode";
  const hasApprovedRequiredPaths = REQUIRED_READINESS_PATHS.every((p) => approvedPathSet.has(p));
  const hasApprovedHeightRelation = Array.from(approvedPathSet).some((p) =>
    p.startsWith("physical.height_relations."),
  );
  const hasApprovedActiveOutfit = Array.from(approvedPathSet).some((p) =>
    p.startsWith(`outfits.${activeOutfitId}.`),
  );

  const fieldsReady =
    hasApprovedRequiredPaths &&
    hasApprovedHeightRelation &&
    hasApprovedActiveOutfit &&
    conflictFieldsCount === 0;

  const references = profile.references ?? [];
  const approvedRefs = references.filter((r) => r.status === "approved");
  const candidateRefs = references.filter(
    (r) => r.status === "candidate" || r.status === "needs_revalidation",
  );
  const hasApprovedCanonical = approvedRefs.some((r) => r.kind === "canonical");
  const hasApprovedFaceSheet = approvedRefs.some((r) => r.kind === "face_sheet");
  const hasApprovedTurnaround = approvedRefs.some(
    (r) => r.kind === "turnaround" && r.outfit_id === activeOutfitId,
  );
  const hasRevalidationNeeded = references.some((r) => r.status === "needs_revalidation");

  const refsReady =
    hasApprovedCanonical && hasApprovedFaceSheet && hasApprovedTurnaround && !hasRevalidationNeeded;

  const rules = profile.rules ?? [];
  const approvedRules = rules.filter((r) => r.status === "approved");
  const proposedRules = rules.filter((r) => r.status === "proposed");
  const citedByApprovedRules = new Set(approvedRules.flatMap((r) => r.source_paths ?? []));
  const criticalRulesCovered = CRITICAL_RULE_PATHS.every((p) => citedByApprovedRules.has(p));
  const rulesReady = criticalRulesCovered && approvedRules.length > 0 && proposedRules.length === 0;

  const serverUnmet = dnaOut?.readiness ?? null;
  const unmetItems: string[] =
    serverUnmet !== null
      ? serverUnmet
      : [
          ...(!fieldsReady ? ["approved core DNA fields"] : []),
          ...(!refsReady ? ["approved canonical, face sheet and turnaround references"] : []),
          ...(!rulesReady ? ["approved continuity rules for critical paths"] : []),
        ];

  const isFullyReady =
    serverUnmet !== null ? serverUnmet.length === 0 : fieldsReady && refsReady && rulesReady;

  return {
    isV2: true,
    fieldsReady,
    refsReady,
    rulesReady,
    isFullyReady,
    approvedFieldsCount,
    proposedFieldsCount,
    conflictFieldsCount,
    approvedRefsCount: approvedRefs.length,
    candidateRefsCount: candidateRefs.length,
    approvedRulesCount: approvedRules.length,
    proposedRulesCount: proposedRules.length,
    unmetItems,
  };
}

export interface LineupScaledCharacter {
  character: StoryBibleEntity;
  profile: DnaProfileV2;
  readiness: CharacterReadinessSummary;
  headToBody: number | null;
  heightCm: number | null;
  /** Height as a percentage of the tallest character's `height_cm` (real data only). */
  heightPercent: number;
  heightRelations: Array<{
    targetCodeName: string;
    targetDisplayName: string;
    anchor: string;
    ratio: number | null;
  }>;
  primaryAssetId: string | null;
}

export interface LineupUnscaledCharacter {
  character: StoryBibleEntity;
  profile?: DnaProfileV2;
  readiness: CharacterReadinessSummary;
  primaryAssetId: string | null;
}

export interface LineupScaleResult {
  scaled: LineupScaledCharacter[];
  unscaled: LineupUnscaledCharacter[];
  maxHeightCm: number | null;
}

/**
 * Compute comparative scale for the Lineup Board.
 * Truthfulness invariant: columns share one unit, centimetres. A head-to-body ratio says how many
 * heads tall a figure is, not how tall it is next to another character, so a character without a
 * numeric `physical.height_cm` is placed in `unscaled` (its ratio is still shown as a label) —
 * never guess or fabricate a height.
 */
export function computeLineupScale(
  characters: StoryBibleEntity[],
  dnaByCode?: Map<string, CharacterDnaOut>,
): LineupScaleResult {
  const nameByCode = new Map(characters.map((c) => [c.code_name, c.display_name]));

  const rawItems = characters.map((character) => {
    const dnaOut = dnaByCode?.get(character.code_name);
    const profile = extractDnaProfile(character, dnaOut);
    const readiness = computeCharacterReadiness(character, dnaOut);

    const rawHtb = profile?.physical?.head_to_body;
    const headToBody =
      typeof rawHtb === "number" && Number.isFinite(rawHtb) && rawHtb >= 2 && rawHtb <= 9
        ? rawHtb
        : null;

    const rawCm = profile?.physical?.height_cm;
    const heightCm =
      typeof rawCm === "number" && Number.isFinite(rawCm) && rawCm > 30 && rawCm <= 300
        ? rawCm
        : null;

    const approvedCanonical = profile?.references?.find(
      (r) => r.kind === "canonical" && r.status === "approved",
    );
    const firstApproved = profile?.references?.find((r) => r.status === "approved");
    const primaryAssetId =
      approvedCanonical?.asset_id ??
      firstApproved?.asset_id ??
      character.reference_asset_ids?.[0] ??
      null;

    return {
      character,
      profile,
      readiness,
      headToBody,
      heightCm,
      primaryAssetId,
    };
  });

  const withMetrics = rawItems.filter(
    (item): item is typeof item & { profile: DnaProfileV2; heightCm: number } =>
      Boolean(item.profile) && item.heightCm !== null,
  );
  const unscaled: LineupUnscaledCharacter[] = rawItems
    .filter((item) => !item.profile || item.heightCm === null)
    .map((item) => ({
      character: item.character,
      profile: item.profile,
      readiness: item.readiness,
      primaryAssetId: item.primaryAssetId,
    }));

  const maxHeightCm = withMetrics.length
    ? Math.max(...withMetrics.map((item) => item.heightCm))
    : null;

  const scaled: LineupScaledCharacter[] = withMetrics.map((item) => {
    const ratio = maxHeightCm ? item.heightCm / maxHeightCm : 1;
    // Real proportion; only a sliver is kept visible for a very short figure.
    const heightPercent = Math.max(1, Math.min(100, Math.round(ratio * 100)));

    const heightRelations = (item.profile.physical?.height_relations ?? []).map((rel) => ({
      targetCodeName: rel.relative_to,
      targetDisplayName: nameByCode.get(rel.relative_to) ?? rel.relative_to,
      anchor: rel.anchor ?? "",
      ratio: rel.ratio ?? null,
    }));

    return {
      character: item.character,
      profile: item.profile,
      readiness: item.readiness,
      headToBody: item.headToBody,
      heightCm: item.heightCm,
      heightPercent,
      heightRelations,
      primaryAssetId: item.primaryAssetId,
    };
  });

  return {
    scaled,
    unscaled,
    maxHeightCm,
  };
}

/**
 * Map each of the 5 anatomical face panels strictly to references whose `panels` array
 * explicitly includes that panel. Never falls back to array indices `references[0..3]`.
 */
export function resolvePanelReferences(
  references: DnaReference[] | undefined,
): Record<DnaFacePanel, DnaReference | undefined> {
  const refs = references ?? [];
  const result: Record<DnaFacePanel, DnaReference | undefined> = {
    front: undefined,
    left_three_quarter: undefined,
    right_three_quarter: undefined,
    left_profile: undefined,
    right_profile: undefined,
  };

  for (const panel of FACE_PANELS) {
    // Prefer approved reference covering this panel, otherwise candidate/needs_revalidation
    const approved = refs.find(
      (r) => r.status === "approved" && Array.isArray(r.panels) && r.panels.includes(panel),
    );
    const candidate = refs.find(
      (r) => r.status !== "rejected" && Array.isArray(r.panels) && r.panels.includes(panel),
    );
    result[panel] = approved ?? candidate;
  }

  return result;
}

/**
 * Return all continuity rules that cite or inspect the given field path (`source_paths` or `expected.path`).
 */
export function getRulesForPath(rules: DnaRule[] | undefined, path: string): DnaRule[] {
  if (!rules || !path) return [];
  return rules.filter((rule) => {
    if (Array.isArray(rule.source_paths) && rule.source_paths.includes(path)) {
      return true;
    }
    return "path" in rule.expected && rule.expected.path === path;
  });
}

const KNOWN_COLOR_VOCABULARY: Record<string, string> = {
  black: "#18181b",
  "jet black": "#09090b",
  "near black": "#1c1917",
  "almost black": "#27272a",
  "dark brown": "#3f271d",
  brown: "#6b4423",
  "light brown": "#9a6b43",
  "reddish-brown": "#7c3a2d",
  "light reddish-brown": "#9e4f3e",
  auburn: "#7b3124",
  blonde: "#eab308",
  yellow: "#facc15",
  gold: "#d97706",
  blue: "#2563eb",
  "dark blue": "#1e3a8a",
  "navy blue": "#172554",
  navy: "#172554",
  "light blue": "#60a5fa",
  "sky blue": "#38bdf8",
  "grey-blue": "#475569",
  red: "#dc2626",
  crimson: "#991b1b",
  pink: "#ec4899",
  green: "#16a34a",
  emerald: "#059669",
  purple: "#7c3aed",
  violet: "#6d28d9",
  orange: "#ea580c",
  white: "#f8fafc",
  silver: "#cbd5e1",
  grey: "#64748b",
  gray: "#64748b",
  "dark grey": "#334155",
  "dark gray": "#334155",
  "light peach": "#fed7aa",
  peach: "#fdba74",
  fair: "#ffedd5",
  pale: "#fef3c7",
  tan: "#d6a87c",
  olive: "#b59469",
};

/**
 * Resolve an approximate CSS swatch hex color ONLY when the text matches a known color vocabulary word.
 * Returns `null` when unknown so the UI renders only a text chip and never fabricates a color.
 */
export function resolveApproximateColorSwatch(colorText: string | undefined | null): string | null {
  if (!colorText) return null;
  const normalized = colorText.trim().toLowerCase();
  if (!normalized) return null;
  if (KNOWN_COLOR_VOCABULARY[normalized]) {
    return KNOWN_COLOR_VOCABULARY[normalized];
  }
  // Check longer/more-specific multi-word color tokens before shorter single-word tokens
  const sortedEntries = Object.entries(KNOWN_COLOR_VOCABULARY).sort(
    (a, b) => b[0].length - a[0].length,
  );
  for (const [token, hex] of sortedEntries) {
    const regex = new RegExp(`\\b${token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
    if (regex.test(normalized)) {
      return hex;
    }
  }
  return null;
}

/** Read a value from `DnaProfileV2` using the exact backend content path (`services/character_dna.py`). */
export function getPathValue(profile: DnaProfileV2 | undefined, path: string): unknown {
  if (!profile || !path) return undefined;
  const parts = path.split(".");
  if (parts[0] === "outfits" && parts.length === 3) {
    const outfit = profile.outfits?.find((o) => o.id === parts[1]);
    if (!outfit) return undefined;
    return (outfit as Record<string, unknown>)[parts[2]];
  }
  let node: unknown = profile;
  for (const part of parts) {
    if (!node || typeof node !== "object") return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

/**
 * Compare edited field values against the original `DnaProfileV2` and return ONLY the modified
 * `{ path, value, quote }` items using exact backend field paths.
 */
export function buildDirtyChanges(
  profile: DnaProfileV2 | undefined,
  draftValues: Record<string, unknown>,
  draftQuotes?: Record<string, string>,
): DnaChangeIn[] {
  const changes: DnaChangeIn[] = [];
  for (const [path, rawNewValue] of Object.entries(draftValues)) {
    const originalValue = getPathValue(profile, path);
    const normalizedOriginal = originalValue ?? "";
    const normalizedNew = rawNewValue ?? "";
    if (JSON.stringify(normalizedOriginal) !== JSON.stringify(normalizedNew)) {
      changes.push({
        path,
        value: rawNewValue as DnaChangeIn["value"],
        quote: draftQuotes?.[path] ?? "",
      });
    }
  }
  return changes;
}

/** Whether the operator approved the value at `path` (its provenance status is `approved`). */
export function isPathApproved(profile: DnaProfileV2 | undefined, path: string): boolean {
  return profile?.provenance?.[path]?.status === "approved";
}

/** Signature props a prop sheet can be drawn for: the backend requires an approved prop. */
export function approvedSignatureProps(profile: DnaProfileV2 | undefined): DnaSignatureProp[] {
  return (profile?.signature_props ?? []).filter((prop) =>
    isPathApproved(profile, `signature_props.${prop.id}`),
  );
}

/**
 * Whether a bare-key shortcut of the Character DNA screen must stay quiet: text entry, an open
 * dialog or menu, media controls, IME composition, a modifier, or a key another handler took.
 */
export function isDnaShortcutBlocked(event: KeyboardEvent): boolean {
  return (
    event.defaultPrevented ||
    hasCommandModifier(event) ||
    isImeComposing(event) ||
    isEditableTarget(event.target) ||
    isInsideOverlay(event.target) ||
    isMediaTarget(event.target) ||
    document.querySelector("[role=dialog], [role=alertdialog]") !== null
  );
}
