import { describe, expect, it } from "vitest";
import { scriptAssetNeeds, stageProgress } from "@/entities/story-bible/needs";
import type { components } from "@/lib/api/schema";

type Entry = components["schemas"]["StoryBibleEntryOut"];

function entry(code: string, entry_type: string, refs: string[] = []): Entry {
  return {
    id: code,
    code_name: code,
    display_name: code.toUpperCase(),
    entry_type,
    immutable_traits: "",
    mutable_attributes: {},
    reference_asset_ids: refs,
    requires_reference_lock: false,
  } as Entry;
}

const shots = [
  {
    subject_codes: ["RAN", "RAN"],
    location_code: "LIB",
    prop_codes: ["PHONE"],
    selected_take_id: "t1",
  },
  {
    subject_codes: ["RAN", "KOGORO"],
    location_code: "LIB",
    prop_codes: [],
    selected_take_id: null,
  },
];

describe("scriptAssetNeeds", () => {
  it("lists what the shots name, missing first, counting each shot once", () => {
    const needs = scriptAssetNeeds(shots, [
      entry("RAN", "character", ["a1"]),
      entry("LIB", "location", ["a2"]),
      entry("PHONE", "prop"),
    ]);
    expect(needs.map((need) => [need.code, need.kind, need.ready, need.shotCount])).toEqual([
      ["KOGORO", "character", false, 1],
      ["PHONE", "prop", false, 1],
      ["RAN", "character", true, 2],
      ["LIB", "location", true, 2],
    ]);
    expect(needs[0].entry).toBeUndefined();
  });
});

describe("stageProgress", () => {
  it("counts ready assets and shots with a picked take", () => {
    expect(stageProgress(shots, [entry("RAN", "character", ["a1"])])).toEqual({
      scriptReady: true,
      assets: { ready: 1, total: 4 },
      shots: { picked: 1, total: 2 },
    });
    expect(stageProgress([], []).scriptReady).toBe(false);
  });
});

describe("malformed data", () => {
  it("skips shots and entries without the expected fields instead of throwing", () => {
    const odd = [{ id: "proj" }] as unknown as Parameters<typeof scriptAssetNeeds>[0];
    expect(scriptAssetNeeds(odd, [{ code_name: "X" } as Entry])).toEqual([]);
  });
});
