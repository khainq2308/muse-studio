import { describe, expect, it } from "vitest";
import {
  mentionNames,
  entryUsage,
  mentionSegments,
  revisionStatus,
  scriptScenes,
  shotEntries,
} from "@/features/script-studio/script-document";
import type { ScriptRevision, StoryBibleEntry } from "@/features/script-studio/state";

function entry(code_name: string, entry_type: string, display_name = code_name): StoryBibleEntry {
  return {
    id: `id-${code_name}`,
    code_name,
    display_name,
    entry_type: entry_type as StoryBibleEntry["entry_type"],
    immutable_traits: "",
    mutable_attributes: {},
    reference_asset_ids: [],
    requires_reference_lock: false,
  };
}

function shot(
  id: string,
  overrides: Partial<{
    scene_id: string;
    sequence_index: number;
    location_code: string;
    subject_codes: string[];
  }> = {},
) {
  return {
    id,
    scene_id: "scene-1",
    sequence_index: 1,
    location_code: "",
    subject_codes: [] as string[],
    ...overrides,
  };
}

function revision(version_number: number, is_approved: boolean): ScriptRevision {
  return {
    id: `rev-${version_number}`,
    project_id: "p",
    version_number,
    is_approved,
    source_format: "museflow",
    raw_content: "",
    diff_summary: "",
    detected_scenes: 0,
    detected_shots: 0,
    detected_characters: 0,
    detected_locations: 0,
    created_at: "2026-01-01T00:00:00Z",
  };
}

const mentioned = (text: string, names: string[]) =>
  mentionSegments(text, names)
    .filter((segment) => segment.mention)
    .map((segment) => segment.text);

describe("mentionSegments", () => {
  it("matches whole words case-insensitively and keeps the text intact", () => {
    const segments = mentionSegments("linh meets Linhda and LINH.", ["Linh"]);
    expect(segments.map((segment) => segment.text).join("")).toBe("linh meets Linhda and LINH.");
    expect(mentioned("linh meets Linhda and LINH.", ["Linh"])).toEqual(["linh", "LINH"]);
  });

  it("escapes regular expression syntax in names", () => {
    expect(mentioned("Dr. (Who) + R$ arrive; Dr Who stays", ["Dr. (Who)", "R$"])).toEqual([
      "Dr. (Who)",
      "R$",
    ]);
  });

  it("prefers the longer name where names overlap", () => {
    expect(mentioned("The Old Harbor Dock at dawn", ["Harbor", "Old Harbor Dock"])).toEqual([
      "Old Harbor Dock",
    ]);
  });

  it("matches Vietnamese names next to punctuation and across Unicode forms", () => {
    expect(mentioned("“Lá” rơi, rồi Đài Quan Sát mở.", ["Lá", "Đài Quan Sát"])).toEqual([
      "Lá",
      "Đài Quan Sát",
    ]);
    // Decomposed text (as pasted from macOS) still matches a composed name.
    expect(mentioned("Lá rơi".normalize("NFD"), ["Lá"])).toEqual(["Lá"]);
    // A combining mark continues the word, so "La" does not match inside "Lá".
    expect(mentioned("Lá rơi".normalize("NFD"), ["La"])).toEqual([]);
  });

  it("returns plain text without names and nothing for empty text", () => {
    expect(mentionSegments("Wide shot.", [" ", ""])).toEqual([
      { text: "Wide shot.", mention: false },
    ]);
    expect(mentionSegments("", ["Linh"])).toEqual([]);
  });
});

describe("entryUsage", () => {
  const shots = [
    shot("a", { location_code: "loc_dock", subject_codes: ["char_linh"] }),
    shot("b", { location_code: "loc_dock", subject_codes: ["char_linh", "loc_roof"] }),
    shot("c", { location_code: "char_minh" }),
  ];

  it("counts characters by subject and locations by location, as the compiler looks them up", () => {
    const usage = entryUsage(
      [
        entry("char_linh", "character"),
        entry("char_minh", "character"),
        entry("loc_dock", "location"),
        entry("loc_roof", "location"),
      ],
      shots,
    );
    expect(usage.get("char_linh")).toEqual({ kind: "shots", count: 2 });
    expect(usage.get("char_minh")).toEqual({ kind: "shots", count: 0 });
    expect(usage.get("loc_dock")).toEqual({ kind: "shots", count: 2 });
    expect(usage.get("loc_roof")).toEqual({ kind: "shots", count: 0 });
  });

  it("applies only the last style by code name to every shot", () => {
    const usage = entryUsage([entry("style_b", "style"), entry("style_a", "style")], shots);
    expect(usage.get("style_b")).toEqual({ kind: "all" });
    expect(usage.get("style_a")).toEqual({ kind: "none" });
    expect(entryUsage([entry("style_b", "style")], []).get("style_b")).toEqual({ kind: "none" });
  });

  it("gives props and unknown types no usage", () => {
    const usage = entryUsage([entry("prop_scope", "prop"), entry("x", "creature")], shots);
    expect(usage.get("prop_scope")).toEqual({ kind: "none" });
    expect(usage.get("x")).toEqual({ kind: "none" });
  });
});

