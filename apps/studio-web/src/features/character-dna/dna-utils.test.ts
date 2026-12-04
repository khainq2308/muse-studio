import { describe, expect, it } from "vitest";
import type { StoryBibleEntity } from "@/entities/story-bible/api";
import {
  approvedSignatureProps,
  buildDirtyChanges,
  computeLineupScale,
  getRulesForPath,
  resolveApproximateColorSwatch,
  resolvePanelReferences,
} from "@/features/character-dna/dna-utils";
import {
  dnaOutfit,
  dnaProfile,
  dnaProvenance,
  dnaReference,
  dnaRule,
} from "@/features/character-dna/test-fixtures";

const baseProfile = dnaProfile({
  identity: { canonical_name: "Conan Edogawa", story_age: 17, visual_age: 7, role: "main" },
  physical: {
    head_to_body: 4.5,
    height_cm: 102,
    body_type: "child",
    skin_tone: "light peach",
    height_relations: [{ relative_to: "char_ran", anchor: "waist", ratio: 0.62 }],
  },
  hair: { color: "jet black", style: "short with cowlick" },
  outfits: [dnaOutfit({ id: "episode", footwear: "red sneakers" })],
  rules: [
    dnaRule({
      rule_id: "CONAN_HAIR_COLOR",
      expected: { type: "attribute_equals", path: "hair.color", accept: [["black"]], reject: [] },
    }),
    dnaRule({
      rule_id: "CONAN_GLASSES",
      category: "signature_prop",
      source_paths: ["signature_props.glasses"],
      expected: { type: "prop_at", prop_id: "glasses", body_part: "face", side: "center" },
    }),
  ],
});

function entry(codeName: string, dna?: unknown): StoryBibleEntity {
  return {
    id: `sb_${codeName}`,
    code_name: codeName,
    display_name: codeName,
    entry_type: "character",
    immutable_traits: "",
    mutable_attributes: dna ? { dna: dna as Record<string, unknown> } : {},
    reference_asset_ids: [],
    requires_reference_lock: false,
  };
}

describe("dna-utils truthfulness invariants", () => {
  it("computeLineupScale draws only characters with a real height in cm, never a head ratio as height", () => {
    const headsOnly = dnaProfile({ physical: { head_to_body: 7.5 } });
    const tall = dnaProfile({ physical: { height_cm: 204 } });
    const result = computeLineupScale([
      entry("char_conan", baseProfile),
      entry("char_tall", tall),
      entry("char_heads_only", headsOnly),
      entry("char_v1"),
    ]);

    expect(result.scaled.map((s) => s.character.code_name)).toEqual(["char_conan", "char_tall"]);
    expect(result.maxHeightCm).toBe(204);
    // 102 cm next to 204 cm is half as tall: no floor distorts the ratio.
    expect(result.scaled[0].heightPercent).toBe(50);
    expect(result.scaled[0].headToBody).toBe(4.5);
    expect(result.scaled[1].heightPercent).toBe(100);
    expect(result.unscaled.map((u) => u.character.code_name)).toEqual([
      "char_heads_only",
      "char_v1",
    ]);
  });

  it("resolvePanelReferences maps strictly by explicit reference.panels and never falls back to array indices", () => {
    const mapped = resolvePanelReferences([
      dnaReference({ asset_id: "ast_canonical_no_panels", kind: "canonical", status: "approved" }),
      dnaReference({
        asset_id: "ast_front_and_left",
        kind: "face_sheet",
        status: "approved",
        panels: ["front", "left_three_quarter"],
      }),
    ]);
    expect(mapped.front?.asset_id).toBe("ast_front_and_left");
    expect(mapped.left_three_quarter?.asset_id).toBe("ast_front_and_left");
    expect(mapped.right_three_quarter).toBeUndefined();
    expect(mapped.left_profile).toBeUndefined();
    expect(mapped.right_profile).toBeUndefined();
  });

  it("buildDirtyChanges returns only modified fields with exact backend field paths", () => {
    const changes = buildDirtyChanges(baseProfile, {
      "identity.canonical_name": "Conan Edogawa", // unchanged
      "physical.head_to_body": 4.8,
      "identity.visual_age": 8,
      "outfits.episode.footwear": "red power-kick sneakers",
    });
    expect(changes).toEqual([
      { path: "physical.head_to_body", value: 4.8, quote: "" },
      { path: "identity.visual_age", value: 8, quote: "" },
      { path: "outfits.episode.footwear", value: "red power-kick sneakers", quote: "" },
    ]);
  });

  it("getRulesForPath finds rules citing a path via source_paths or expected.path", () => {
    const rules = getRulesForPath(baseProfile.rules, "hair.color");
    expect(rules.map((r) => r.rule_id)).toEqual(["CONAN_HAIR_COLOR"]);
    expect(getRulesForPath(baseProfile.rules, "physical.posture")).toHaveLength(0);
  });

  it("approvedSignatureProps lists only props the operator approved (prop sheets need one)", () => {
    const glasses = {
      id: "glasses",
      description: "large round glasses",
      ownership: "always_owned" as const,
      default_anchor: { body_part: "face" as const, side: "center" as const },
      outfit_ids: null,
      prop_code: null,
      version: 1,
    };
    const watch = { ...glasses, id: "watch", description: "dart watch" };
    const profile = dnaProfile({
      signature_props: [glasses, watch],
      provenance: {
        "signature_props.glasses": dnaProvenance("approved"),
        "signature_props.watch": dnaProvenance("proposed"),
      },
    });
    expect(approvedSignatureProps(profile).map((p) => p.id)).toEqual(["glasses"]);
  });

  it("resolveApproximateColorSwatch maps known color tokens and returns null for unknown descriptions", () => {
    expect(resolveApproximateColorSwatch("jet black")).toBe("#09090b");
    expect(resolveApproximateColorSwatch("deep navy blue jacket")).toBe("#172554");
    expect(resolveApproximateColorSwatch("translucent iridescent cosmic aura")).toBeNull();
    expect(resolveApproximateColorSwatch("")).toBeNull();
  });
});
