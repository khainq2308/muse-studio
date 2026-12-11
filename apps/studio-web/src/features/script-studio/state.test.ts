import { describe, expect, it } from "vitest";
import {
  bibleEntryFormDefaults,
  buildBibleEntryCreateRequest,
  buildScriptImportRequest,
  composeCharacterTraits,
  emptyCharacterDna,
  isCharacterDnaV2,
  readCharacterDna,
  filterStoryBibleEntries,
  mapBibleEntryError,
  mapScriptImportError,
  parseListText,
  referenceUploadErrorMessage,
  SCRIPT_SOURCE_FORMATS,
  normalizeScriptSourceFormat,
  scriptRevisionFormatLabel,
  scriptSourceFormatLabel,
  shotExportErrorMessage,
  sortStoryBibleEntries,
  splitCharacterTraits,
  summarizeMutableAttributes,
  type StoryBibleEntry,
} from "@/features/script-studio/state";
import { ApiError } from "@/lib/api/client";

function makeEntry(overrides: Partial<StoryBibleEntry> = {}): StoryBibleEntry {
  return {
    id: "bib_1",
    entry_type: "character",
    code_name: "char_linh",
    display_name: "Detective Linh",
    immutable_traits: "2D anime detective with sharp silver eyes",
    mutable_attributes: { current_outfit: "charcoal trench coat" },
    reference_asset_ids: ["ast_ref1"],
    requires_reference_lock: true,
    ...overrides,
  };
}

