/**
 * Valid Character DNA v2 shapes for tests: every field the backend always returns is present
 * (the empty profile is `CharacterDnaV2(schema_version=2, outfits=[Outfit(id="episode")],
 * active_outfit_id="episode").model_dump(mode="json")`), so fixtures cannot drift from the contract.
 */
import type {
  CharacterDnaOut,
  DnaOutfit,
  DnaProfileV2,
  DnaReference,
  DnaRule,
} from "@/features/character-dna/api";

type ProvenanceRecord = NonNullable<DnaProfileV2["provenance"]>[string];

export function dnaOutfit(overrides: Partial<DnaOutfit> & { id: string }): DnaOutfit {
  return {
    name: "",
    version: 1,
    signature: false,
    upper: "",
    outerwear: "",
    lower: "",
    footwear: "",
    palette: [],
    back_view: null,
    details: [],
    variations: [],
    ...overrides,
  };
}

export function dnaReference(
  overrides: Partial<DnaReference> & Pick<DnaReference, "asset_id" | "kind" | "status">,
): DnaReference {
  return {
    outfit_id: null,
    prop_id: null,
    panels: null,
    members: null,
    fingerprint: null,
    created_at: "2026-10-31T00:00:00Z",
    approved_at: null,
    description: null,
    check: null,
    ...overrides,
  };
}

export function dnaProvenance(status: ProvenanceRecord["status"]): ProvenanceRecord {
  return {
    status,
    source_id: null,
    quote: "",
    alternatives: [],
    proposed_at: null,
    approved_at: null,
    note: "",
  };
}

export function dnaRule(
  overrides: Partial<DnaRule> & Pick<DnaRule, "rule_id" | "expected">,
): DnaRule {
  return {
    category: "hair",
    severity: "major",
    source_paths: ["hair.color"],
    applies_when: { outfit_ids: null, conditions: [] },
    visible_when: ["hair_front"],
    forbidden: [],
    prompt_keep: "",
    prompt_avoid: "",
    qc_method: "vision",
    status: "approved",
    ...overrides,
  };
}

/** The empty profile with the given sections replaced (shallow per section). */
export function dnaProfile(
  overrides: {
    [K in keyof DnaProfileV2]?: K extends "identity" | "physical" | "face" | "hair"
      ? Partial<NonNullable<DnaProfileV2[K]>>
      : DnaProfileV2[K];
  } = {},
): DnaProfileV2 {
  const { identity, physical, face, hair, ...rest } = overrides;
  return {
    schema_version: 2,
    versions: { profile: 1, visual: 1, canonical_revision: 0 },
    fingerprints: { visual: null, outfits: {} },
    identity: {
      canonical_name: "",
      aliases: [],
      story_age: null,
      visual_age: null,
      gender: "",
      role: "",
      summary: "",
      canonical_version: "",
      ...identity,
    },
    physical: {
      height_cm: null,
      head_to_body: null,
      height_relations: [],
      body_type: "",
      shoulders: "",
      limbs: "",
      skin_tone: "",
      posture: "",
      ...physical,
    },
    face: {
      signature: "",
      eyes: { shape: "", color: "" },
      brows: null,
      nose: null,
      mouth: null,
      jaw_chin: null,
      ears: null,
      marks: [],
      ...face,
    },
    hair: {
      color: "",
      length: "",
      style: "",
      texture: "",
      bangs: "",
      signature_strands: [],
      views: { front: null, three_quarter: null, profile: null, back: null },
      ...hair,
    },
    personality: { core_traits: [], temperament: "" },
    performance: {
      expression_baseline: "",
      expressions: {},
      movement: { posture: "", walk: "", gestures: [] },
      acting: "",
    },
    voice: "",
    outfits: [dnaOutfit({ id: "episode" })],
    active_outfit_id: "episode",
    signature_props: [],
    rules: [],
    references: [],
    sources: {},
    provenance: {},
    history: [],
    ...rest,
  };
}

export function dnaOut(codeName: string, profile: DnaProfileV2): CharacterDnaOut {
  return {
    code_name: codeName,
    schema_version: 2,
    profile,
    readiness: [],
    reference_mode: "typed",
    dry_run: false,
  };
}