describe("revisionStatus", () => {
  it("does not claim which applied revision is current, and finds a newer draft", () => {
    const status = revisionStatus([revision(1, true), revision(3, false), revision(2, true)]);
    expect(status.anyApplied).toBe(true);
    expect(status.pendingDraft?.version_number).toBe(3);
  });

  it("has no pending draft once a newer revision was applied, even out of order", () => {
    // v1 applied after v2: both stay approved on the backend.
    expect(revisionStatus([revision(2, true), revision(1, true)]).pendingDraft).toBeUndefined();
    expect(revisionStatus([revision(3, true), revision(2, false)]).pendingDraft).toBeUndefined();
  });

  it("reports drafts when nothing was applied", () => {
    expect(revisionStatus([revision(1, false), revision(2, false)])).toEqual({
      anyApplied: false,
      pendingDraft: expect.objectContaining({ version_number: 2 }),
    });
    expect(revisionStatus([])).toEqual({ anyApplied: false, pendingDraft: undefined });
  });
});

describe("scriptScenes and shotEntries", () => {
  it("orders scenes by their first shot and names them after the first located shot", () => {
    const scenes = scriptScenes(
      [
        shot("c", { scene_id: "s2", sequence_index: 3, location_code: "loc_unknown" }),
        shot("b", { scene_id: "s1", sequence_index: 2, location_code: "loc_dock" }),
        shot("a", { scene_id: "s1", sequence_index: 1 }),
      ],
      [entry("loc_dock", "location", "Harbor Dock")],
    );
    expect(
      scenes.map((scene) => [scene.number, scene.location, scene.shots.map((s) => s.id)]),
    ).toEqual([
      [1, "Harbor Dock", ["a", "b"]],
      [2, "loc_unknown", ["c"]],
    ]);
  });

  it("lists the entries a shot uses", () => {
    const entries = [
      entry("char_linh", "character"),
      entry("loc_dock", "location"),
      entry("prop_x", "prop"),
    ];
    expect(
      shotEntries(
        shot("a", { location_code: "loc_dock", subject_codes: ["char_linh"] }),
        entries,
      ).map((item) => item.code_name),
    ).toEqual(["char_linh", "loc_dock"]);
  });
});

describe("mentionNames", () => {
  it("lets a character be named by a part of their name, but not a location", () => {
    expect(mentionNames({ entry_type: "character", display_name: "Kogoro Mori" })).toEqual([
      "Kogoro Mori",
      "Kogoro",
      "Mori",
    ]);
    expect(mentionNames({ entry_type: "character", display_name: "Lý An" })).toEqual(["Lý An"]);
    expect(mentionNames({ entry_type: "location", display_name: "Main living room" })).toEqual([
      "Main living room",
    ]);
  });

  it("does not let an article, a common noun or a form of address stand for a character", () => {
    expect(mentionNames({ entry_type: "character", display_name: "The culprit" })).toEqual([
      "The culprit",
    ]);
    expect(mentionNames({ entry_type: "character", display_name: "Inspector Megure" })).toEqual([
      "Inspector Megure",
      "Inspector",
      "Megure",
    ]);
    expect(mentionNames({ entry_type: "character", display_name: "Ông Bảy Lâm" })).toEqual([
      "Ông Bảy Lâm",
      "Bảy",
      "Lâm",
    ]);
  });

  it("leaves the word 'the' in a shot line alone when a character is called 'The culprit'", () => {
    const names = mentionNames({ entry_type: "character", display_name: "The culprit" });
    const segments = mentionSegments("the black hands loop the line; The culprit runs", names);
    expect(segments.filter((segment) => segment.mention).map((segment) => segment.text)).toEqual([
      "The culprit",
    ]);
  });
});