describe("Script Studio state helpers", () => {
  it("sorts and filters Story Bible entries by category and code_name", () => {
    const entries: StoryBibleEntry[] = [
      makeEntry({ id: "bib_3", entry_type: "style", code_name: "style_noir" }),
      makeEntry({ id: "bib_2", entry_type: "character", code_name: "char_minh" }),
      makeEntry({ id: "bib_1", entry_type: "character", code_name: "char_linh" }),
      makeEntry({ id: "bib_4", entry_type: "location", code_name: "loc_alley" }),
      makeEntry({ id: "bib_5", entry_type: "prop", code_name: "prop_key" }),
    ];

    expect(sortStoryBibleEntries(entries).map((entry) => entry.code_name)).toEqual([
      "char_linh",
      "char_minh",
      "loc_alley",
      "style_noir",
      "prop_key",
    ]);

    expect(filterStoryBibleEntries(entries, "character").map((entry) => entry.code_name)).toEqual([
      "char_linh",
      "char_minh",
    ]);
    expect(filterStoryBibleEntries(entries, "style").map((entry) => entry.code_name)).toEqual([
      "style_noir",
    ]);
  });

  it("parses comma and newline separated terms without duplicates", () => {
    expect(parseListText("3d cgi, deformed hands\n 3d cgi , photorealistic ")).toEqual([
      "3d cgi",
      "deformed hands",
      "photorealistic",
    ]);
  });

  it("builds a style BibleEntryCreateIn, preserves extra style keys, and explicitly sends empty constraint arrays when cleared", () => {
    const existingStyle = makeEntry({
      entry_type: "style",
      code_name: "style_main",
      display_name: "2D Anime Noir",
      immutable_traits: "hand-drawn cel shading",
      mutable_attributes: {
        color_palette: "teal and amber",
        negative_constraints: ["3d cgi", "lowres"],
        forbidden_terms: ["photorealistic"],
        custom_grain: "fine 35mm",
      },
      reference_asset_ids: [],
      requires_reference_lock: false,
    });

    const defaults = bibleEntryFormDefaults(existingStyle);
    expect(defaults.color_palette).toBe("teal and amber");
    expect(defaults.negative_constraints_text).toBe("3d cgi, lowres");
    expect(defaults.forbidden_terms_text).toBe("photorealistic");

    const request = buildBibleEntryCreateRequest(
      {
        ...defaults,
        current_outfit: "should_not_be_sent_for_style",
        time_of_day: "should_not_be_sent_for_style",
        color_palette: "  deep neon contrast ",
        negative_constraints_text: "   ",
        forbidden_terms_text: "live action",
      },
      existingStyle,
    );

    expect(request).toEqual({
      entry_type: "style",
      code_name: "style_main",
      display_name: "2D Anime Noir",
      immutable_traits: "hand-drawn cel shading",
      mutable_attributes: {
        color_palette: "deep neon contrast",
        negative_constraints: [],
        forbidden_terms: ["live action"],
        custom_grain: "fine 35mm",
      },
      reference_asset_ids: [],
      requires_reference_lock: false,
    });
  });

  it("enforces reference lock flag only for character entries and coerces non-characters to false", () => {
    const locationEntry = makeEntry({
      entry_type: "location",
      code_name: "loc_bridge",
      display_name: "Neon Bridge",
      requires_reference_lock: true,
    });
    // Defaults for non-character entry should coerce requires_reference_lock to false
    expect(bibleEntryFormDefaults(locationEntry).requires_reference_lock).toBe(false);

    // buildBibleEntryCreateRequest for non-character entry should coerce requires_reference_lock to false
    const locationReq = buildBibleEntryCreateRequest(
      {
        ...bibleEntryFormDefaults(locationEntry),
        requires_reference_lock: true,
      },
      locationEntry,
    );
    expect(locationReq.requires_reference_lock).toBe(false);

    // character entries retain requires_reference_lock
    const charEntry = makeEntry({ entry_type: "character", requires_reference_lock: true });
    expect(bibleEntryFormDefaults(charEntry).requires_reference_lock).toBe(true);
    const charReq = buildBibleEntryCreateRequest(
      { ...bibleEntryFormDefaults(charEntry), requires_reference_lock: true },
      charEntry,
    );
    expect(charReq.requires_reference_lock).toBe(true);
  });

  it("preserves custom mutable_attributes on non-style entries while updating structured fields", () => {
    const existingCharacter = makeEntry({
      mutable_attributes: {
        current_outfit: "old coat",
        voice_tone: "calm baritone",
      },
    });
    const defaults = bibleEntryFormDefaults(existingCharacter);
    const request = buildBibleEntryCreateRequest(
      {
        ...defaults,
        current_outfit: "rain-soaked cloak",
      },
      existingCharacter,
    );

    expect(request.mutable_attributes).toEqual({
      current_outfit: "rain-soaked cloak",
      voice_tone: "calm baritone",
    });
  });

  it("summarizes mutable attributes for Story Bible cards", () => {
    const style = makeEntry({
      entry_type: "style",
      mutable_attributes: {
        color_palette: "amber noir",
        negative_constraints: ["3d cgi", "blurry"],
      },
    });
    expect(summarizeMutableAttributes(style)).toEqual([
      { label: "Bảng màu chủ đạo", value: "amber noir" },
      { label: "Ràng buộc phủ định", value: "3d cgi, blurry" },
    ]);
  });

  it("summarizes a parser-created location with empty scene facts as nothing, not as blanks", () => {
    const location = makeEntry({
      entry_type: "location",
      code_name: "loc_dock",
      immutable_traits: "",
      requires_reference_lock: false,
      mutable_attributes: {
        time_of_day: "",
        lighting_rule: "  ",
        spatial_anchors: {},
        immutable_traits_note: null,
        forbidden_terms: [],
      } as StoryBibleEntry["mutable_attributes"],
    });
    expect(summarizeMutableAttributes(location)).toEqual([]);
    expect(summarizeMutableAttributes({ ...location, mutable_attributes: {} })).toEqual([]);
  });

  it("leaves a location's set design out of the save request and the card summary", () => {
    const location = makeEntry({
      entry_type: "location",
      code_name: "loc_library",
      requires_reference_lock: false,
      mutable_attributes: {
        lighting_rule: "green desk lamp",
        set: { schema_version: 1, walls: { north: "window" }, cameras: [] },
      },
    });
    // The backend keeps the set when it is left out; a stale copy would be refused (409).
    const request = buildBibleEntryCreateRequest(bibleEntryFormDefaults(location), location);
    expect(request.mutable_attributes).not.toHaveProperty("set");
    expect(request.mutable_attributes).toMatchObject({ lighting_rule: "green desk lamp" });
    expect(summarizeMutableAttributes(location).map((item) => item.value)).toEqual([
      "green desk lamp",
    ]);
  });

  it("keeps empty scene facts empty through the editor defaults and the save request", () => {
    const location = makeEntry({
      entry_type: "location",
      code_name: "loc_dock",
      immutable_traits: "",
      requires_reference_lock: false,
      mutable_attributes: { time_of_day: "", lighting_rule: "" },
    });
    const defaults = bibleEntryFormDefaults(location);
    expect(defaults).toMatchObject({ time_of_day: "", lighting_rule: "", immutable_traits: "" });
    const request = buildBibleEntryCreateRequest(defaults, location);
    expect(request.immutable_traits).toBe("");
    expect(request.mutable_attributes).toEqual({});
  });

  it("clears replace_existing when auto_apply_proposal is false in buildScriptImportRequest", () => {
    expect(
      buildScriptImportRequest({
        raw_content: "SCENE 1: Office\nSHOT 1: Desk",
        source_format: "museflow",
        auto_apply_proposal: false,
        replace_existing: true,
        keep_story_bible: true,
      }),
    ).toEqual({
      raw_content: "SCENE 1: Office\nSHOT 1: Desk",
      source_format: "museflow",
      auto_apply_proposal: false,
      replace_existing: false,
      // A draft keeps it: it decides which codes the script may use without defining them.
      keep_story_bible: true,
    });
  });

  it("offers only the format the backend parses: MuseFlow, which accepts Markdown markers", () => {
    expect(SCRIPT_SOURCE_FORMATS).toEqual(["museflow"]);
    expect(scriptSourceFormatLabel("museflow")).toBe("MuseFlow (hỗ trợ Markdown)");
  });

  it("maps legacy stored formats onto MuseFlow and labels them honestly", () => {
    expect(normalizeScriptSourceFormat("museflow")).toBe("museflow");
    // Revisions saved before the enum may hold these; they were parsed as MuseFlow.
    expect(normalizeScriptSourceFormat("markdown")).toBe("museflow");
    expect(normalizeScriptSourceFormat("plaintext")).toBe("museflow");
    expect(normalizeScriptSourceFormat("")).toBe("museflow");
    expect(scriptRevisionFormatLabel("museflow")).toBe("MuseFlow (hỗ trợ Markdown)");
    expect(scriptRevisionFormatLabel("plaintext")).toBe(
      "plaintext (cũ) · đã phân tích bằng MuseFlow",
    );
  });

  it("maps Story Bible 422 validation and 409 conflict errors to fields without duplicating formError", () => {
    const validationError = new ApiError({
      status: 422,
      detail: [
        {
          loc: ["body", "mutable_attributes", "color_palette"],
          msg: "String should have at most 255 characters",
        },
        {
          loc: ["body", "negative_constraints", 0],
          msg: "String should have at least 1 character",
        },
        {
          loc: ["body", "code_name"],
          msg: "String should have at least 2 characters",
        },
      ],
    });
    expect(mapBibleEntryError(validationError)).toEqual({
      fieldErrors: {
        color_palette: "String should have at most 255 characters",
        negative_constraints_text: "String should have at least 1 character",
        code_name: "String should have at least 2 characters",
      },
      formError: null,
    });

    const conflictError = new ApiError({
      status: 409,
      detail: "code_name 'char_linh' already belongs to a 'character' entry.",
    });
    expect(mapBibleEntryError(conflictError)).toEqual({
      fieldErrors: {
        code_name: "code_name 'char_linh' already belongs to a 'character' entry.",
      },
      formError: null,
    });
  });

  it("maps script import 409 replace_existing confirmation and 422 parse errors without duplicating formError", () => {
    const replaceConflict = new ApiError({
      status: 409,
      detail:
        "Re-applying a script would delete every existing shot together with its generated takes. Retry with replace_existing=true to confirm.",
    });
    expect(mapScriptImportError(replaceConflict)).toEqual({
      fieldErrors: {
        replace_existing:
          "Re-applying a script would delete every existing shot together with its generated takes. Retry with replace_existing=true to confirm.",
      },
      formError: null,
      requiresReplaceConfirmation: true,
    });

    const parseError = new ApiError({
      status: 422,
      detail: "SCENE number '99999' is out of range (1-10000).",
    });
    expect(mapScriptImportError(parseError)).toEqual({
      fieldErrors: {
        raw_content: "SCENE number '99999' is out of range (1-10000).",
      },
      formError: null,
      requiresReplaceConfirmation: false,
    });
  });

  it("formats upload and shot export error messages", () => {
    expect(
      referenceUploadErrorMessage(
        new ApiError({ status: 413, detail: "File vượt giới hạn dung lượng." }),
      ),
    ).toBe("Không thể tải ảnh tham chiếu lên: File vượt giới hạn dung lượng.");

    expect(
      shotExportErrorMessage(new ApiError({ status: 401, detail: "Unauthorized" }), "csv"),
    ).toBe(
      "Không thể xuất danh sách shot (CSV): token quản trị bị từ chối. Hãy cập nhật token và thử lại.",
    );
  });
});

describe("character DNA", () => {
  const dna = {
    ...emptyCharacterDna(),
    face: "round child face",
    eyes: "large blue eyes",
    signature_detail: "large round black-rimmed glasses",
  };
  // What the script parser stores for "Ngoại hình" + three DNA fields + "Diễn xuất".
  const compiled =
    "small boy; face: round child face; eyes: large blue eyes; " +
    "signature detail: large round black-rimmed glasses; acting: calm, observant";

  it("compiles like the script parser: description, DNA in fixed order, then acting", () => {
    expect(composeCharacterTraits("small boy; acting: calm, observant", dna)).toBe(compiled);
    expect(composeCharacterTraits("acting: calm", dna)).toBe(
      "face: round child face; eyes: large blue eyes; " +
        "signature detail: large round black-rimmed glasses; acting: calm",
    );
    expect(composeCharacterTraits("", emptyCharacterDna())).toBe("");
  });

  it("splits the DNA out of the stored traits and round-trips", () => {
    const base = splitCharacterTraits(compiled, dna);
    expect(base).toBe("small boy; acting: calm, observant");
    expect(composeCharacterTraits(base, dna)).toBe(compiled);
  });

  it("edits the DNA in its own fields and saves it back into traits and attributes", () => {
    const entry = makeEntry({
      immutable_traits: compiled,
      mutable_attributes: {
        current_outfit: "blue blazer",
        dna: {
          face: "round child face",
          eyes: "large blue eyes",
          signature_detail: "large round black-rimmed glasses",
        },
      },
    });
    const values = bibleEntryFormDefaults(entry);
    expect(values.immutable_traits).toBe("small boy; acting: calm, observant");
    expect(values.dna.eyes).toBe("large blue eyes");
    expect(values.dna.hair).toBe("");

    const request = buildBibleEntryCreateRequest(
      { ...values, dna: { ...values.dna, hair: "dark brown spiky hair", eyes: "" } },
      entry,
    );
    expect(request.immutable_traits).toBe(
      "small boy; face: round child face; hair: dark brown spiky hair; " +
        "signature detail: large round black-rimmed glasses; acting: calm, observant",
    );
    expect(request.mutable_attributes?.dna).toEqual({
      face: "round child face",
      hair: "dark brown spiky hair",
      signature_detail: "large round black-rimmed glasses",
    });

    const cleared = buildBibleEntryCreateRequest({ ...values, dna: emptyCharacterDna() }, entry);
    expect(cleared.mutable_attributes).not.toHaveProperty("dna");
    expect(cleared.immutable_traits).toBe("small boy; acting: calm, observant");
  });

  it("keeps the DNA out of the attribute summary instead of dumping it as JSON", () => {
    const entry = makeEntry({
      mutable_attributes: { current_outfit: "blue blazer", dna: { face: "round" } },
    });
    expect(summarizeMutableAttributes(entry).map((item) => item.value)).toEqual(["blue blazer"]);
  });
});

describe("DNA version 2 entries", () => {
  const profile = { schema_version: 2, outfits: [{ id: "episode" }], active_outfit_id: "episode" };
  const entry = {
    id: "sbe_1",
    entry_type: "character" as const,
    code_name: "char_conan_edogawa",
    display_name: "Conan Edogawa",
    immutable_traits: "small boy detective; face: round child face; acting: calm",
    mutable_attributes: {
      dna: profile,
      dna_v1: { face: "round child face" },
      current_outfit: "navy blazer",
    },
    reference_asset_ids: ["ast_1"],
    requires_reference_lock: false,
  };

  it("are recognised and show no version-1 fields", () => {
    expect(isCharacterDnaV2(entry.mutable_attributes)).toBe(true);
    expect(isCharacterDnaV2({ dna: { face: "round" } })).toBe(false);
    expect(readCharacterDna(entry.mutable_attributes)).toEqual(emptyCharacterDna());
  });

  it("keep the profile and the traits unchanged when the entry is saved", () => {
    const request = buildBibleEntryCreateRequest(bibleEntryFormDefaults(entry), entry);
    // The API refuses an upsert that changes a version-2 profile; the editor sends it back as is.
    expect(request.mutable_attributes?.dna).toEqual(profile);
    expect(request.mutable_attributes?.dna_v1).toEqual({ face: "round child face" });
    expect(request.immutable_traits).toBe(entry.immutable_traits);
  });

  it("do not list the kept version-1 DNA among the card attributes", () => {
    const values = summarizeMutableAttributes(entry).map((item) => item.value);
    expect(values).toEqual(["navy blazer"]);
  });
});
